use crate::{pet_commands::ReadingSessions, store_commands::AppState};
use cloudea_reader::{
    ai::{
        self,
        config::{self, Configuration},
        translation::{self, Preview, Request},
    },
    storage::{
        fault,
        translations::{Cached, INVALID},
        Fault, Result, BUSY, IO,
    },
};
use futures_util::future::{AbortHandle, Abortable};
use serde::Serialize;
use std::time::{Duration, Instant};
use tauri::{ipc::Channel, State};
use uuid::Uuid;

const EXPIRED: Fault = fault("TRANSLATION_PREVIEW", "翻译预览已失效，请重新确认发送内容");

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    preview_id: Option<String>,
    #[serde(flatten)]
    preview: Preview,
}

fn token(id: &str) -> Result<Uuid> {
    Uuid::parse_str(id).map_err(|_| INVALID)
}

#[tauri::command]
pub async fn preview_translation(
    sessions: State<'_, ReadingSessions>,
    state: State<'_, AppState>,
    session_id: String,
    request: Request,
) -> Result<Review> {
    let session = token(&session_id)?;
    let (document, focused) = sessions.access(session, |s| {
        (
            s.document.clone(),
            s.context.as_ref().and_then(|c| c.focused_anchor.clone()),
        )
    })?;
    let sessions = sessions.inner().clone();
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (preview, batches) =
            state.with_store(|s| translation::prepare(s, &document, request, focused.as_ref()))?;
        let id = (!batches.is_empty()).then(Uuid::new_v4);
        sessions.access(session, |s| {
            s.ai.translation = id.map(|id| (id, Instant::now(), batches))
        })?;
        Ok(Review {
            preview_id: id.map(|id| id.to_string()),
            preview,
        })
    })
    .await
    .map_err(|_| IO)?
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum TranslationEvent {
    Started {
        total: usize,
    },
    Batch {
        number: usize,
        page: u32,
    },
    Delta {
        text: String,
    },
    Saved {
        records: Vec<Cached>,
        rejected: Vec<String>,
    },
    Completed {
        failed: usize,
    },
    Cancelled,
    Failed {
        error: Fault,
    },
}

#[tauri::command]
pub async fn start_translation(
    sessions: State<'_, ReadingSessions>,
    state: State<'_, AppState>,
    session_id: String,
    preview_id: String,
    events: Channel<TranslationEvent>,
) -> Result<String> {
    let session = token(&session_id)?;
    let id = token(&preview_id)?;
    let (abort, registration) = AbortHandle::new_pair();
    let sessions = sessions.inner().clone();
    let state = state.inner().clone();
    let (document, batches) = sessions.access(session, |s| {
        if s.ai.active.is_some() {
            return Err(BUSY);
        }
        let (preview, issued, batches) = s.ai.translation.take().ok_or(EXPIRED)?;
        if id != preview || issued.elapsed() > Duration::from_secs(180) {
            return Err(EXPIRED);
        }
        s.ai.active = Some((id, abort));
        Ok((s.document.clone(), batches))
    })??;
    tauri::async_runtime::spawn(async move {
        let run = async {
            events
                .send(TranslationEvent::Started {
                    total: batches.len(),
                })
                .map_err(|_| IO)?;
            let mut failed = 0;
            for (index, batch) in batches.iter().enumerate() {
                let auth = state.clone();
                let config = batch.plan.config.clone();
                let tier = batch.plan.tier;
                let secret = tauri::async_runtime::spawn_blocking(move || {
                    auth.with_store(|s| {
                        let current: Option<Configuration> =
                            s.repository.setting(tier.setting())?;
                        if current.as_ref() != Some(&config) {
                            return Err(EXPIRED);
                        }
                        translation::check_model(s, &config)?;
                        config
                            .credential
                            .as_deref()
                            .map(config::read_credential)
                            .transpose()
                    })
                })
                .await
                .map_err(|_| IO)??;
                events
                    .send(TranslationEvent::Batch {
                        number: index + 1,
                        page: batch.first_page(),
                    })
                    .map_err(|_| IO)?;
                let mut raw = String::new();
                ai::provider::stream(
                    &batch.plan,
                    secret.as_ref().map(|key| key.as_slice()),
                    |chunk| {
                        if !chunk.text.is_empty() {
                            raw.push_str(&chunk.text);
                            events
                                .send(TranslationEvent::Delta { text: chunk.text })
                                .map_err(|_| IO)?;
                        }
                        Ok(())
                    },
                )
                .await?;
                let (records, rejected) = batch.decode(&raw)?;
                failed += rejected.len();
                if !records.is_empty() {
                    let cache = state.clone();
                    let owned = records.clone();
                    let document = document.clone();
                    tauri::async_runtime::spawn_blocking(move || {
                        cache.with_store(|s| s.store_translations(&document, &owned))
                    })
                    .await
                    .map_err(|_| IO)??;
                }
                events
                    .send(TranslationEvent::Saved { records, rejected })
                    .map_err(|_| IO)?;
            }
            Ok(failed)
        };
        let result = Abortable::new(run, registration).await;
        let cancelled = sessions
            .access(session, |s| {
                if !s
                    .ai
                    .active
                    .as_ref()
                    .is_some_and(|(running, _)| *running == id)
                {
                    return None;
                }
                s.ai.active.take().map(|(_, a)| a.is_aborted())
            })
            .ok()
            .flatten();
        if let Some(cancelled) = cancelled {
            let terminal = match result {
                _ if cancelled => TranslationEvent::Cancelled,
                Err(_) => TranslationEvent::Cancelled,
                Ok(Err(error)) => TranslationEvent::Failed { error },
                Ok(Ok(failed)) => TranslationEvent::Completed { failed },
            };
            let _ = events.send(terminal);
        }
    });
    Ok(id.to_string())
}

#[tauri::command]
pub async fn edit_cached_translation(
    sessions: State<'_, ReadingSessions>,
    state: State<'_, AppState>,
    session_id: String,
    key: String,
    text: String,
) -> Result<()> {
    let document = sessions.access(token(&session_id)?, |s| s.document.clone())?;
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        state.with_store(|s| s.edit_translation(&document, &key, &text))
    })
    .await
    .map_err(|_| IO)?
}

#[tauri::command]
pub async fn clear_translation_cache(
    sessions: State<'_, ReadingSessions>,
    state: State<'_, AppState>,
    session_id: String,
) -> Result<()> {
    let document = sessions.access(token(&session_id)?, |s| {
        if s.ai.active.is_some() {
            Err(BUSY)
        } else {
            s.ai.translation = None;
            Ok(s.document.clone())
        }
    })??;
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        state.with_store(|s| s.clear_translations(&document))
    })
    .await
    .map_err(|_| IO)?
}
