use crate::{pet_commands::ReadingSessions, store_commands::AppState};
use cloudea_reader::{
    ai::{
        self,
        config::{self, Configuration, Profile, ProfileStatus, Protocol, Tier},
        Prepared, Request, Turn,
    },
    storage::{fault, library::INVALID, Fault, Result, BUSY, IO},
};
use futures_util::future::{AbortHandle, Abortable};
use serde::Serialize;
use std::time::{Duration, Instant};
use tauri::{ipc::Channel, State};
use uuid::Uuid;
use zeroize::Zeroizing;

#[derive(Default)]
pub(crate) struct SessionAi {
    preview: Option<(Uuid, Instant, Prepared)>,
    pub(crate) active: Option<(Uuid, AbortHandle)>,
    pub(crate) translation: Option<(Uuid, Instant, Vec<ai::translation::Batch>)>,
}
impl Drop for SessionAi {
    fn drop(&mut self) {
        if let Some((_, abort)) = &self.active {
            abort.abort();
        }
    }
}

#[tauri::command]
pub async fn ai_profile(state: State<'_, AppState>, tier: Tier) -> Result<Option<ProfileStatus>> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        state.with_store(|s| {
            Ok(s.repository
                .setting::<Configuration>(tier.setting())?
                .map(|c| ProfileStatus {
                    profile: c.profile,
                    has_key: c.credential.is_some(),
                }))
        })
    })
    .await
    .map_err(|_| IO)?
}

#[tauri::command]
pub async fn save_ai_profile(
    state: State<'_, AppState>,
    tier: Tier,
    mut profile: Profile,
    key: Option<String>,
) -> Result<()> {
    let key = key.map(Zeroizing::new);
    profile.normalize()?;
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        state.with_store(|s| {
            let old: Option<Configuration> = s.repository.setting(tier.setting())?;
            let fresh = key
                .as_ref()
                .filter(|key| !key.is_empty())
                .map(|key| config::save_credential(key))
                .transpose()?;
            let credential = fresh.clone().or_else(|| {
                old.as_ref()
                    .filter(|old| {
                        old.profile.protocol == profile.protocol
                            && old.profile.base_url == profile.base_url
                    })
                    .and_then(|old| old.credential.clone())
            });
            if let Err(error) = s.repository.set_setting(
                tier.setting(),
                &Configuration {
                    profile,
                    credential: credential.clone(),
                },
            ) {
                if let Some(id) = fresh {
                    config::remove_credential(&id);
                }
                return Err(error);
            }
            if let Some(id) = old
                .and_then(|c| c.credential)
                .filter(|id| credential.as_ref() != Some(id))
            {
                config::remove_credential(&id);
            }
            Ok(())
        })
    })
    .await
    .map_err(|_| IO)?
}

#[tauri::command]
pub async fn remove_ai_profile(state: State<'_, AppState>, tier: Tier) -> Result<()> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        state.with_store(|s| {
            let old: Option<Configuration> = s.repository.setting(tier.setting())?;
            s.repository.unset_setting(tier.setting())?;
            if let Some(id) = old.and_then(|c| c.credential) {
                config::remove_credential(&id);
            }
            Ok(())
        })
    })
    .await
    .map_err(|_| IO)?
}

