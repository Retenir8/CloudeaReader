use cloudea_reader::{
    parser::Rect,
    storage::{
        fault,
        library::LIMIT,
        ocr::{bounds, is_cjk, Layer, Line, Word},
        Result, IO,
    },
};
use std::{
    ffi::{c_char, c_void},
    io::{Read, Write},
    os::windows::{io::AsRawHandle, process::CommandExt},
    path::Path,
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};

const MAX_PIXELS: usize = 6_000_000;
const RENDER_DPI: f64 = 240.0;
const MAX_WORKING_SET: usize = 320 * 1024 * 1024;
const OUTPUT_LIMIT: u64 = 4 * 1024 * 1024;
const TIMEOUT: Duration = Duration::from_secs(30);
pub const PROCESS: cloudea_reader::storage::Fault =
    fault("OCR_PROCESS", "本地识别进程停止、超时或超过资源限制");
pub const EMPTY: cloudea_reader::storage::Fault =
    fault("OCR_NO_TEXT", "未识别出可用文字，可继续阅读原版");

#[derive(Clone, Copy)]
struct Size {
    w: usize,
    h: usize,
}

struct Raster {
    size: Size,
    pixels: Vec<u8>,
}

impl Raster {
    fn load(bytes: Vec<u8>) -> Result<Self> {
        let (width, height) = bytes.get(..8).ok_or(PROCESS)?.split_at(4);
        let size = Size {
            w: u32::from_le_bytes(width.try_into().map_err(|_| PROCESS)?) as usize,
            h: u32::from_le_bytes(height.try_into().map_err(|_| PROCESS)?) as usize,
        };
        let pixels = bytes.len() - 8;
        if size.w < 16
            || size.h < 16
            || pixels > MAX_PIXELS
            || size.w.checked_mul(size.h) != Some(pixels)
        {
            return Err(PROCESS);
        }
        Ok(Self {
            size,
            pixels: bytes[8..].to_vec(),
        })
    }

    fn encoded(&self, rotation: u16) -> (Size, Vec<u8>) {
        let Size { w, h } = self.size;
        let size = if matches!(rotation, 90 | 270) {
            Size { w: h, h: w }
        } else {
            self.size
        };
        let mut ppm = format!("P5\n{} {}\n255\n", size.w, size.h).into_bytes();
        ppm.reserve(self.pixels.len());
        for y in 0..size.h {
            for x in 0..size.w {
                let (px, py) = match rotation {
                    90 => (y, h - 1 - x),
                    180 => (w - 1 - x, h - 1 - y),
                    270 => (w - 1 - y, x),
                    _ => (x, y),
                };
                ppm.push(self.pixels[py * w + px]);
            }
        }
        (size, ppm)
    }
}

