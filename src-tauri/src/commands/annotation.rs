use crate::store_commands::AppState;
use cloudea_reader::{
    dictionary::{self, Definition},
    storage::{
        ir::{Anchor, Selection},
        references::{ReferenceMention, ReferenceTarget},
        vocabulary::{WordDetails, WordEntry},
        Result, IO,
    },
};
use tauri::{Manager, State};

#[tauri::command]
pub async fn lookup_word(app: tauri::AppHandle, text: String) -> Result<Option<Definition>> {
    let path = app
        .path()
        .resource_dir()
        .map_err(|_| IO)?
        .join("resources/ecdict.db");
    tauri::async_runtime::spawn_blocking(move || dictionary::lookup(&path, &text))
        .await
        .map_err(|_| IO)?
}

#[tauri::command]
pub async fn bookmark_word(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    id: String,
    selection: Selection,
) -> Result<()> {
    let path = app
        .path()
        .resource_dir()
        .map_err(|_| IO)?
        .join("resources/ecdict.db");
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let entry = dictionary::lookup(&path, &selection.quote)?;
        state.with_store(|store| {
            store.bookmark(&id, &selection, entry.as_ref().map(|e| e.word.as_str()))
        })
    })
    .await
    .map_err(|_| IO)?
}

#[tauri::command]
pub async fn list_words(state: State<'_, AppState>) -> Result<Vec<WordEntry>> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.with_store(|store| store.word_book()))
        .await
        .map_err(|_| IO)?
}
#[tauri::command]
pub async fn edit_word(state: State<'_, AppState>, id: String, details: WordDetails) -> Result<()> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        state.with_store(|store| store.edit_word(&id, details))
    })
    .await
    .map_err(|_| IO)?
}
#[tauri::command]
pub async fn delete_word(state: State<'_, AppState>, id: String) -> Result<()> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.with_store(|store| store.delete_word(&id)))
        .await
        .map_err(|_| IO)?
}
#[tauri::command]
pub async fn selection_anchor(
    state: State<'_, AppState>,
    id: String,
    selection: Selection,
) -> Result<Anchor> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        state.with_store(|store| store.selection_anchor(&id, &selection))
    })
    .await
    .map_err(|_| IO)?
}
#[tauri::command]
pub async fn get_reference_mentions(
    state: State<'_, AppState>,
    id: String,
    page: u32,
) -> Result<Vec<ReferenceMention>> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        state.with_store(|store| store.reference_mentions(&id, page))
    })
    .await
    .map_err(|_| IO)?
}
#[tauri::command]
pub async fn get_reference_target(
    state: State<'_, AppState>,
    id: String,
    key: String,
) -> Result<Option<ReferenceTarget>> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        state.with_store(|store| store.reference_target(&id, &key))
    })
    .await
    .map_err(|_| IO)?
}
