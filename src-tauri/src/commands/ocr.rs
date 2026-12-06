use crate::{
    index_commands::ensure_index, ocr, pet_commands::ReadingSessions, store_commands::AppState,
};
use cloudea_reader::{
    storage::{
        fault,
        library::INVALID,
        ocr::{Layer, PageStatus},
        Fault, Result, IO,
    },
    tasks::Job,
};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::{ipc::Channel, AppHandle, Manager, State};
use uuid::Uuid;

const RESOURCES: Fault = fault("OCR_RESOURCES", "缺少本地 Tesseract 5 或所选语言模型");
const NO_PAGES: Fault = fault("OCR_RANGE", "请选择 1 到 32 个有效页码");
const MAX_PAGES: usize = 32;

fn engine(app: &AppHandle) -> Option<PathBuf> {
    #[cfg(debug_assertions)]
    if let Some(path) = std::env::var_os("CLOUDEA_SMOKE_OCR_ENGINE").map(PathBuf::from) {
        return path.is_absolute().then_some(path);
    }
    let bundled = app.path().resource_dir().ok()?.join("resources/ocr");
    let system = PathBuf::from(std::env::var_os("ProgramFiles")?).join("Tesseract-OCR");
    [bundled, system]
        .into_iter()
        .find(|path| path.join("tesseract.exe").is_file())
}

fn models(engine: &Path, language: &str) -> bool {
    engine.join("tesseract.exe").is_file()
        && language.split('+').all(|name| {
            engine
                .join("tessdata")
                .join(format!("{name}.traineddata"))
                .is_file()
        })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Resources {
    engine_version: Option<String>,
    english: bool,
    bilingual: bool,
    orientation: bool,
}

#[tauri::command]
pub async fn get_ocr_resources(app: AppHandle) -> Result<Resources> {
    tauri::async_runtime::spawn_blocking(move || {
        let engine = engine(&app);
        let version = engine
            .as_ref()
            .and_then(|path| ocr::version(path, &|| Ok(())).ok());
        let supports = |language| {
            version.is_some() && engine.as_ref().is_some_and(|path| models(path, language))
        };
        let english = supports("eng");
        let bilingual = supports("chi_sim+eng");
        let orientation = supports("osd");
        Resources {
            engine_version: version,
            english,
            bilingual,
            orientation,
        }
    })
    .await
    .map_err(|_| IO)
}

#[tauri::command]
pub async fn detect_ocr_pages(state: State<'_, AppState>, id: String) -> Result<Vec<PageStatus>> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.with_store(|store| store.ocr_pages(&id)))
        .await
        .map_err(|_| IO)?
}

#[tauri::command]
pub async fn get_ocr_layer(
    state: State<'_, AppState>,
    id: String,
    page: u32,
) -> Result<Option<Layer>> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        state.with_store(|store| store.ocr_layer(&id, page))
    })
    .await
    .map_err(|_| IO)?
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Language {
    English,
    ChineseEnglish,
}

impl Language {
    fn code(self) -> &'static str {
        match self {
            Self::English => "eng",
            Self::ChineseEnglish => "chi_sim+eng",
        }
    }
}

#[derive(Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Event {
    Indexing {
        message: &'static str,
    },
    Recognizing {
        page: u32,
        total: usize,
        completed: usize,
    },
    Page {
        page: u32,
        confidence: Option<f32>,
        warning: Option<&'static str>,
    },
    Finished {
        success: usize,
        skipped: usize,
        failed: usize,
    },
    Cancelled,
    Failed {
        error: Fault,
    },
}

struct Recognition {
    id: String,
    session: Uuid,
    pages: Vec<u32>,
    language: &'static str,
    engine: PathBuf,
    events: Channel<Event>,
}

