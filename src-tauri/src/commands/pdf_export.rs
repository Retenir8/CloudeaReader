use crate::{
    pdf_export::{Info, Request, MAX_OUTPUT, MAX_PLAN},
    store_commands::AppState,
};
use cloudea_reader::storage::{
    annotations::{ExportOptions, ExportSelection, ExportSkipped},
    fault, Fault, Result, IO,
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    io::{Read, Write},
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};
use tauri::{ipc::Channel, State};
use zeroize::Zeroizing;

const EXPORT: Fault = fault("PDF_EXPORT", "无法可靠写入并验证标准 PDF 批注");
const RESTRICTED: Fault = fault(
    "PDF_EXPORT_RESTRICTED",
    "此 PDF 受密码或修改权限限制，无法导出带标注副本",
);
const EXISTING: Fault = fault(
    "PDF_EXPORT_EXISTS",
    "请选择一个新文件名，导出不会覆盖现有 PDF",
);
const CHANGED: Fault = fault(
    "PDF_EXPORT_CHANGED",
    "原文或选中的标注有变化，请重新预览确认",
);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub title: String,
    pub pages: u32,
    pub exportable: usize,
    pub skipped: Vec<ExportSkipped>,
    pub signed: bool,
    pub restricted: bool,
    pub stamp: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    pub path: PathBuf,
    pub exported_annotations: usize,
    pub skipped: Vec<ExportSkipped>,
    pub signature_warning: bool,
    pub source_hash_unchanged: bool,
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ExportEvent {
    Progress { stage: &'static str },
    Finished { result: ExportResult },
    Failed { error: Fault },
}

fn stamp(plan: &ExportSelection) -> Result<String> {
    let bytes =
        serde_json::to_vec(&(&plan.sha256, &plan.marks, &plan.skipped)).map_err(|_| EXPORT)?;
    if bytes.len() > MAX_PLAN {
        return Err(EXPORT);
    }
    Ok(hex::encode(Sha256::digest(bytes)))
}

fn source(
    state: &AppState,
    document: &str,
    expected: &str,
    mut receive: impl FnMut(&[u8]),
    check: &impl Fn() -> Result<()>,
) -> Result<()> {
    let size = state.with_store(|s| s.pdf_length(document))?;
    let mut hasher = Sha256::new();
    let mut offset = 0;
    while offset < size {
        check()?;
        let len = (size - offset).min(1 << 20) as usize;
        let data = Zeroizing::new(state.with_store(|s| s.read_pdf(document, offset, len))?);
        if data.len() != len {
            return Err(CHANGED);
        }
        hasher.update(&*data);
        receive(&data);
        offset += len as u64;
    }
    if hex::encode(hasher.finalize()) != expected
        || state.with_store(|s| s.export_source_hash(document))? != expected
    {
        return Err(CHANGED);
    }
    Ok(())
}

fn run_child(
    raw: Zeroizing<Vec<u8>>,
    request: &Request,
    check: &impl Fn() -> Result<()>,
) -> Result<(Info, Vec<u8>)> {
    check()?;
    let header = serde_json::to_vec(request).map_err(|_| EXPORT)?;
    if header.len() > MAX_PLAN {
        return Err(EXPORT);
    }
    let mut child = Command::new(std::env::current_exe()?)
        .arg("--annotate-pdf")
        .creation_flags(0x08000000)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let mut stdin = child.stdin.take().ok_or(IO)?;
    let reader = child.stdout.take().ok_or(IO)?;
    let input = std::thread::spawn(move || -> std::io::Result<()> {
        stdin.write_all(&(header.len() as u32).to_le_bytes())?;
        stdin.write_all(&header)?;
        stdin.write_all(&raw)
    });
    let output = std::thread::spawn(move || -> Result<(Info, Vec<u8>)> {
        let mut reader = std::io::BufReader::new(reader);
        let mut prefix = [0; 4];
        reader.read_exact(&mut prefix)?;
        let size = u32::from_le_bytes(prefix) as usize;
        if size > 4096 {
            return Err(EXPORT);
        }
        let mut meta = vec![0; size];
        reader.read_exact(&mut meta)?;
        let info: Info = serde_json::from_slice(&meta).map_err(|_| EXPORT)?;
        let mut bytes = Vec::new();
        reader
            .take((MAX_OUTPUT + 1) as u64)
            .read_to_end(&mut bytes)?;
        if bytes.len() > MAX_OUTPUT {
            return Err(EXPORT);
        }
        Ok((info, bytes))
    });
    let status = (|| -> Result<()> {
        let deadline = Instant::now() + Duration::from_secs(75);
        loop {
            check()?;
            if let Some(status) = child.try_wait()? {
                return if status.success() {
                    Ok(())
                } else {
                    Err(EXPORT)
                };
            }
            if Instant::now() > deadline {
                return Err(EXPORT);
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    })();
    let _ = child.kill();
    let _ = child.wait();
    let sent = input.join().map_err(|_| IO)?;
    let received = output.join().map_err(|_| IO)?;
    status?;
    sent?;
    received
}

#[tauri::command]
pub async fn preview_annotated_pdf_export(
    state: State<'_, AppState>,
    document: String,
    options: ExportOptions,
) -> Result<Preview> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (title, plan) = state.with_store(|s| {
            Ok((
                s.paper(&document)?.title,
                s.selected_export_marks(&document, options)?,
            ))
        })?;
        let stamp = stamp(&plan)?;
        let mut bytes = Zeroizing::new(Vec::new());
        source(
            &state,
            &document,
            &plan.sha256,
            |chunk| bytes.extend_from_slice(chunk),
            &|| Ok(()),
        )?;
        let (info, _) = run_child(
            bytes,
            &Request {
                write: false,
                marks: Vec::new(),
            },
            &|| Ok(()),
        )?;
        Ok(Preview {
            title,
            pages: info.pages,
            exportable: plan.marks.len(),
            skipped: plan.skipped,
            signed: info.signed,
            restricted: info.restricted,
            stamp,
        })
    })
    .await
    .map_err(|_| IO)?
}