fn render(source: &[u8], number: i32, output: &mut impl Write) -> Option<()> {
    use std::ptr::null;
    type Handle = *mut c_void;
    let executable = std::env::current_exe().ok()?;
    let path = executable.parent()?.join("resources/pdfium.dll");
    // The helper exclusively owns the PDFium library, input bytes and external bitmap.
    unsafe {
        let dll = libloading::Library::new(path).ok()?;
        macro_rules! sym {
            ($name:literal,$kind:ty) => {
                dll.get::<$kind>(concat!($name, "\0").as_bytes()).ok()?
            };
        }
        let init = sym!("FPDF_InitLibrary", unsafe extern "system" fn());
        let destroy = sym!("FPDF_DestroyLibrary", unsafe extern "system" fn());
        let open = sym!(
            "FPDF_LoadMemDocument64",
            unsafe extern "system" fn(*const c_void, usize, *const c_char) -> Handle
        );
        let close = sym!("FPDF_CloseDocument", unsafe extern "system" fn(Handle));
        let load_page = sym!(
            "FPDF_LoadPage",
            unsafe extern "system" fn(Handle, i32) -> Handle
        );
        let close_page = sym!("FPDF_ClosePage", unsafe extern "system" fn(Handle));
        let width = sym!(
            "FPDF_GetPageWidthF",
            unsafe extern "system" fn(Handle) -> f32
        );
        let height = sym!(
            "FPDF_GetPageHeightF",
            unsafe extern "system" fn(Handle) -> f32
        );
        let create = sym!(
            "FPDFBitmap_CreateEx",
            unsafe extern "system" fn(i32, i32, i32, *mut c_void, i32) -> Handle
        );
        let free = sym!("FPDFBitmap_Destroy", unsafe extern "system" fn(Handle));
        let render_page = sym!(
            "FPDF_RenderPageBitmap",
            unsafe extern "system" fn(Handle, Handle, i32, i32, i32, i32, i32, i32)
        );
        init();
        let doc = open(source.as_ptr().cast(), source.len(), null());
        let page = if doc.is_null() {
            std::ptr::null_mut()
        } else {
            load_page(doc, number)
        };
        let render = || {
            if page.is_null() {
                return None;
            }
            let (w, h) = (f64::from(width(page)), f64::from(height(page)));
            if !w.is_finite() || !h.is_finite() || w < 5.0 || h < 5.0 {
                return None;
            }
            let scale = (RENDER_DPI / 72.0)
                .min((MAX_PIXELS as f64 / (w * h)).sqrt())
                .min(4096.0 / w.max(h));
            let (w, h) = ((w * scale).floor() as i32, (h * scale).floor() as i32);
            if w < 16 || h < 16 {
                return None;
            }
            let stride = (w + 3) & !3;
            let mut buf = vec![255u8; (stride * h) as usize];
            let image = create(w, h, 1, buf.as_mut_ptr().cast(), stride);
            if image.is_null() {
                return None;
            }
            render_page(image, page, 0, 0, w, h, 0, 0);
            free(image);
            if w != stride {
                for row in 0..h as usize {
                    let start = row * stride as usize;
                    buf.copy_within(start..start + w as usize, row * w as usize);
                }
            }
            buf.truncate((w * h) as usize);
            Some((w, h, buf))
        };
        let result = render();
        if !page.is_null() {
            close_page(page);
        }
        if !doc.is_null() {
            close(doc);
        }
        destroy();
        let (w, h, pixels) = result?;
        output.write_all(&w.to_le_bytes()).ok()?;
        output.write_all(&h.to_le_bytes()).ok()?;
        output.write_all(&pixels).ok()
    }
}

pub fn raster_helper() -> bool {
    let page = std::env::args()
        .nth(2)
        .and_then(|value| value.parse::<i32>().ok());
    let mut source = Vec::new();
    std::io::stdin()
        .take((LIMIT + 1) as u64)
        .read_to_end(&mut source)
        .is_ok()
        && source.len() <= LIMIT
        && page.is_some_and(|page| render(&source, page, &mut std::io::stdout().lock()).is_some())
}

#[repr(C)]
struct MemoryCounters {
    bytes: u32,
    faults: u32,
    peak_working_set: usize,
    other: [usize; 7],
}

#[link(name = "psapi")]
extern "system" {
    fn GetProcessMemoryInfo(process: *mut c_void, counters: *mut MemoryCounters, size: u32) -> i32;
}

fn over_memory(child: &Child) -> bool {
    let bytes = std::mem::size_of::<MemoryCounters>() as u32;
    let mut counters = MemoryCounters {
        bytes,
        faults: 0,
        peak_working_set: 0,
        other: [0; 7],
    };
    let readable = unsafe { GetProcessMemoryInfo(child.as_raw_handle(), &mut counters, bytes) };
    readable != 0 && counters.peak_working_set > MAX_WORKING_SET
}

