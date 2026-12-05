use crate::{pet_commands::ReadingSessions, store_commands::AppState};
use cloudea_reader::storage::{
    library::INVALID,
    statistics::{ReadingDetail, Statistics},
    Result, IO,
};
use std::time::Instant;
use tauri::{Manager, State, WebviewWindow};
use uuid::Uuid;

#[tauri::command]
pub async fn reading_tick(
    window: WebviewWindow,
    state: State<'_, AppState>,
    sessions: State<'_, ReadingSessions>,
    session_id: String,
    page: u32,
    visible: bool,
    idle_ms: u64,
) -> Result<()> {
    let session = Uuid::parse_str(&session_id).map_err(|_| INVALID)?;
    let focused = visible && window.is_focused().unwrap_or(false);
    let state = state.inner().clone();
    let sessions = sessions.inner().clone();
    let now = Instant::now();
    tauri::async_runtime::spawn_blocking(move || {
        state.with_store(|store| {
            let limit = u64::from(store.idle_seconds()?) * 1000;
            let history = sessions.access(session, |s| {
                s.clock
                    .tick(now, page, focused, idle_ms, limit)
                    .map(|(page, ms)| (s.document.clone(), page, ms))
            })?;
            if let Some((id, page, ms)) = history {
                store.record_reading(&session_id, &id, page, ms)?;
            }
            Ok(())
        })
    })
    .await
    .map_err(|_| IO)?
}
#[tauri::command]
pub async fn reading_statistics(state: State<'_, AppState>) -> Result<Statistics> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.with_store(|s| s.statistics()))
        .await
        .map_err(|_| IO)?
}
#[tauri::command]
pub async fn set_reading_idle(state: State<'_, AppState>, seconds: u32) -> Result<()> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        state.with_store(|s| s.change_idle_seconds(seconds))
    })
    .await
    .map_err(|_| IO)?
}
#[tauri::command]
pub async fn reading_detail(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<ReadingDetail> {
    let dictionary = app
        .path()
        .resource_dir()
        .map_err(|_| IO)?
        .join("resources/ecdict.db");
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        state.with_store(|s| s.reading_detail(&id, &dictionary))
    })
    .await
    .map_err(|_| IO)?
}