fn pdf_file_title(title: &str) -> String {
    let clean: String = title
        .chars()
        .map(|c| {
            if c.is_control() || "<>:\"/\\|?*".contains(c) {
                '_'
            } else {
                c
            }
        })
        .take(90)
        .collect();
    format!("{}-带标注.pdf", clean.trim().trim_end_matches('.'))
}

fn save_copy(path: &Path, bytes: &[u8], check: &impl Fn() -> Result<()>) -> Result<()> {
    let dir = path.parent().ok_or(IO)?;
    let mut file = tempfile::Builder::new()
        .prefix(".cloudea-export-")
        .tempfile_in(dir)?;
    for part in bytes.chunks(1 << 20) {
        check()?;
        file.write_all(part)?;
    }
    file.as_file().sync_all()?;
    check()?;
    file.persist_noclobber(path).map_err(|e| {
        if e.error.kind() == std::io::ErrorKind::AlreadyExists {
            EXISTING
        } else {
            IO
        }
    })?;
    Ok(())
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Confirmation {
    document: String,
    options: ExportOptions,
    stamp: String,
    allow_skipped: bool,
    allow_signature_change: bool,
}

#[tauri::command]
pub async fn export_annotated_pdf(
    window: tauri::Window,
    state: State<'_, AppState>,
    confirmation: Confirmation,
    events: Channel<ExportEvent>,
) -> Result<Option<String>> {
    let state = state.inner().clone();
    let current = state.clone();
    let document = confirmation.document.clone();
    let title = tauri::async_runtime::spawn_blocking(move || {
        current.with_store(|s| Ok(s.paper(&document)?.title))
    })
    .await
    .map_err(|_| IO)??;
    let Some(output) = rfd::AsyncFileDialog::new()
        .set_parent(&window)
        .set_title("保存带标注的 PDF 副本")
        .add_filter("PDF", &["pdf"])
        .set_file_name(pdf_file_title(&title))
        .save_file()
        .await
    else {
        return Ok(None);
    };
    let target = output.path().to_owned();
    if !target
        .extension()
        .is_some_and(|s| s.eq_ignore_ascii_case("pdf"))
    {
        return Err(EXPORT);
    }
    if target.try_exists()? {
        return Err(EXISTING);
    }
    let job = state.tasks.begin()?;
    let id = job.id.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let progress = |stage| events.send(ExportEvent::Progress { stage }).map_err(|_| IO);
        let check = || job.checkpoint();
        let work = || -> Result<ExportResult> {
            let document = &confirmation.document;
            let plan =
                state.with_store(|s| s.selected_export_marks(document, confirmation.options))?;
            if stamp(&plan)? != confirmation.stamp
                || (!plan.skipped.is_empty() && !confirmation.allow_skipped)
            {
                return Err(CHANGED);
            }
            if plan.marks.is_empty() {
                return Err(EXPORT);
            }
            progress("正在验证原件完整性")?;
            let mut raw = Zeroizing::new(Vec::new());
            source(
                &state,
                document,
                &plan.sha256,
                |part| raw.extend_from_slice(part),
                &check,
            )?;
            progress("正在写入标准 PDF 注释")?;
            let count = plan.marks.len();
            let (info, bytes) = run_child(
                raw,
                &Request {
                    write: true,
                    marks: plan.marks,
                },
                &check,
            )?;
            if info.restricted {
                return Err(RESTRICTED);
            }
            if info.signed && !confirmation.allow_signature_change {
                return Err(CHANGED);
            }
            if info.written != count || bytes.is_empty() {
                return Err(EXPORT);
            }
            progress("正在复核副本与原件")?;
            source(&state, document, &plan.sha256, |_| {}, &check)?;
            save_copy(&target, &bytes, &check)?;
            Ok(ExportResult {
                path: target,
                exported_annotations: info.written,
                skipped: plan.skipped,
                signature_warning: info.signed,
                source_hash_unchanged: true,
            })
        };
        let result = work();
        drop(job);
        let _ = events.send(match result {
            Ok(result) => ExportEvent::Finished { result },
            Err(error) => ExportEvent::Failed { error },
        });
    });
    Ok(Some(id))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copy_never_clobbers_and_cancelled_write_leaves_no_plaintext() {
        let directory = tempfile::tempdir().unwrap();
        let original = directory.path().join("original.pdf");
        std::fs::write(&original, b"private original").unwrap();
        assert_eq!(
            save_copy(&original, b"new bytes", &|| Ok(())),
            Err(EXISTING)
        );
        assert_eq!(std::fs::read(&original).unwrap(), b"private original");
        let cancelled = fault("CANCELLED", "test cancellation");
        let calls = std::cell::Cell::new(0);
        assert_eq!(
            save_copy(
                &directory.path().join("cancelled.pdf"),
                b"partial copy",
                &|| {
                    calls.set(calls.get() + 1);
                    if calls.get() > 1 {
                        Err(cancelled)
                    } else {
                        Ok(())
                    }
                }
            ),
            Err(cancelled)
        );
        assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 1);
    }
}
