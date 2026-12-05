use crate::store_commands::AppState;
use cloudea_reader::storage::{
    context::{ReadingContext, Viewport},
    library::INVALID,
    Result, BUSY, IO,
};
#[cfg(debug_assertions)]
use serde::Serialize;
use std::{
    sync::{Arc, Mutex},
    time::SystemTime,
};
#[cfg(debug_assertions)]
use tauri::ipc::Channel;
use tauri::State;
use uuid::Uuid;

#[derive(Default, Clone)]
pub struct ReadingSessions(Arc<Mutex<Option<ReaderSession>>>);

pub(crate) struct ReaderSession {
    id: Uuid,
    pub(crate) document: String,
    pub(crate) context: Option<ReadingContext>,
    updated_at: SystemTime,
    sequence: u32,
    #[cfg(debug_assertions)]
    demo: Option<Uuid>,
    pub(crate) ai: crate::ai_commands::SessionAi,
    pub(crate) clock: cloudea_reader::storage::statistics::Clock,
}
impl ReadingSessions {
    fn begin(&self, document: Uuid) -> Result<String> {
        let id = Uuid::new_v4();
        *self.0.lock().map_err(|_| BUSY)? = Some(ReaderSession {
            id,
            document: document.to_string(),
            context: None,
            updated_at: SystemTime::now(),
            sequence: 0,
            #[cfg(debug_assertions)]
            demo: None,
            ai: Default::default(),
            clock: Default::default(),
        });
        Ok(id.to_string())
    }

    fn end(&self, id: Uuid) -> Result<()> {
        let mut active = self.0.lock().map_err(|_| BUSY)?;
        if active.as_ref().is_some_and(|s| s.id == id) {
            *active = None;
        }
        Ok(())
    }

    pub(crate) fn access<T>(&self, id: Uuid, f: impl FnOnce(&mut ReaderSession) -> T) -> Result<T> {
        let mut active = self.0.lock().map_err(|_| BUSY)?;
        let session = active.as_mut().filter(|s| s.id == id).ok_or(INVALID)?;
        Ok(f(session))
    }
}

#[tauri::command]
pub fn begin_reader_session(sessions: State<'_, ReadingSessions>, id: String) -> Result<String> {
    let id = Uuid::parse_str(&id).map_err(|_| INVALID)?;
    sessions.begin(id)
}

#[tauri::command]
pub fn end_reader_session(sessions: State<'_, ReadingSessions>, session_id: String) -> Result<()> {
    let session_id = Uuid::parse_str(&session_id).map_err(|_| INVALID)?;
    sessions.end(session_id)
}

#[tauri::command]
pub async fn sync_reader_context(
    sessions: State<'_, ReadingSessions>,
    state: State<'_, AppState>,
    session_id: String,
    viewport: Viewport,
    sequence: u32,
) -> Result<ReadingContext> {
    let session_id = Uuid::parse_str(&session_id).map_err(|_| INVALID)?;
    let sessions = sessions.inner().clone();
    let state = state.inner().clone();
    let id = sessions.access(session_id, |s| s.document.clone())?;
    tauri::async_runtime::spawn_blocking(move || {
        let data = state.with_store(|store| store.reader_context(&id, viewport))?;
        sessions.access(session_id, |s| {
            if sequence > s.sequence {
                s.context = Some(data.clone());
                s.updated_at = SystemTime::now();
                s.sequence = sequence;
            }
        })?;
        Ok(data)
    })
    .await
    .map_err(|_| IO)?
}

#[cfg(debug_assertions)]
#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum DemoEvent {
    Delta { text: &'static str },
    Done,
}

#[cfg(debug_assertions)]
#[tauri::command]
pub fn start_pet_demo(
    sessions: State<'_, ReadingSessions>,
    session_id: String,
    events: Channel<DemoEvent>,
) -> Result<String> {
    let session_id = Uuid::parse_str(&session_id).map_err(|_| INVALID)?;
    let task = Uuid::new_v4();
    sessions.access(session_id, |session| session.demo = Some(task))?;
    let sessions = sessions.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        for text in [
            "这是本机交互演示。",
            "气泡正在逐段显示文本。",
            "配置模型后即可发送实际问题。",
        ] {
            std::thread::sleep(std::time::Duration::from_millis(300));
            if !sessions
                .access(session_id, |s| s.demo == Some(task))
                .unwrap_or(false)
                || events.send(DemoEvent::Delta { text }).is_err()
            {
                return;
            }
        }
        let complete = sessions
            .access(session_id, |s| {
                if s.demo != Some(task) {
                    return false;
                }
                s.demo = None;
                true
            })
            .unwrap_or(false);
        if complete {
            let _ = events.send(DemoEvent::Done);
        }
    });
    Ok(task.to_string())
}

#[cfg(debug_assertions)]
#[tauri::command]
pub fn stop_pet_demo(
    sessions: State<'_, ReadingSessions>,
    session_id: String,
    task_id: String,
) -> Result<()> {
    let session_id = Uuid::parse_str(&session_id).map_err(|_| INVALID)?;
    let task_id = Uuid::parse_str(&task_id).map_err(|_| INVALID)?;
    sessions.access(session_id, |s| {
        if s.demo == Some(task_id) {
            s.demo = None;
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_reader_cannot_use_or_close_new_document_session() {
        let sessions = ReadingSessions::default();
        let first = Uuid::parse_str(&sessions.begin(Uuid::new_v4()).unwrap()).unwrap();
        let next_document = Uuid::new_v4();
        let next = Uuid::parse_str(&sessions.begin(next_document).unwrap()).unwrap();
        assert!(sessions.access(first, |_| ()).is_err());
        sessions.end(first).unwrap();
        assert_eq!(
            sessions.access(next, |s| s.document.clone()).unwrap(),
            next_document.to_string()
        );
        sessions.end(next).unwrap();
        assert!(sessions.access(next, |_| ()).is_err());
    }
}
