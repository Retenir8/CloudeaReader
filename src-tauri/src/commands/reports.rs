use crate::{library_commands::run, pet_commands::ReadingSessions, store_commands::AppState};
use cloudea_reader::{
    ai::visual::Picture,
    storage::{
        library::INVALID,
        reports::{Draft, History, Notes, ORIGINAL_PROMPT},
        Result,
    },
};
use serde::Serialize;
use tauri::State;
use uuid::Uuid;

fn document(sessions: &ReadingSessions, id: &str) -> Result<String> {
    sessions.access(Uuid::parse_str(id).map_err(|_| INVALID)?, |reader| {
        reader.document.clone()
    })
}

#[derive(Serialize)]
pub struct ReportShelf {
    prompt: &'static str,
    history: Vec<History>,
}

#[tauri::command]
pub async fn list_reading_report_drafts(
    state: State<'_, AppState>,
    sessions: State<'_, ReadingSessions>,
    session_id: String,
) -> Result<ReportShelf> {
    let document = document(&sessions, &session_id)?;
    run(state, move |store| {
        Ok(ReportShelf {
            prompt: ORIGINAL_PROMPT,
            history: store.report_drafts(&document)?,
        })
    })
    .await
}

#[tauri::command]
pub async fn create_reading_report_draft(
    state: State<'_, AppState>,
    sessions: State<'_, ReadingSessions>,
    session_id: String,
    first: u32,
    last: u32,
    picture: Option<Picture>,
) -> Result<Draft> {
    let document = document(&sessions, &session_id)?;
    run(state, move |store| {
        store.create_report_draft(&document, first, last, picture)
    })
    .await
}

#[tauri::command]
pub async fn get_reading_report_draft(
    state: State<'_, AppState>,
    sessions: State<'_, ReadingSessions>,
    session_id: String,
    id: String,
) -> Result<Draft> {
    let document = document(&sessions, &session_id)?;
    run(state, move |store| store.report_draft(&document, &id)).await
}

#[tauri::command]
pub async fn save_reading_report_notes(
    state: State<'_, AppState>,
    sessions: State<'_, ReadingSessions>,
    session_id: String,
    id: String,
    notes: Notes,
) -> Result<()> {
    let document = document(&sessions, &session_id)?;
    run(state, move |store| {
        store.save_report_notes(&document, &id, notes)
    })
    .await
}

#[tauri::command]
pub async fn delete_reading_report_draft(
    state: State<'_, AppState>,
    sessions: State<'_, ReadingSessions>,
    session_id: String,
    id: String,
) -> Result<bool> {
    let document = document(&sessions, &session_id)?;
    run(state, move |store| {
        store.delete_report_draft(&document, &id)
    })
    .await
}