#[tauri::command]
pub async fn test_ai_profile(state: State<'_, AppState>, tier: Tier) -> Result<()> {
    let state = state.inner().clone();
    let (config, secret) = tauri::async_runtime::spawn_blocking(move || {
        state.with_store(|s| {
            let config: Configuration = s
                .repository
                .setting(tier.setting())?
                .ok_or(config::UNCONFIGURED)?;
            config.profile.allowed(s.repository.network_mode()?)?;
            if config.profile.protocol != Protocol::Ollama {
                s.require_remote_license()?;
            }
            let key = config
                .credential
                .as_deref()
                .map(config::read_credential)
                .transpose()?;
            Ok::<_, Fault>((config, key))
        })
    })
    .await
    .map_err(|_| IO)??;
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(14))
        .build()
        .map_err(|_| IO)?;
    let mut req = client.get(format!("{}/models", config.profile.base_url));
    if let Some(key) = secret.as_ref() {
        req = if config.profile.protocol == Protocol::Gemini {
            req.header("x-goog-api-key", key.as_slice())
        } else {
            req.bearer_auth(std::str::from_utf8(key).map_err(|_| INVALID)?)
        };
    }
    let response = req
        .send()
        .await
        .map_err(|_| fault("AI_CONNECTION", "无法连接模型服务"))?;
    match response.status().as_u16() {
        200..=299 => Ok(()),
        401 | 403 => Err(fault("AI_AUTH", "模型服务拒绝认证，请检查 API Key")),
        429 => Err(fault("AI_LIMIT", "模型服务限流或配额不足")),
        _ => Err(fault(
            "AI_MODEL_LIST",
            "无法读取模型列表，请检查地址。部分兼容服务未实现此接口",
        )),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    id: String,
    endpoint: String,
    model: String,
    system: String,
    prompt: String,
    max_output: u32,
    image: Option<ai::visual::Image>,
}
fn uuid(value: &str) -> Result<Uuid> {
    Uuid::parse_str(value).map_err(|_| INVALID)
}

#[tauri::command]
pub async fn prepare_ai(
    sessions: State<'_, ReadingSessions>,
    state: State<'_, AppState>,
    session_id: String,
    request: Request,
) -> Result<Preview> {
    let session_id = uuid(&session_id)?;
    let sessions = sessions.inner().clone();
    let state = state.inner().clone();
    let (document, context) =
        sessions.access(session_id, |s| (s.document.clone(), s.context.clone()))?;
    tauri::async_runtime::spawn_blocking(move || {
        let plan = state.with_store(|s| {
            let history = if request.include_history {
                s.conversation(&document)?
            } else {
                vec![]
            };
            ai::prepare(s, &document, context, &history, request)
        })?;
        let id = Uuid::new_v4();
        let preview = Preview {
            id: id.to_string(),
            endpoint: plan.config.profile.endpoint(),
            model: plan.config.profile.model.clone(),
            system: plan.system.clone(),
            prompt: plan.prompt.clone(),
            max_output: ai::MAX_OUTPUT,
            image: plan.image.clone(),
        };
        sessions.access(session_id, |s| {
            s.ai.preview = Some((id, Instant::now(), plan))
        })?;
        Ok(preview)
    })
    .await
    .map_err(|_| IO)?
}

#[tauri::command]
pub fn list_reading_skills() -> Vec<ai::skills::AvailableSkill> {
    ai::skills::available()
}
#[tauri::command]
pub async fn get_ai_conversation(
    sessions: State<'_, ReadingSessions>,
    state: State<'_, AppState>,
    session_id: String,
) -> Result<Vec<Turn>> {
    let document = sessions.access(uuid(&session_id)?, |s| s.document.clone())?;
    crate::library_commands::run(state, move |s| s.conversation(&document)).await
}

#[derive(Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum AiEvent {
    Started,
    Delta {
        text: String,
    },
    Usage {
        input_tokens: u64,
        output_tokens: u64,
    },
    Completed {
        turn: Box<Turn>,
        saved: bool,
    },
    Cancelled,
    Error {
        error: Fault,
    },
}
const PREVIEW: Fault = fault("AI_PREVIEW", "发送预览已失效，请重新确认发送内容");

