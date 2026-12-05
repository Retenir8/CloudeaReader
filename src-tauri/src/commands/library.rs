use crate::{pdf, remote, store_commands::AppState};
use cloudea_reader::storage::collections::{LibraryPage, Organize, Placement, Query, Sidebar};
use cloudea_reader::{
    policy::RequestOrigin,
    storage::{
        fault,
        library::{validate, Imported, Metadata, Paper, WordSource, INVALID, LIMIT, SIZE},
        Fault, Result, Store, IO,
    },
};
use serde::{Deserialize, Serialize};
use std::{collections::VecDeque, fs::File, io::Read, path::PathBuf, sync::Mutex};
use tauri::{
    ipc::{Channel, Response},
    Emitter, Manager, State,
};
use uuid::Uuid;
#[derive(Default)]
pub struct Files(Mutex<VecDeque<(String, PathBuf)>>);
#[derive(Serialize, Clone)]
pub struct Choice {
    token: String,
    name: String,
}
impl Files {
    fn grant(&self, path: PathBuf) -> Result<Choice> {
        if !path
            .extension()
            .is_some_and(|s| s.eq_ignore_ascii_case("pdf"))
        {
            return Err(fault("FILE_TYPE", "请选择 PDF 文件"));
        }
        let name = path
            .file_name()
            .ok_or(INVALID)?
            .to_string_lossy()
            .into_owned();
        let token = Uuid::new_v4().to_string();
        let mut queue = self.0.lock().map_err(|_| IO)?;
        if queue.len() >= 64 {
            queue.pop_front();
        }
        queue.push_back((token.clone(), path));
        Ok(Choice { token, name })
    }
    fn get(&self, id: &str) -> Result<PathBuf> {
        self.0
            .lock()
            .map_err(|_| IO)?
            .iter()
            .find(|(k, _)| k == id)
            .map(|(_, v)| v.clone())
            .ok_or(INVALID)
    }
}
pub fn dropped(window: &tauri::Window, paths: &[PathBuf]) {
    if let Some(path) = paths.first() {
        let choice = window.state::<Files>().grant(path.clone());
        let _ = window.emit("library-drop", choice.map_err(|e| e.message));
    }
}
#[tauri::command]
pub async fn choose_pdf(window: tauri::Window, files: State<'_, Files>) -> Result<Option<Choice>> {
    let file = rfd::AsyncFileDialog::new()
        .set_parent(&window)
        .set_title("选择要导入的 PDF")
        .add_filter("PDF", &["pdf"])
        .pick_file()
        .await;
    file.map(|f| files.grant(f.path().into())).transpose()
}
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Input {
    Local {
        token: String,
        target: Option<String>,
    },
    Remote {
        value: String,
    },
}
#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Event {
    Progress { stage: &'static str },
    Finished { id: String, duplicate: bool },
    Failed { error: Fault },
}
#[tauri::command]
pub fn start_import(
    input: Input,
    events: Channel<Event>,
    state: State<'_, AppState>,
    files: State<'_, Files>,
    placement: Option<Placement>,
) -> Result<String> {
    let local = match &input {
        Input::Local { token, .. } => Some(files.get(token)?),
        _ => None,
    };
    let job = state.tasks.begin()?;
    let id = job.id.to_string();
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let progress = |stage| events.send(Event::Progress { stage }).map_err(|_| IO);
        let check = || job.checkpoint();
        let work = || -> Result<Imported> {
            let (mut meta, bytes, target) = match input {
                Input::Local { target, .. } => {
                    progress("读取文件")?;
                    let path = local.ok_or(INVALID)?;
                    let mut file = File::open(&path)?;
                    let stat = file.metadata()?;
                    if !stat.is_file() || stat.len() > LIMIT as u64 {
                        return Err(SIZE);
                    }
                    let mut bytes = Vec::with_capacity(stat.len() as usize);
                    let mut buf = [0; 65536];
                    loop {
                        check()?;
                        let n = file.read(&mut buf)?;
                        if n == 0 {
                            break;
                        }
                        if bytes.len() + n > LIMIT {
                            return Err(SIZE);
                        }
                        bytes.extend_from_slice(&buf[..n]);
                    }
                    (
                        Metadata {
                            title: path.file_stem().ok_or(INVALID)?.to_string_lossy().into(),
                            ..Default::default()
                        },
                        Some(bytes),
                        target,
                    )
                }
                Input::Remote { value } => {
                    progress("查询远程来源")?;
                    let gate = || {
                        check()?;
                        state.with_store(|s| {
                            if s.repository
                                .network_mode()?
                                .allows(RequestOrigin::UserAction)
                            {
                                Ok(())
                            } else {
                                Err(fault("OFFLINE", "当前为纯离线模式，请在设置中允许主动联网"))
                            }
                        })
                    };
                    let (m, b) = remote::fetch(&value, &gate)?;
                    (m, b, None)
                }
            };
            if let Some(b) = &bytes {
                progress("验证 PDF 与提取题录")?;
                validate(b)?;
                pdf::enrich(b, &mut meta, &check)?
            }
            check()?;
            progress("保存到加密资料库")?;
            state.with_store(|s| {
                check()?;
                match placement {
                    Some(placement) => {
                        s.import_organized(bytes.as_deref(), meta, target.as_deref(), placement)
                    }
                    None => s.import(bytes.as_deref(), meta, target.as_deref()),
                }
            })
        };
        let event = match work() {
            Ok(i) => Event::Finished {
                id: i.id,
                duplicate: i.duplicate,
            },
            Err(error) => Event::Failed { error },
        };
        drop(job);
        let _ = events.send(event);
    });
    Ok(id)
}
pub(crate) async fn run<T: Send + 'static>(
    state: State<'_, AppState>,
    f: impl FnOnce(&mut Store) -> Result<T> + Send + 'static,
) -> Result<T> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.with_store(f))
        .await
        .map_err(|_| IO)?
}
#[tauri::command]
pub async fn list_documents(state: State<'_, AppState>) -> Result<Vec<Paper>> {
    run(state, |s| s.papers()).await
}
#[tauri::command]
pub async fn get_document(state: State<'_, AppState>, id: String) -> Result<Paper> {
    run(state, move |s| s.paper(&id)).await
}
#[tauri::command]
pub async fn library_sidebar(state: State<'_, AppState>, scope: String) -> Result<Sidebar> {
    run(state, move |s| s.library_sidebar(&scope)).await
}
#[tauri::command]
pub async fn query_library(state: State<'_, AppState>, query: Query) -> Result<LibraryPage> {
    run(state, move |s| s.query_library(query)).await
}
#[tauri::command]
pub async fn set_collapsed_folders(state: State<'_, AppState>, ids: Vec<String>) -> Result<()> {
    run(state, move |s| s.set_collapsed_folders(ids)).await
}
#[tauri::command]
pub async fn save_folder(
    state: State<'_, AppState>,
    id: Option<String>,
    name: String,
    parent_id: Option<String>,
) -> Result<String> {
    run(state, move |s| s.save_folder(id, name, parent_id)).await
}
#[tauri::command]
pub async fn delete_folder(state: State<'_, AppState>, id: String) -> Result<Option<String>> {
    run(state, move |s| s.delete_folder(&id)).await
}
#[tauri::command]
pub async fn save_library_tag(
    state: State<'_, AppState>,
    id: Option<String>,
    name: String,
    color: Option<String>,
) -> Result<String> {
    run(state, move |s| s.save_library_tag(id, name, color)).await
}
#[tauri::command]
pub async fn delete_library_tag(state: State<'_, AppState>, id: String) -> Result<()> {
    run(state, move |s| s.delete_library_tag(&id)).await
}
#[tauri::command]
pub async fn organize_documents(state: State<'_, AppState>, request: Organize) -> Result<()> {
    run(state, move |s| s.organize_documents(request)).await
}
#[tauri::command]
pub async fn set_document_tags(
    state: State<'_, AppState>,
    id: String,
    tags: Vec<String>,
) -> Result<()> {
    run(state, move |s| s.set_tags(&id, tags)).await
}
#[tauri::command]
pub async fn delete_document(state: State<'_, AppState>, id: String, keep: bool) -> Result<()> {
    run(state, move |s| s.delete(&id, keep)).await
}
#[tauri::command]
pub async fn vocabulary_sources(state: State<'_, AppState>) -> Result<Vec<WordSource>> {
    run(state, |s| s.words()).await
}
#[tauri::command]
pub async fn read_pdf_range(
    state: State<'_, AppState>,
    id: String,
    start: u64,
    count: usize,
) -> Result<Response> {
    run(state, move |s| {
        s.read_pdf(&id, start, count).map(Response::new)
    })
    .await
}
use cloudea_reader::storage::reading::Position;
#[tauri::command]
pub async fn get_reading_progress(
    state: State<'_, AppState>,
    id: String,
) -> Result<Option<Position>> {
    run(state, move |s| s.position(&id)).await
}
#[tauri::command]
pub async fn save_reading_progress(
    state: State<'_, AppState>,
    id: String,
    position: Position,
) -> Result<()> {
    run(state, move |s| s.save_position(&id, position)).await
}
