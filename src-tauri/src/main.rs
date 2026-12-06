#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
#[path = "commands/ai.rs"]
mod ai_commands;
use ai_commands::*;
#[path = "commands/annotation.rs"]
mod annotation_commands;
use annotation_commands::*;
#[path = "commands/bookmarks.rs"]
mod bookmark_commands;
use bookmark_commands::*;
#[path = "library/extract.rs"]
mod extract;
#[path = "commands/index.rs"]
mod index_commands;
#[path = "commands/ocr.rs"]
mod ocr_commands;
use ocr_commands::*;
#[path = "commands/library.rs"]
mod library_commands;
#[path = "library/ocr.rs"]
mod ocr;
#[path = "library/pdf.rs"]
mod pdf;
#[path = "library/pdf_export.rs"]
mod pdf_export;
#[path = "commands/pdf_export.rs"]
mod pdf_export_commands;
use index_commands::*;
use pdf_export_commands::*;
#[path = "commands/search.rs"]
mod search_commands;
use search_commands::*;
#[path = "commands/license.rs"]
mod license_commands;
use license_commands::*;
#[cfg(debug_assertions)]
mod probes;
#[path = "library/remote.rs"]
mod remote;
#[path = "commands/reports.rs"]
mod report_commands;
use library_commands::*;
use report_commands::*;
#[path = "commands/marks.rs"]
mod marks_commands;
use marks_commands::*;
#[path = "commands/pet.rs"]
mod pet_commands;
use pet_commands::*;
#[path = "commands/shortcuts.rs"]
mod shortcut_commands;
use shortcut_commands::*;
#[path = "commands/statistics.rs"]
mod statistics_commands;
use statistics_commands::*;
#[path = "commands/store.rs"]
mod store_commands;
#[cfg(debug_assertions)]
use serde::Serialize;
use store_commands::*;
#[path = "commands/translation.rs"]
mod translation_commands;
#[cfg(debug_assertions)]
use tauri::ipc::Channel;
use tauri::Manager;
use translation_commands::*;

#[cfg(debug_assertions)]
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
fn app_is_debug() -> bool {
    cfg!(debug_assertions)
}

#[cfg(debug_assertions)]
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
    if std::env::args().nth(1).as_deref() == Some("--ocr-raster") {
        std::process::exit(if ocr::raster_helper() { 0 } else { 1 });
    }
    if std::env::args().nth(1).as_deref() == Some("--parse-pdf") {
        std::process::exit(if extract::helper() { 0 } else { 1 })
    }
    if std::env::args().nth(1).as_deref() == Some("--inspect-pdf") {
        std::process::exit(if pdf::helper() { 0 } else { 1 })
    }
    if std::env::args().nth(1).as_deref() == Some("--annotate-pdf") {
        std::process::exit(if pdf_export::helper() { 0 } else { 1 });
    }
    tauri::Builder::default()
        .manage(Files::default())
        .manage(ReadingSessions::default())
        .manage(SearchRequests::default())
        .on_window_event(|w, e| {
            if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = e {
                dropped(w, paths)
            }
        })
        .setup(|app| {
            let root = app.path().app_local_data_dir()?;
            #[cfg(debug_assertions)]
            let root = std::env::var_os("CLOUDEA_SMOKE_STORAGE")
                .map(std::path::PathBuf::from)
                .unwrap_or(root);
            app.manage(AppState::new(root));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_app_status,
            app_is_debug,
            #[cfg(debug_assertions)]
            run_probe,
            get_storage_status,
            set_network_mode,
            start_storage_check,
            choose_pdf,
            start_import,
            list_documents,
            get_document,
            library_sidebar,
            query_library,
            search_library,
            search_document_hits,
            search_document,
            get_index_status,
            cancel_search,
            start_search_index,
            set_collapsed_folders,
            save_folder,
            delete_folder,
            save_library_tag,
            delete_library_tag,
            organize_documents,
            set_document_tags,
            delete_document,
            vocabulary_sources,
            read_pdf_range,
            start_parse,
            get_document_blocks,
            resolve_anchor,
            list_outline,
            list_bookmarks,
            create_bookmark,
            update_bookmark,
            delete_bookmark,
            get_navigation_history,
            save_navigation_history,
            list_annotations,
            create_annotation,
            update_annotation,
            delete_annotation,
            preview_annotated_pdf_export,
            export_annotated_pdf,
            selection_anchor,
            lookup_word,
            bookmark_word,
            list_words,
            edit_word,
            delete_word,
            get_reference_mentions,
            get_reference_target,
            begin_reader_session,
            end_reader_session,
            sync_reader_context,
            get_pet_preferences,
            set_pet_preferences,
            get_shortcuts,
            set_shortcuts,
            ai_profile,
            save_ai_profile,
            remove_ai_profile,
            test_ai_profile,
            prepare_ai,
            list_reading_skills,
            list_reading_report_drafts,
            create_reading_report_draft,
            get_reading_report_draft,
            save_reading_report_notes,
            delete_reading_report_draft,
            send_ai,
            get_ai_conversation,
            cancel_ai,
            preview_translation,
            start_translation,
            edit_cached_translation,
            clear_translation_cache,
            reading_tick,
            reading_statistics,
            set_reading_idle,
            reading_detail,
            license_status,
            install_license,
            export_backup,
            import_backup,
            get_reading_progress,
            save_reading_progress,
            cancel_storage_check,
            detect_ocr_pages,
            get_ocr_resources,
            get_ocr_layer,
            start_ocr,
            remove_ocr_layer
        ])
        .run(tauri::generate_context!())
        .expect("CloudeaReader startup failed");
}
