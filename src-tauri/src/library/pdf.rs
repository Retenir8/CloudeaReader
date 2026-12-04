use cloudea_reader::storage::{
    library::{Metadata, LIMIT},
    Result, IO,
};
use serde::{Deserialize, Serialize};
use std::{
    ffi::{c_char, c_ulong, c_void},
    io::{Read, Write},
    os::windows::process::CommandExt,
    path::Path,
    process::{Command, Stdio},
    time::{Duration, Instant},
};

#[derive(Serialize, Deserialize)]
struct Info {
    pages: u32,
    title: String,
    authors: String,
}
fn inspect(path: &Path, bytes: &[u8]) -> Option<Info> {
    type H = *mut c_void;
    // This helper owns the PDFium instance and input bytes for the entire document lifetime.
    unsafe {
        let dll = libloading::Library::new(path).ok()?;
        let init = dll
            .get::<unsafe extern "system" fn()>(b"FPDF_InitLibrary")
            .ok()?;
        let destroy = dll
            .get::<unsafe extern "system" fn()>(b"FPDF_DestroyLibrary")
            .ok()?;
        let open = dll
            .get::<unsafe extern "system" fn(*const c_void, usize, *const c_char) -> H>(
                b"FPDF_LoadMemDocument64",
            )
            .ok()?;
        let close = dll
            .get::<unsafe extern "system" fn(H)>(b"FPDF_CloseDocument")
            .ok()?;
        let count = dll
            .get::<unsafe extern "system" fn(H) -> i32>(b"FPDF_GetPageCount")
            .ok()?;
        let meta = dll
            .get::<unsafe extern "system" fn(H, *const c_char, *mut c_void, c_ulong) -> c_ulong>(
                b"FPDF_GetMetaText",
            )
            .ok()?;
        init();
        let doc = open(bytes.as_ptr().cast(), bytes.len(), std::ptr::null());
        let info = if doc.is_null() {
            None
        } else {
            let field = |name: &std::ffi::CStr| {
                let n = meta(doc, name.as_ptr(), std::ptr::null_mut(), 0);
                if !(2..=65536).contains(&n) || n % 2 != 0 {
                    return String::new();
                }
                let mut buf = vec![0u16; (n / 2) as usize];
                if meta(doc, name.as_ptr(), buf.as_mut_ptr().cast(), n) != n {
                    return String::new();
                }
                String::from_utf16_lossy(&buf[..buf.len() - 1])
                    .trim()
                    .chars()
                    .filter(|c| !c.is_control())
                    .take(200)
                    .collect()
            };
            let pages = count(doc);
            let info = (pages > 0).then(|| Info {
                pages: pages as u32,
                title: field(c"Title"),
                authors: field(c"Author"),
            });
            close(doc);
            info
        };
        destroy();
        info
    }
}
pub fn helper() -> bool {
    let run = || -> Option<()> {
        let mut bytes = Vec::new();
        std::io::stdin()
            .take((LIMIT + 1) as u64)
            .read_to_end(&mut bytes)
            .ok()?;
        if bytes.len() > LIMIT {
            return None;
        }
        let exe = std::env::current_exe().ok()?;
        let info = inspect(&exe.parent()?.join("resources/pdfium.dll"), &bytes)?;
        serde_json::to_writer(std::io::stdout(), &info).ok()
    };
    run().is_some()
}
pub fn enrich(bytes: &[u8], meta: &mut Metadata, check: &impl Fn() -> Result<()>) -> Result<()> {
    check()?;
    let mut child = Command::new(std::env::current_exe()?)
        .arg("--inspect-pdf")
        .creation_flags(0x08000000)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let attempt = || -> Result<Option<Info>> {
        let mut stdin = child.stdin.take().ok_or(IO)?;
        for chunk in bytes.chunks(64 * 1024) {
            check()?;
            if stdin.write_all(chunk).is_err() {
                return Ok(None);
            }
        }
        drop(stdin);
        let start = Instant::now();
        loop {
            check()?;
            if let Some(code) = child.try_wait()? {
                if !code.success() {
                    return Ok(None);
                }
                break;
            }
            if start.elapsed() > Duration::from_secs(12) {
                return Ok(None);
            }
            std::thread::sleep(Duration::from_millis(20))
        }
        Ok(serde_json::from_reader(child.stdout.take().ok_or(IO)?.take(4096)).ok())
    };
    let mut attempt = attempt;
    let result = attempt();
    let _ = child.kill();
    let _ = child.wait();
    if let Some(info) = result? {
        if !info.title.is_empty()
            && !meta
                .identifier
                .as_ref()
                .is_some_and(|s| s.starts_with("10."))
        {
            meta.title = info.title
        }
        if meta.authors.is_empty() {
            meta.authors = info.authors
        }
        meta.pages = Some(info.pages)
    } else {
        meta.warning = "基础信息未能解析，可尝试打开原版 PDF".into()
    }
    Ok(())
}