#[tauri::command]
pub async fn send_ai(
    sessions: State<'_, ReadingSessions>,
    state: State<'_, AppState>,
    session_id: String,
    preview_id: String,
    events: Channel<AiEvent>,
) -> Result<String> {
    let session_id = uuid(&session_id)?;
    let id = uuid(&preview_id)?;
    let (abort, registration) = AbortHandle::new_pair();
    let sessions = sessions.inner().clone();
    let state = state.inner().clone();
    let plan = sessions.access(session_id, |s| {
        if s.ai.active.is_some() {
            return Err(BUSY);
        }
        let (preview, created, plan) = s.ai.preview.take().ok_or(PREVIEW)?;
        if preview != id || created.elapsed() > Duration::from_secs(180) {
            return Err(PREVIEW);
        }
        s.ai.active = Some((id, abort));
        Ok(plan)
    })??;
    tauri::async_runtime::spawn(async move {
        let credential_state = state.clone();
        let flow = async {
            let cfg = plan.config.clone();
            let tier = plan.tier;
            let secret = tauri::async_runtime::spawn_blocking(move || {
                credential_state.with_store(|s| {
                    let current: Option<Configuration> = s.repository.setting(tier.setting())?;
                    if current.as_ref() != Some(&cfg) {
                        return Err(PREVIEW);
                    }
                    cfg.profile.allowed(s.repository.network_mode()?)?;
                    if cfg.profile.protocol != Protocol::Ollama {
                        s.require_remote_license()?;
                    }
                    cfg.credential
                        .as_deref()
                        .map(config::read_credential)
                        .transpose()
                })
            })
            .await
            .map_err(|_| IO)??;
            events.send(AiEvent::Started).map_err(|_| IO)?;
            let mut answer = String::new();
            ai::provider::stream(&plan, secret.as_ref().map(|key| key.as_slice()), |chunk| {
                if !chunk.text.is_empty() {
                    answer.push_str(&chunk.text);
                    if plan.skill.is_some() || !matches!(plan.action, ai::Action::Analyze) {
                        events
                            .send(AiEvent::Delta {
                                text: if plan.skill.is_some() {
                                    String::new()
                                } else {
                                    chunk.text
                                },
                            })
                            .map_err(|_| IO)?;
                    }
                }
                if let Some((input_tokens, output_tokens)) = chunk.usage {
                    events
                        .send(AiEvent::Usage {
                            input_tokens,
                            output_tokens,
                        })
                        .map_err(|_| IO)?;
                }
                Ok(())
            })
            .await?;
            Ok::<_, Fault>(answer)
        };
        let result = Abortable::new(flow, registration).await;
        let document = sessions
            .access(session_id, |s| {
                if !s
                    .ai
                    .active
                    .as_ref()
                    .is_some_and(|(running, _)| *running == id)
                {
                    return None;
                }
                let cancelled =
                    s.ai.active
                        .take()
                        .is_some_and(|(_, handle)| handle.is_aborted());
                Some((s.document.clone(), cancelled))
            })
            .ok()
            .flatten();
        let Some((document, cancelled)) = document else {
            return;
        };
        let terminal = match result {
            _ if cancelled => AiEvent::Cancelled,
            Err(_) => AiEvent::Cancelled,
            Ok(Err(error)) => AiEvent::Error { error },
            Ok(Ok(raw)) => {
                let (answer, mut citations, mut missing, analysis) =
                    ai::validate_answer(&raw, &plan);
                let skill = plan.skill.map(|id| {
                    let (result, source, unverified) = ai::skills::results(id, &raw, &plan);
                    if result.is_structured() {
                        citations = source;
                        missing = unverified;
                    }
                    result
                });
                let question = if plan.question.is_empty() {
                    match plan.action {
                        ai::Action::Explain => "术语释义",
                        ai::Action::Translate => "翻译所选原文",
                        ai::Action::Analyze => "拆解所选句子",
                        ai::Action::Ask => "文献问答",
                    }
                    .into()
                } else {
                    plan.question
                };
                let turn = Turn {
                    id: id.to_string(),
                    question,
                    answer,
                    citations,
                    missing,
                    analysis,
                    skill,
                };
                match tauri::async_runtime::spawn_blocking(move || {
                    let saved = state
                        .with_store(|s| s.record_ai_turn(&document, &turn))
                        .is_ok();
                    AiEvent::Completed {
                        turn: Box::new(turn),
                        saved,
                    }
                })
                .await
                {
                    Ok(event) => event,
                    Err(_) => AiEvent::Error { error: IO },
                }
            }
        };
        if sessions.access(session_id, |_| ()).is_ok() {
            let _ = events.send(terminal);
        }
    });
    Ok(id.to_string())
}

