use crate::store_commands::AppState;
use cloudea_reader::{
    parser::{Block, Parsed},
    storage::{fault, Fault, Result, IO},
};
use serde::Serialize;
use std::{
    io::{Read, Write},
    os::windows::process::CommandExt,
    process::{Command, Stdio},
    time::{Duration, Instant},
};
use tauri::{ipc::Channel, State};
#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum IndexEvent {
    Progress { stage: &'static str },
    Ready,
    Failed { error: Fault },
}
#[tauri::command]
pub fn start_parse(
    state: State<'_, AppState>,
    id: String,
    events: Channel<IndexEvent>,
) -> Result<String> {
    let job = state.tasks.begin()?;
    let task = job.id.to_string();
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let work = || -> Result<()> {
            if state.with_store(|s| s.indexed(&id))? {
                return Ok(());
            }
            let progress = |stage| events.send(IndexEvent::Progress { stage }).map_err(|_| IO);
            progress("正在提取文本与坐标")?;
            let size = state.with_store(|s| s.pdf_length(&id))?;
            let mut child = Command::new(std::env::current_exe()?)
                .arg("--parse-pdf")
                .creation_flags(0x08000000)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()?;
            let parse_error = fault("PARSE_FAILED", "此文献无法可靠重排，可继续阅读原版");
            let mut stdin = child.stdin.take().ok_or(IO)?;
            let output = child.stdout.take().ok_or(IO)?;
            let output = std::thread::spawn(move || {
                serde_json::from_reader::<_, Parsed>(output.take(64 * 1024 * 1024))
            });
            let attempt = || -> Result<()> {
                let deadline = Instant::now() + Duration::from_secs(120);
                let mut offset = 0;
                while offset < size {
                    job.checkpoint()?;
                    let n = (size - offset).min(1024 * 1024) as usize;
                    let bytes = state.with_store(|s| s.read_pdf(&id, offset, n))?;
                    stdin.write_all(&bytes).map_err(|_| parse_error)?;
                    offset += n as u64
                }
                drop(stdin);
                loop {
                    job.checkpoint()?;
                    if let Some(status) = child.try_wait()? {
                        return if status.success() {
                            Ok(())
                        } else {
                            Err(parse_error)
                        };
                    }
                    if Instant::now() > deadline {
                        return Err(parse_error);
                    }
                    std::thread::sleep(Duration::from_millis(30))
                }
            };
            let result = attempt();
            let _ = child.kill();
            let _ = child.wait();
            let parsed = output.join().map_err(|_| parse_error)?;
            result?;
            let parsed = parsed.map_err(|_| parse_error)?;
            job.checkpoint()?;
            progress("正在保存段落索引")?;
            state.with_store(|s| s.save_ir(&id, parsed))
        };
        let result = work();
        drop(job);
        let _ = events.send(match result {
            Ok(()) => IndexEvent::Ready,
            Err(error) => IndexEvent::Failed { error },
        });
    });
    Ok(task)
}
#[tauri::command]
pub async fn get_document_blocks(
    state: State<'_, AppState>,
    id: String,
    page: u32,
) -> Result<Vec<Block>> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.with_store(|s| s.blocks(&id, page)))
        .await
        .map_err(|_| IO)?
}
#[tauri::command]
pub async fn resolve_anchor(
    state: State<'_, AppState>,
    anchor: cloudea_reader::storage::ir::Anchor,
) -> Result<cloudea_reader::storage::ir::Anchor> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.with_store(|s| s.resolve(&anchor)))
        .await
        .map_err(|_| IO)?
}