fn run(
    command: &mut Command,
    input: &[u8],
    limit: u64,
    checkpoint: &impl Fn() -> Result<()>,
) -> Result<Vec<u8>> {
    checkpoint()?;
    let mut child = command
        .creation_flags(0x08000000)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| PROCESS)?;
    let mut stdin = child.stdin.take().ok_or(IO)?;
    let stdout = child.stdout.take().ok_or(IO)?;
    std::thread::scope(|scope| {
        let writer = scope.spawn(move || stdin.write_all(input));
        let reader = scope.spawn(move || {
            let mut out = Vec::new();
            stdout.take(limit + 1).read_to_end(&mut out)?;
            Ok::<_, std::io::Error>(out)
        });
        let deadline = Instant::now() + TIMEOUT;
        let result = (|| loop {
            checkpoint()?;
            if over_memory(&child) || Instant::now() >= deadline {
                return Err(PROCESS);
            }
            if let Some(exit) = child.try_wait()? {
                return if exit.success() { Ok(()) } else { Err(PROCESS) };
            }
            std::thread::sleep(Duration::from_millis(25));
        })();
        let _ = child.kill();
        let _ = child.wait();
        let written = writer.join().map_err(|_| PROCESS)?;
        let out = reader.join().map_err(|_| PROCESS)?;
        result?;
        written.map_err(|_| PROCESS)?;
        let out = out.map_err(|_| PROCESS)?;
        if out.len() as u64 > limit {
            return Err(PROCESS);
        }
        Ok(out)
    })
}

fn tesseract(engine: &Path) -> Command {
    let mut command = Command::new(engine.join("tesseract.exe"));
    command.current_dir(engine).env("OMP_THREAD_LIMIT", "1");
    command
}

pub fn version(engine: &Path, checkpoint: &impl Fn() -> Result<()>) -> Result<String> {
    let output = run(tesseract(engine).arg("--version"), &[], 8192, checkpoint)?;
    String::from_utf8_lossy(&output)
        .lines()
        .next()
        .filter(|line| line.starts_with("tesseract v5."))
        .map(str::to_owned)
        .ok_or(PROCESS)
}

fn direction(output: &[u8]) -> u16 {
    let output = String::from_utf8_lossy(output);
    let field = |name: &str| {
        output
            .lines()
            .find_map(|line| line.strip_prefix(name).map(str::trim))
    };
    if field("Orientation confidence:")
        .and_then(|value| value.parse::<f32>().ok())
        .unwrap_or(0.0)
        >= 3.0
    {
        return field("Rotate:")
            .and_then(|value| value.parse::<u16>().ok())
            .filter(|rotation| matches!(rotation, 90 | 180 | 270))
            .unwrap_or(0);
    }
    0
}

pub fn original_rect(rect: Rect, rotation: u16) -> Rect {
    let Rect { x, y, w, h } = rect;
    match rotation {
        90 => Rect {
            x: y,
            y: (1.0 - x - w).max(0.0),
            w: h,
            h: w,
        },
        180 => Rect {
            x: (1.0 - x - w).max(0.0),
            y: (1.0 - y - h).max(0.0),
            w,
            h,
        },
        270 => Rect {
            x: (1.0 - y - h).max(0.0),
            y: x,
            w: h,
            h: w,
        },
        _ => rect,
    }
}

