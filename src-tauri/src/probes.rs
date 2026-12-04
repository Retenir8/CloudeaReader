use libloading::Library;
use rusqlite::Connection;
use std::{
    error::Error,
    ffi::{c_char, c_int, c_void},
    path::Path,
    process::Command,
    sync::Mutex,
};
use uuid::Uuid;

type ProbeResult = Result<String, Box<dyn Error + Send + Sync>>;
const SAMPLE: &[u8] = include_bytes!("../../public/specimen.pdf");

pub fn storage() -> ProbeResult {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("probe.db");
    let key = Uuid::new_v4().simple().to_string();
    {
        let conn = Connection::open(&path)?;
        conn.pragma_update(None, "key", &key)?;
        let _: String = conn.query_row("PRAGMA cipher_version", [], |r| r.get(0))?;
        conn.execute_batch("CREATE TABLE proof(value INTEGER); INSERT INTO proof VALUES(42)")?;
    }
    let wrong = Connection::open(&path)?;
    wrong.pragma_update(None, "key", "different")?;
    if wrong
        .query_row("SELECT value FROM proof", [], |r| r.get::<_, i32>(0))
        .is_ok()
    {
        return Err("错误密钥仍可读取".into());
    }
    let conn = Connection::open(&path)?;
    conn.pragma_update(None, "key", &key)?;
    let value: i32 = conn.query_row("SELECT value FROM proof", [], |r| r.get(0))?;
    if value != 42 {
        return Err("重开校验失败".into());
    }
    Ok("加密库已关闭并重开，错误密钥读取失败".into())
}

pub fn credential() -> ProbeResult {
    let entry = keyring::Entry::new("CloudeaReader/Phase00", &Uuid::new_v4().to_string())?;
    let nonce = Uuid::new_v4().to_string();
    entry.set_password(&nonce)?;
    let recovered = entry.get_password();
    entry.delete_credential()?;
    if recovered? != nonce {
        return Err("凭据回读不匹配".into());
    }
    Ok("测试凭据已写入、回读并清除".into())
}

pub fn speech() -> ProbeResult {
    use std::os::windows::process::CommandExt;
    let script = r#"$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Speech; $s=New-Object System.Speech.Synthesis.SpeechSynthesizer; try { $v=$s.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.TwoLetterISOLanguageName -eq 'en' } | Select-Object -First 1; if (!$v) { throw 'No English voice installed' }; $s.SelectVoice($v.VoiceInfo.Name); $s.Speak('Cloudea Reader. A quiet place to read.'); Write-Output $v.VoiceInfo.Name } finally { $s.Dispose() }"#;
    let out = Command::new("powershell.exe")
        .creation_flags(0x08000000)
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .output()?;
    if !out.status.success() {
        return Err("Windows 英文语音或音频输出不可用".into());
    }
    Ok(format!(
        "系统朗读结束 · {}",
        String::from_utf8_lossy(&out.stdout).trim()
    ))
}

// The global PDFium instance must be initialized, used, and destroyed on one thread at a time.
static PDF_LOCK: Mutex<()> = Mutex::new(());
pub fn pdf(path: &Path) -> ProbeResult {
    let _guard = PDF_LOCK.lock().map_err(|_| "PDFium lock unavailable")?;
    type Handle = *mut c_void;
    // All symbols are resolved before initialization. SAMPLE stays alive for the document lifetime.
    unsafe {
        let dll = Library::new(path)?;
        let init = dll.get::<unsafe extern "system" fn()>(b"FPDF_InitLibrary")?;
        let destroy = dll.get::<unsafe extern "system" fn()>(b"FPDF_DestroyLibrary")?;
        let open = dll
            .get::<unsafe extern "system" fn(*const c_void, usize, *const c_char) -> Handle>(
                b"FPDF_LoadMemDocument64",
            )?;
        let close = dll.get::<unsafe extern "system" fn(Handle)>(b"FPDF_CloseDocument")?;
        let page =
            dll.get::<unsafe extern "system" fn(Handle, c_int) -> Handle>(b"FPDF_LoadPage")?;
        let close_page = dll.get::<unsafe extern "system" fn(Handle)>(b"FPDF_ClosePage")?;
        let text = dll.get::<unsafe extern "system" fn(Handle) -> Handle>(b"FPDFText_LoadPage")?;
        let close_text = dll.get::<unsafe extern "system" fn(Handle)>(b"FPDFText_ClosePage")?;
        let count =
            dll.get::<unsafe extern "system" fn(Handle) -> c_int>(b"FPDFText_CountChars")?;
        let unicode =
            dll.get::<unsafe extern "system" fn(Handle, c_int) -> u32>(b"FPDFText_GetUnicode")?;
        let bounds = dll.get::<unsafe extern "system" fn(
            Handle,
            c_int,
            *mut f64,
            *mut f64,
            *mut f64,
            *mut f64,
        ) -> c_int>(b"FPDFText_GetCharBox")?;
        init();
        let doc = open(SAMPLE.as_ptr().cast(), SAMPLE.len(), std::ptr::null());
        let mut result: ProbeResult = Err("无法提取样本字符".into());
        if !doc.is_null() {
            let p = page(doc, 0);
            if !p.is_null() {
                let t = text(p);
                if !t.is_null() {
                    let content: String = (0..count(t))
                        .filter_map(|i| char::from_u32(unicode(t, i)))
                        .collect();
                    let (mut l, mut r, mut b, mut top) = (0., 0., 0., 0.);
                    if content.starts_with("Reading")
                        && bounds(t, 0, &mut l, &mut r, &mut b, &mut top) != 0
                        && r > l
                        && top > b
                    {
                        result = Ok(format!(
                            "首字 R · PDF 坐标 ({l:.1}, {b:.1})–({r:.1}, {top:.1})"
                        ));
                    }
                    close_text(t);
                }
                close_page(p);
            }
            close(doc);
        }
        destroy();
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn encrypted_reopen() {
        storage().unwrap();
    }
    #[test]
    fn credential_roundtrip() {
        credential().unwrap();
    }
    #[test]
    fn pdf_text_bounds() {
        pdf(&Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/pdfium.dll")).unwrap();
    }
    #[test]
    #[ignore = "plays audible speech"]
    fn english_voice() {
        speech().unwrap();
    }
}
