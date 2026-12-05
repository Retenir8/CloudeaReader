use crate::store_commands::AppState;
use cloudea_reader::{
    license::Status,
    storage::{Result, IO},
};
use tauri::State;

#[tauri::command]
pub async fn license_status(state: State<'_, AppState>) -> Result<Status> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.with_store(|s| s.license_status()))
        .await
        .map_err(|_| IO)?
}
#[tauri::command]
pub async fn install_license(state: State<'_, AppState>, file: String) -> Result<Status> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.with_store(|s| s.install_license(&file)))
        .await
        .map_err(|_| IO)?
}

#[tauri::command]
pub async fn export_backup(state: State<'_, AppState>, password: String) -> Result<bool> {
    let password = zeroize::Zeroizing::new(password);
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let Some(path) = rfd::FileDialog::new()
            .set_title("保存加密阅读备份")
            .add_filter("CloudeaReader 加密备份", &["cloudea"])
            .set_file_name("CloudeaReader-backup.cloudea")
            .save_file()
        else {
            return Ok(false);
        };
        if path.extension().is_none_or(|ext| ext != "cloudea") {
            return Err(cloudea_reader::storage::library::INVALID);
        }
        state.with_store(|s| s.write_backup(&path, &password))?;
        Ok(true)
    })
    .await
    .map_err(|_| IO)?
}

#[tauri::command]
pub async fn import_backup(state: State<'_, AppState>, password: String) -> Result<bool> {
    let password = zeroize::Zeroizing::new(password);
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let Some(path) = rfd::FileDialog::new()
            .set_title("选择要恢复的加密备份")
            .add_filter("CloudeaReader 加密备份", &["cloudea"])
            .pick_file()
        else {
            return Ok(false);
        };
        state.restore_backup(&path, &password)?;
        Ok(true)
    })
    .await
    .map_err(|_| IO)?
}