fn extract_lines(tsv: &str, size: Size, rotation: u16) -> Result<Vec<Line>> {
    let mut current = [0; 3];
    let mut lines: Vec<Line> = Vec::new();
    for row in tsv.lines().skip(1) {
        let cells: Vec<_> = row.splitn(12, '\t').collect();
        if cells.len() != 12 || cells[0] != "5" {
            continue;
        }
        let word = cells[11].trim();
        if word.is_empty() || word.chars().count() > 160 || word.chars().any(char::is_control) {
            continue;
        }
        let [Ok(x), Ok(y), Ok(w), Ok(h)] =
            [cells[6], cells[7], cells[8], cells[9]].map(str::parse::<usize>)
        else {
            continue;
        };
        if x >= size.w || y >= size.h || w == 0 || h == 0 || w > size.w - x || h > size.h - y {
            continue;
        }
        let confidence = cells[10].parse::<f32>().unwrap_or(0.0) / 100.0;
        if !confidence.is_finite() || !(0.0..=1.0).contains(&confidence) {
            continue;
        }
        let rect = original_rect(
            Rect {
                x: x as f32 / size.w as f32,
                y: y as f32 / size.h as f32,
                w: w as f32 / size.w as f32,
                h: h as f32 / size.h as f32,
            },
            rotation,
        );
        let key = [cells[2], cells[3], cells[4]].map(|value| value.parse().unwrap_or(0));
        if key != current || lines.is_empty() {
            if lines.len() == 800 {
                break;
            }
            current = key;
            lines.push(Line {
                rect,
                paragraph: [key[0], key[1]],
                words: Vec::new(),
            });
        }
        let line = lines.last_mut().ok_or(PROCESS)?;
        if line.words.len() >= 80 {
            continue;
        }
        let space_before = line.words.last().is_some_and(|last| {
            !(last.text.chars().last().is_some_and(is_cjk)
                && word.chars().next().is_some_and(is_cjk))
        });
        line.rect = bounds(line.rect, rect);
        line.words.push(Word {
            text: word.into(),
            rect,
            confidence,
            space_before,
        });
    }
    if lines.is_empty() {
        return Err(EMPTY);
    }
    Ok(lines)
}

pub fn recognize(
    engine: &Path,
    engine_version: &str,
    source: &[u8],
    page_index: u32,
    source_id: String,
    language: &str,
    checkpoint: &impl Fn() -> Result<()>,
) -> Result<Layer> {
    let raster = Raster::load(run(
        Command::new(std::env::current_exe()?)
            .arg("--ocr-raster")
            .arg(page_index.to_string()),
        source,
        MAX_PIXELS as u64 + 8,
        checkpoint,
    )?)?;
    let (size, first) = raster.encoded(0);
    let tessdata = engine.join("tessdata");
    let mut orientation = tesseract(engine);
    orientation
        .args(["stdin", "stdout", "--psm", "0", "-l", "osd", "--dpi", "240"])
        .arg("--tessdata-dir")
        .arg(&tessdata);
    let rotation = if tessdata.join("osd.traineddata").is_file() {
        run(&mut orientation, &first, 8192, checkpoint).map_or(0, |output| direction(&output))
    } else {
        0
    };
    let (size, ppm) = if rotation == 0 {
        (size, first)
    } else {
        raster.encoded(rotation)
    };
    let mut recognition = tesseract(engine);
    recognition
        .args([
            "stdin",
            "stdout",
            "--oem",
            "1",
            "--psm",
            "3",
            "--dpi",
            "240",
            "-l",
            language,
            "-c",
            "tessedit_create_tsv=1",
        ])
        .arg("--tessdata-dir")
        .arg(tessdata);
    let result = run(&mut recognition, &ppm, OUTPUT_LIMIT, checkpoint)?;
    let tsv = std::str::from_utf8(&result).map_err(|_| PROCESS)?;
    let lines = extract_lines(tsv, size, rotation)?;
    let words = lines.iter().flat_map(|line| &line.words);
    let confidence = words.clone().map(|word| word.confidence).sum::<f32>() / words.count() as f32;
    Ok(Layer {
        page_index,
        source_id,
        engine_version: engine_version.into(),
        language: language.into(),
        rotation,
        confidence,
        lines,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn boxes_return_to_the_displayed_raster_after_direction_correction() {
        let tsv = "header\n5\t1\t1\t1\t1\t1\t20\t10\t30\t12\t95\t证据\n5\t1\t1\t1\t1\t2\t54\t10\t18\t12\t91\t定位";
        let lines = extract_lines(tsv, Size { w: 100, h: 200 }, 90).unwrap();
        assert_eq!(lines.len(), 1);
        let line = &lines[0];
        assert_eq!(line.words.len(), 2);
        assert!(!line.words[1].space_before);
        let rect = line.words[0].rect;
        for (actual, expected) in [(rect.x, 0.05), (rect.y, 0.5), (rect.w, 0.06), (rect.h, 0.3)] {
            assert!((actual - expected).abs() < 0.0001);
        }
    }
}
