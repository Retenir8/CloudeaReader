use crate::{library_commands::run, store_commands::AppState};
use cloudea_reader::storage::{
    bookmarks::{Bookmark, BookmarkInput, History, OutlineEntry, SavedHistory},
    Result,
};
use tauri::State;

#[tauri::command]
pub async fn get_navigation_history(
    state: State<'_, AppState>,
    document: String,
) -> Result<SavedHistory> {
    run(state, move |s| s.saved_navigation(&document)).await
}

#[tauri::command]
pub async fn save_navigation_history(
    state: State<'_, AppState>,
    document: String,
    history: Option<History>,
) -> Result<()> {
    run(state, move |s| s.save_navigation(&document, history)).await
}

#[tauri::command]
pub async fn list_outline(
    state: State<'_, AppState>,
    document: String,
) -> Result<Vec<OutlineEntry>> {
    run(state, move |s| s.extracted_outline(&document)).await
}

#[tauri::command]
pub async fn list_bookmarks(state: State<'_, AppState>, document: String) -> Result<Vec<Bookmark>> {
    run(state, move |s| s.bookmarks(&document)).await
}

#[tauri::command]
pub async fn create_bookmark(
    state: State<'_, AppState>,
    document: String,
    input: BookmarkInput,
) -> Result<Bookmark> {
    run(state, move |s| s.create_bookmark(&document, input)).await
}

#[tauri::command]
pub async fn update_bookmark(
    state: State<'_, AppState>,
    document: String,
    id: String,
    name: String,
) -> Result<Bookmark> {
    run(state, move |s| s.rename_bookmark(&document, &id, &name)).await
}

#[tauri::command]
pub async fn delete_bookmark(
    state: State<'_, AppState>,
    document: String,
    id: String,
) -> Result<()> {
    run(state, move |s| s.delete_bookmark(&document, &id)).await
}