impl Recognition {
    fn run(&self, state: &AppState, sessions: &ReadingSessions, job: &Job) -> Result<Event> {
        let checkpoint = || {
            job.checkpoint()?;
            if sessions
                .access(self.session, |reader| reader.document == self.id)
                .unwrap_or(false)
            {
                Ok(())
            } else {
                Err(fault("CANCELLED", "阅读焦点已切换"))
            }
        };
        checkpoint()?;
        ensure_index(state, &self.id, job, |message| {
            self.events
                .send(Event::Indexing { message })
                .map_err(|_| IO)
        })?;
        let engine_version = ocr::version(&self.engine, &checkpoint)?;
        let statuses = state.with_store(|store| store.ocr_pages(&self.id))?;
        if self
            .pages
            .iter()
            .any(|page| *page as usize >= statuses.len())
        {
            return Err(NO_PAGES);
        }
        let mut pdf = None;
        let (mut success, mut skipped, mut failed) = (0, 0, 0);
        for (completed, &page) in self.pages.iter().enumerate() {
            checkpoint()?;
            let status = &statuses[page as usize];
            if matches!(status.state, "native" | "recognized") {
                skipped += 1;
                self.events
                    .send(Event::Page {
                        page,
                        confidence: status.confidence,
                        warning: Some(if status.state == "native" {
                            "已有可靠原文，已跳过"
                        } else {
                            "已有识别结果，已跳过"
                        }),
                    })
                    .map_err(|_| IO)?;
                continue;
            }
            self.events
                .send(Event::Recognizing {
                    page,
                    total: self.pages.len(),
                    completed,
                })
                .map_err(|_| IO)?;
            if pdf.is_none() {
                let size = state.with_store(|store| store.pdf_length(&self.id))?;
                let mut buffer = Vec::with_capacity(size as usize);
                while buffer.len() < size as usize {
                    checkpoint()?;
                    let offset = buffer.len() as u64;
                    let chunk = state.with_store(|store| {
                        store.read_pdf(&self.id, offset, (size - offset).min(1024 * 1024) as usize)
                    })?;
                    if chunk.is_empty() {
                        return Err(IO);
                    }
                    buffer.extend_from_slice(&chunk);
                }
                pdf = Some(buffer);
            }
            let source_id = state.with_store(|store| store.ocr_source(&self.id, page))?;
            let output = ocr::recognize(
                &self.engine,
                &engine_version,
                pdf.as_deref().ok_or(IO)?,
                page,
                source_id,
                self.language,
                &checkpoint,
            );
            let (confidence, warning) = match output {
                Ok(layer) => {
                    checkpoint()?;
                    let confidence = layer.confidence;
                    state.with_store(|store| store.save_ocr_layer(&self.id, layer))?;
                    success += 1;
                    (
                        Some(confidence),
                        (confidence < 0.55).then_some("识别置信度低，请核对扫描原文"),
                    )
                }
                Err(error) if error.code != "CANCELLED" => {
                    failed += 1;
                    (None, Some(error.message))
                }
                Err(error) => return Err(error),
            };
            self.events
                .send(Event::Page {
                    page,
                    confidence,
                    warning,
                })
                .map_err(|_| IO)?;
        }
        Ok(Event::Finished {
            success,
            skipped,
            failed,
        })
    }
}

#[tauri::command]
pub fn start_ocr(
    app: AppHandle,
    state: State<'_, AppState>,
    sessions: State<'_, ReadingSessions>,
    session_id: String,
    mut pages: Vec<u32>,
    language: Language,
    events: Channel<Event>,
) -> Result<String> {
    if pages.is_empty() || pages.len() > MAX_PAGES {
        return Err(NO_PAGES);
    }
    let session = Uuid::parse_str(&session_id).map_err(|_| INVALID)?;
    let id = sessions.access(session, |reader| reader.document.clone())?;
    let path = engine(&app).ok_or(RESOURCES)?;
    let language = language.code();
    if !models(&path, language) {
        return Err(RESOURCES);
    }
    pages.sort_unstable();
    pages.dedup();
    let operation = Recognition {
        id,
        session,
        pages,
        language,
        engine: path,
        events,
    };
    let job = state.tasks.begin()?;
    let task = job.id.to_string();
    let state = state.inner().clone();
    let sessions = sessions.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let result = operation.run(&state, &sessions, &job);
        drop(job);
        let final_event = match result {
            Ok(result) => result,
            Err(error) if error.code == "CANCELLED" => Event::Cancelled,
            Err(error) => Event::Failed { error },
        };
        let _ = operation.events.send(final_event);
    });
    Ok(task)
}

#[tauri::command]
pub async fn remove_ocr_layer(
    state: State<'_, AppState>,
    sessions: State<'_, ReadingSessions>,
    session_id: String,
    page: u32,
) -> Result<bool> {
    let id = Uuid::parse_str(&session_id).map_err(|_| INVALID)?;
    let id = sessions.access(id, |reader| reader.document.clone())?;
    let job = state.tasks.begin()?;
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _job = job;
        state.with_store(|store| store.remove_ocr_layer(&id, page))
    })
    .await
    .map_err(|_| IO)?
}
