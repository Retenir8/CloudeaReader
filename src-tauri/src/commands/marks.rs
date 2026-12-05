use crate::{library_commands::run, store_commands::AppState};
use cloudea_reader::storage::{
    annotations::{Annotation, Color, MarkSelection, Saved},
    Result,
};
use tauri::State;

#[tauri::command]
pub async fn list_annotations(
    state: State<'_, AppState>,
    document: String,
) -> Result<Vec<Annotation>> {
    run(state, move |s| s.list_annotations(&document)).await
}
#[tauri::command]
pub async fn create_annotation(
    state: State<'_, AppState>,
    document: String,
    spans: Vec<MarkSelection>,
    color: Option<Color>,
    note: Option<String>,
) -> Result<Saved> {
    run(state, move |s| {
        s.create_annotation(&document, spans, color, note)
    })
    .await
}
#[tauri::command]
pub async fn update_annotation(
    state: State<'_, AppState>,
    document: String,
    id: String,
    color: Option<Color>,
    note: Option<String>,
) -> Result<Annotation> {
    run(state, move |s| {
        s.update_annotation(&document, &id, color, note)
    })
    .await
}
#[tauri::command]
pub async fn delete_annotation(
    state: State<'_, AppState>,
    document: String,
    id: String,
) -> Result<()> {
    run(state, move |s| s.delete_annotation(&document, &id)).await
}