#[tauri::command]
pub fn cancel_ai(
    sessions: State<'_, ReadingSessions>,
    session_id: String,
    request_id: String,
) -> Result<()> {
    let request_id = uuid(&request_id)?;
    sessions.access(uuid(&session_id)?, |s| {
        if let Some((id, abort)) = &s.ai.active {
            if *id == request_id {
                abort.abort();
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use cloudea_reader::ai::{provider, Action};
    use std::{
        io::{BufRead, BufReader, Read, Write},
        net::TcpListener,
    };

    fn fixture(status: u16, body: &'static str) -> (String, std::thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let worker = std::thread::spawn(move || {
            let (mut service, _) = listener.accept().unwrap();
            service
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut reader = BufReader::new(&mut service);
            let mut headers = String::new();
            let mut length = 0;
            loop {
                let mut line = String::new();
                assert!(reader.read_line(&mut line).unwrap() > 0);
                if line == "\r\n" {
                    break;
                }
                if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    length = value.trim().parse().unwrap();
                }
                headers.push_str(&line);
            }
            let mut request = vec![0; length];
            reader.read_exact(&mut request).unwrap();
            write!(service,"HTTP/1.1 {status} Test\r\nContent-Length: {}\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n{body}",body.len()).unwrap();
            headers + std::str::from_utf8(&request).unwrap()
        });
        (base, worker)
    }
    fn plan(base: String, protocol: Protocol) -> Prepared {
        Prepared {
            config: Configuration {
                profile: Profile {
                    protocol,
                    base_url: base,
                    model: "fixture".into(),
                    enabled_offline: false,
                    supports_images: false,
                },
                credential: None,
            },
            tier: Tier::Light,
            system: "system".into(),
            prompt: "fixture prompt".into(),
            question: "fixture".into(),
            anchors: Default::default(),
            action: Action::Ask,
            skill: None,
            image: None,
        }
    }
    #[test]
    fn adapters_stream_text_and_isolate_provider_credentials() {
        for (protocol, sse, header) in [
            (Protocol::OpenAi, "data: {\"choices\":[{\"delta\":{\"content\":\"你好\"}}]}\r\n\r\ndata: [DONE]\r\n\r\n", "authorization: Bearer fixture-key"),
            (Protocol::Gemini, "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"你好\"}]},\"finishReason\":\"STOP\"}]}\n\n", "x-goog-api-key: fixture-key"),
        ] {
            let (base, server) = fixture(200,sse);
            let plan = plan(base,protocol);
            let mut output=String::new();
            tauri::async_runtime::block_on(provider::stream(&plan,Some(b"fixture-key"), |chunk| {
                output.push_str(&chunk.text);
                Ok(())
            })).unwrap();
            assert_eq!(output,"你好");
            let request = server.join().unwrap();
            assert!(request.contains(header));
            assert!(request.contains("fixture prompt"));
            assert!(!request.lines().next().unwrap().contains("fixture-key"));
        }
    }
    #[test]
    fn refuses_bad_sse_auth_and_quota() {
        for (status, body, code) in [
            (401, "", "AI_AUTH"),
            (429, "", "AI_LIMIT"),
            (200, "data: {bad}\n\n", "AI_STREAM"),
        ] {
            let (base, server) = fixture(status, body);
            let result = tauri::async_runtime::block_on(provider::stream(
                &plan(base, Protocol::OpenAi),
                None,
                |_| Ok(()),
            ));
            assert_eq!(result.unwrap_err().code, code);
            server.join().unwrap();
        }
    }
    #[test]
    fn offline_ollama_requires_loopback_and_explicit_setting() {
        use cloudea_reader::policy::NetworkMode;
        let mut p = plan("http://localhost:11434/v1".into(), Protocol::Ollama)
            .config
            .profile;
        p.normalize().unwrap();
        assert_eq!(p.base_url, "http://127.0.0.1:11434/v1");
        assert!(p.allowed(NetworkMode::Offline).is_err());
        p.enabled_offline = true;
        assert!(p.allowed(NetworkMode::Offline).is_ok());
        p.base_url = "http://192.0.2.2:11434/v1".into();
        assert!(p.normalize().is_err());
        p.protocol = Protocol::OpenAi;
        p.base_url = "https://example.com/v1?key=a".into();
        assert!(p.normalize().is_err());
    }
}
