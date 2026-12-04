#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod probes;
#[path = "commands/store.rs"]
mod store_commands;
use serde::Serialize;
use store_commands::*;
use tauri::{ipc::Channel, Manager};

#[derive(Debug, Serialize)]
struct AppError {
    code: &'static str,
    message: String,
    recoverable: bool,
}

#[tauri::command]
fn get_app_status() -> &'static str {
    "CloudeaReader"
}

#[tauri::command]
async fn run_probe(
    app: tauri::AppHandle,
    kind: String,
    events: Channel<String>,
) -> Result<String, AppError> {
    let fail = |message: String| AppError {
        code: "PROBE_FAILED",
        message,
        recoverable: true,
    };
    events
        .send("开始验证".into())
        .map_err(|e| fail(e.to_string()))?;
    let result = tauri::async_runtime::spawn_blocking(move || match kind.as_str() {
        "storage" => probes::storage(),
        "keyring" => probes::credential(),
        "pdfium" => probes::pdf(&app.path().resource_dir()?.join("resources/pdfium.dll")),
        "tts" => probes::speech(),
        _ => Err("未知验证项目".into()),
    })
    .await
    .map_err(|e| fail(e.to_string()))?
    .map_err(|e| fail(e.to_string()))?;
    events
        .send("验证结束".into())
        .map_err(|e| fail(e.to_string()))?;
    Ok(result)
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            app.manage(AppState::new(app.path().app_local_data_dir()?));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_app_status,
            run_probe,
            get_storage_status,
            set_network_mode,
            start_storage_check,
            cancel_storage_check
        ])
        .run(tauri::generate_context!())
        .expect("CloudeaReader startup failed");
}
