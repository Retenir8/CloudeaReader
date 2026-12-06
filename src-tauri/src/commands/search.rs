use crate::{index_commands::ensure_index, store_commands::AppState};
use cloudea_reader::storage::{
    fault,
    search::{
        Coverage, DocumentResults, Filter, FindOptions, GroupQuery, GroupResults, LibraryQuery,
        LibraryResults,
    },
    Fault, Result, Store, BUSY, IO,
};
use serde::Serialize;
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use tauri::{ipc::Channel, State};
use uuid::Uuid;

#[derive(Clone, Default)]
pub struct SearchRequests(Arc<Mutex<HashMap<Uuid, Arc<AtomicBool>>>>);
const CANCELLED: Fault = fault("CANCELLED", "检索已取消");

fn request_id(id: &str) -> Result<Uuid> {
    Uuid::parse_str(id).map_err(|_| fault("INVALID_SEARCH", "检索条件无效"))
}

async fn search<T: Send + 'static>(
    state: State<'_, AppState>,
    requests: State<'_, SearchRequests>,
    raw_id: String,
    run: impl FnOnce(&Store, &dyn Fn() -> Result<()>) -> Result<T> + Send + 'static,
) -> Result<T> {
    let id = request_id(&raw_id)?;
    let requests = requests.inner().clone();
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut slots = requests.0.lock().map_err(|_| BUSY)?;
        if slots.len() >= 8 || slots.contains_key(&id) {
            return Err(BUSY);
        }
        slots.insert(id, cancel.clone());
    }
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let checkpoint = || {
            if cancel.load(Ordering::Relaxed) {
                Err(CANCELLED)
            } else {
                Ok(())
            }
        };
        let result = state.with_store(|s| {
            checkpoint()?;
            s.bounded_search(cancel.clone(), |s| run(s, &checkpoint))
        });
        if let Ok(mut slots) = requests.0.lock() {
            slots.remove(&id);
        }
        result
    })
    .await
    .map_err(|_| IO)?
}

#[tauri::command]
pub async fn search_library(
    state: State<'_, AppState>,
    requests: State<'_, SearchRequests>,
    request_id: String,
    query: LibraryQuery,
) -> Result<LibraryResults> {
    search(state, requests, request_id, move |s, checkpoint| {
        s.search_library(query, checkpoint)
    })
    .await
}

#[tauri::command]
pub async fn search_document_hits(
    state: State<'_, AppState>,
    requests: State<'_, SearchRequests>,
    request_id: String,
    query: GroupQuery,
) -> Result<GroupResults> {
    search(state, requests, request_id, move |s, checkpoint| {
        s.search_group(query, checkpoint)
    })
    .await
}

#[tauri::command]
pub async fn search_document(
    state: State<'_, AppState>,
    requests: State<'_, SearchRequests>,
    request_id: String,
    id: String,
    query: String,
    options: FindOptions,
) -> Result<DocumentResults> {
    search(state, requests, request_id, move |s, checkpoint| {
        s.search_document(&id, &query, options, checkpoint)
    })
    .await
}

#[tauri::command]
pub fn cancel_search(requests: State<'_, SearchRequests>, token: String) -> Result<()> {
    if let Some(cancel) = requests
        .0
        .lock()
        .map_err(|_| BUSY)?
        .get(&request_id(&token)?)
    {
        cancel.store(true, Ordering::Relaxed);
    }
    Ok(())
}

#[tauri::command]
pub async fn get_index_status(state: State<'_, AppState>, filter: Filter) -> Result<Coverage> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        state.with_store(|s| s.filtered_search_coverage(filter))
    })
    .await
    .map_err(|_| IO)?
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SearchIndexEvent {
    Progress {
        processed: u32,
        failed: u32,
        stage: &'static str,
    },
    Finished {
        processed: u32,
        failed: u32,
    },
    Failed {
        error: Fault,
    },
}

#[tauri::command]
pub fn start_search_index(
    state: State<'_, AppState>,
    filter: Filter,
    events: Channel<SearchIndexEvent>,
) -> Result<String> {
    let job = state.tasks.begin()?;
    let task = job.id.to_string();
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut processed = 0;
        let mut failed = 0;
        let mut after = String::new();
        let mut work = || -> Result<()> {
            loop {
                job.checkpoint()?;
                let ids = state.with_store(|s| s.search_work(&filter, &after))?;
                if ids.is_empty() {
                    return Ok(());
                }
                for id in ids {
                    job.checkpoint()?;
                    if ensure_index(&state, &id, &job, |stage| {
                        events
                            .send(SearchIndexEvent::Progress {
                                processed,
                                failed,
                                stage,
                            })
                            .map_err(|_| IO)
                    })
                    .is_err()
                    {
                        job.checkpoint()?;
                        failed += 1;
                    }
                    processed += 1;
                    after = id;
                }
            }
        };
        let outcome = work();
        drop(job);
        let _ = events.send(match outcome {
            Ok(()) => SearchIndexEvent::Finished { processed, failed },
            Err(error) => SearchIndexEvent::Failed { error },
        });
    });
    Ok(task)
}
