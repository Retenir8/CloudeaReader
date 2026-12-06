use cloudea_reader::{
    parser::{layout, Glyph, Parsed, Rect},
    storage::library::LIMIT,
};
use std::{
    ffi::{c_char, c_void},
    io::Read,
};
type H = *mut c_void;
pub fn helper() -> bool {
    extract().is_some()
}
fn extract() -> Option<()> {
    let mut bytes = vec![];
    std::io::stdin()
        .take((LIMIT + 1) as u64)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() > LIMIT {
        return None;
    }
    let path = std::env::current_exe()
        .ok()?
        .parent()?
        .join("resources/pdfium.dll");
    // All function pointers and document memory remain alive until this dedicated helper exits.
    unsafe {
        let dll = libloading::Library::new(path).ok()?;
        macro_rules! sym {
            ($name:literal,$ty:ty) => {
                dll.get::<$ty>(concat!($name, "\0").as_bytes()).ok()?
            };
        }
        let init = sym!("FPDF_InitLibrary", unsafe extern "system" fn());
        let open = sym!(
            "FPDF_LoadMemDocument64",
            unsafe extern "system" fn(*const c_void, usize, *const c_char) -> H
        );
        let pages = sym!("FPDF_GetPageCount", unsafe extern "system" fn(H) -> i32);
        let page = sym!("FPDF_LoadPage", unsafe extern "system" fn(H, i32) -> H);
        let text = sym!("FPDFText_LoadPage", unsafe extern "system" fn(H) -> H);
        let count = sym!("FPDFText_CountChars", unsafe extern "system" fn(H) -> i32);
        let ch = sym!(
            "FPDFText_GetUnicode",
            unsafe extern "system" fn(H, i32) -> u32
        );
        let bounds = sym!(
            "FPDFText_GetCharBox",
            unsafe extern "system" fn(H, i32, *mut f64, *mut f64, *mut f64, *mut f64) -> i32
        );
        let origin = sym!(
            "FPDFText_GetCharOrigin",
            unsafe extern "system" fn(H, i32, *mut f64, *mut f64) -> i32
        );
        let device = sym!(
            "FPDF_PageToDevice",
            unsafe extern "system" fn(
                H,
                i32,
                i32,
                i32,
                i32,
                i32,
                f64,
                f64,
                *mut i32,
                *mut i32,
            ) -> i32
        );
        let close_text = sym!("FPDFText_ClosePage", unsafe extern "system" fn(H));
        let count_objects = sym!("FPDFPage_CountObjects", unsafe extern "system" fn(H) -> i32);
        let object_at = sym!("FPDFPage_GetObject", unsafe extern "system" fn(H, i32) -> H);
        let object_type = sym!("FPDFPageObj_GetType", unsafe extern "system" fn(H) -> i32);
        let object_bounds = sym!(
            "FPDFPageObj_GetBounds",
            unsafe extern "system" fn(H, *mut f32, *mut f32, *mut f32, *mut f32) -> i32
        );
        let page_width = sym!("FPDF_GetPageWidthF", unsafe extern "system" fn(H) -> f32);
        let page_height = sym!("FPDF_GetPageHeightF", unsafe extern "system" fn(H) -> f32);
        let close_page = sym!("FPDF_ClosePage", unsafe extern "system" fn(H));
        init();
        let doc = open(bytes.as_ptr().cast(), bytes.len(), std::ptr::null());
        if doc.is_null() {
            return None;
        }
        let total = pages(doc);
        if !(1..=6000).contains(&total) {
            return None;
        }
        let mut ir = Parsed {
            pages: total as u32,
            blocks: vec![],
        };
        let mut length = 0usize;
        for i in 0..total {
            let p = page(doc, i);
            if p.is_null() {
                continue;
            }
            let t = text(p);
            if !t.is_null() {
                let n = count(t);
                if !(0..=100000).contains(&n) {
                    return None;
                }
                length += n as usize;
                if length > 1800000 {
                    return None;
                }
                let mut glyphs = Vec::new();
                for j in 0..n {
                    let Some(c) = char::from_u32(ch(t, j)) else {
                        continue;
                    };
                    let (mut l, mut r, mut b, mut top) = (0., 0., 0., 0.);
                    if c.is_whitespace() {
                        glyphs.push(Glyph {
                            ch: c,
                            baseline: 0.,
                            offset: j as u32,
                            rect: Rect {
                                x: 0.,
                                y: 0.,
                                w: 0.,
                                h: 0.,
                            },
                        });
                        continue;
                    }
                    if bounds(t, j, &mut l, &mut r, &mut b, &mut top) == 0 {
                        continue;
                    }
                    let (mut x1, mut y1, mut x2, mut y2) = (0, 0, 0, 0);
                    if device(p, 0, 0, 100000, 100000, 0, l, b, &mut x1, &mut y1) == 0
                        || device(p, 0, 0, 100000, 100000, 0, r, top, &mut x2, &mut y2) == 0
                    {
                        continue;
                    }
                    let x = x1.min(x2).clamp(0, 100000);
                    let y = y1.min(y2).clamp(0, 100000);
                    let (mut ox, mut oy) = (0., 0.);
                    let (mut bx, mut by) = (0, y1.max(y2));
                    if origin(t, j, &mut ox, &mut oy) != 0 {
                        device(p, 0, 0, 100000, 100000, 0, ox, oy, &mut bx, &mut by);
                    }
                    glyphs.push(Glyph {
                        ch: c,
                        baseline: by as f32 / 100000.,
                        offset: j as u32,
                        rect: Rect {
                            x: x as f32 / 100000.,
                            y: y as f32 / 100000.,
                            w: (x1.max(x2).clamp(0, 100000) - x) as f32 / 100000.,
                            h: (y1.max(y2).clamp(0, 100000) - y) as f32 / 100000.,
                        },
                    });
                }
                let table_rows =
                    cloudea_reader::parser::references::TableRows::from_glyphs(&glyphs);
                let mut blocks = layout(i as u32, glyphs);
                if blocks
                    .iter()
                    .any(|b| cloudea_reader::parser::references::caption(&b.text).is_some())
                {
                    let mut images = Vec::new();
                    let mut graphics = Vec::new();
                    let mut rules = Vec::new();
                    for j in 0..count_objects(p).min(10000) {
                        let object = object_at(p, j);
                        if object.is_null() {
                            continue;
                        }
                        let kind = object_type(object);
                        if !matches!(kind, 2..=5) {
                            continue;
                        }
                        let (mut l, mut b, mut r, mut top) = (0., 0., 0., 0.);
                        if object_bounds(object, &mut l, &mut b, &mut r, &mut top) == 0 {
                            continue;
                        }
                        let (mut x1, mut y1, mut x2, mut y2) = (0, 0, 0, 0);
                        if device(
                            p,
                            0,
                            0,
                            100000,
                            100000,
                            0,
                            l.into(),
                            b.into(),
                            &mut x1,
                            &mut y1,
                        ) == 0
                            || device(
                                p,
                                0,
                                0,
                                100000,
                                100000,
                                0,
                                r.into(),
                                top.into(),
                                &mut x2,
                                &mut y2,
                            ) == 0
                        {
                            continue;
                        }
                        let rect = Rect {
                            x: x1.min(x2) as f32 / 100000.,
                            y: y1.min(y2) as f32 / 100000.,
                            w: x1.abs_diff(x2).max(1) as f32 / 100000.,
                            h: y1.abs_diff(y2).max(1) as f32 / 100000.,
                        };
                        if !rect.valid() {
                            continue;
                        }
                        if kind == 3 {
                            images.push(rect);
                        } else {
                            graphics.push(rect);
                            if kind == 2 && rect.w > 0.12 && rect.h < 0.003 {
                                rules.push(rect);
                            }
                        }
                    }
                    cloudea_reader::parser::references::attach_regions(
                        &mut blocks,
                        &images,
                        &rules,
                        &graphics,
                        &table_rows,
                    );
                }
                if n < 160 && !blocks.is_empty() {
                    // A scan may contain a small searchable footer or watermark.
                    let area = page_width(p) * page_height(p);
                    let objects = count_objects(p);
                    let image_dominates = area > 0.
                        && (0..objects.min(10000)).any(|j| {
                            let object = object_at(p, j);
                            let (mut l, mut b, mut r, mut top) = (0., 0., 0., 0.);
                            !object.is_null()
                                && object_type(object) == 3
                                && object_bounds(object, &mut l, &mut b, &mut r, &mut top) != 0
                                && (r - l) * (top - b) > area * 0.5
                        });
                    if image_dominates {
                        for block in &mut blocks {
                            block.confidence = 0.35;
                        }
                    }
                }
                ir.blocks.extend(blocks);
                close_text(t);
            }
            close_page(p);
        }
        ir.remove_running_heads();
        serde_json::to_writer(std::io::stdout(), &ir).ok()
    }
}
