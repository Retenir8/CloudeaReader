use cloudea_reader::{
    parser::Rect,
    storage::{annotations::ExportMark, library::LIMIT},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    ffi::{c_char, c_ulong, c_void},
    io::{Read, Write},
    path::Path,
};
type Handle = *mut c_void;
pub const MAX_OUTPUT: usize = LIMIT + 32 * 1024 * 1024;
pub const MAX_PLAN: usize = 8 * 1024 * 1024;

#[derive(Serialize, Deserialize)]
pub struct Request {
    pub write: bool,
    pub marks: Vec<ExportMark>,
}

#[derive(Serialize, Deserialize)]
pub struct Info {
    pub pages: u32,
    pub signed: bool,
    pub restricted: bool,
    pub written: usize,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct BoxPdf {
    left: f32,
    top: f32,
    right: f32,
    bottom: f32,
}

impl BoxPdf {
    fn valid(&self) -> bool {
        [self.left, self.top, self.right, self.bottom]
            .iter()
            .all(|x| x.is_finite())
            && self.left < self.right
            && self.bottom < self.top
    }
    fn union(self, other: Self) -> Self {
        Self {
            left: self.left.min(other.left),
            top: self.top.max(other.top),
            right: self.right.max(other.right),
            bottom: self.bottom.min(other.bottom),
        }
    }
    fn map(&self, rect: Rect) -> Self {
        let w = self.right - self.left;
        let h = self.top - self.bottom;
        Self {
            left: self.left + rect.x * w,
            top: self.top - rect.y * h,
            right: self.left + (rect.x + rect.w) * w,
            bottom: self.top - (rect.y + rect.h) * h,
        }
    }
    fn intersects_line(self, other: Self) -> bool {
        let height = (self.top - self.bottom).min(other.top - other.bottom);
        let overlap = self.top.min(other.top) - self.bottom.max(other.bottom);
        let gap = other.left.max(self.left) - self.right.min(other.right);
        overlap >= height * 0.52 && gap < height * 0.65
    }
}

#[repr(C)]
struct Quad {
    x1: f32,
    y1: f32,
    x2: f32,
    y2: f32,
    x3: f32,
    y3: f32,
    x4: f32,
    y4: f32,
}
impl From<BoxPdf> for Quad {
    fn from(r: BoxPdf) -> Self {
        Self {
            x1: r.left,
            y1: r.top,
            x2: r.right,
            y2: r.top,
            x3: r.left,
            y3: r.bottom,
            x4: r.right,
            y4: r.bottom,
        }
    }
}

#[repr(C)]
struct WriteInterface {
    version: i32,
    write: unsafe extern "C" fn(*mut WriteInterface, *const c_void, c_ulong) -> i32,
}
#[repr(C)]
struct MemoryWriter {
    interface: WriteInterface,
    bytes: Vec<u8>,
}

unsafe extern "C" fn write_block(
    target: *mut WriteInterface,
    data: *const c_void,
    length: c_ulong,
) -> i32 {
    // PDFium passes the same interface pointer until SaveAsCopy returns.
    let writer = unsafe { &mut *target.cast::<MemoryWriter>() };
    let length = length as usize;
    if length == 0 {
        return 1;
    }
    if data.is_null()
        || writer.bytes.len().saturating_add(length) > MAX_OUTPUT
        || writer.bytes.try_reserve(length).is_err()
    {
        return 0;
    }
    writer
        .bytes
        .extend_from_slice(unsafe { std::slice::from_raw_parts(data.cast::<u8>(), length) });
    1
}

macro_rules! bindings {
    ($($field:ident = $symbol:literal : $signature:ty),* $(,)?) => {
        struct Api { $($field: $signature),* }
        impl Api {
            unsafe fn load(lib: &libloading::Library) -> Option<Self> {
                Some(Self { $($field: *unsafe { lib.get::<$signature>(concat!($symbol, "\0").as_bytes()).ok()? }),* })
            }
        }
    };
}

bindings! {
    init="FPDF_InitLibrary":unsafe extern "system" fn(),
    destroy="FPDF_DestroyLibrary":unsafe extern "system" fn(),
    open="FPDF_LoadMemDocument64":unsafe extern "system" fn(*const c_void,usize,*const c_char)->Handle,
    close="FPDF_CloseDocument":unsafe extern "system" fn(Handle),
    last_error="FPDF_GetLastError":unsafe extern "system" fn()->c_ulong,
    page_count="FPDF_GetPageCount":unsafe extern "system" fn(Handle)->i32,
    security="FPDF_GetSecurityHandlerRevision":unsafe extern "system" fn(Handle)->i32,
    signatures="FPDF_GetSignatureCount":unsafe extern "system" fn(Handle)->i32,
    page="FPDF_LoadPage":unsafe extern "system" fn(Handle,i32)->Handle,
    close_page="FPDF_ClosePage":unsafe extern "system" fn(Handle),
    crop="FPDF_GetPageBoundingBox":unsafe extern "system" fn(Handle,*mut BoxPdf)->i32,
    rotation="FPDFPage_GetRotation":unsafe extern "system" fn(Handle)->i32,
    count_annotations="FPDFPage_GetAnnotCount":unsafe extern "system" fn(Handle)->i32,
    create="FPDFPage_CreateAnnot":unsafe extern "system" fn(Handle,i32)->Handle,
    close_annotation="FPDFPage_CloseAnnot":unsafe extern "system" fn(Handle),
    box_annotation="FPDFAnnot_SetRect":unsafe extern "system" fn(Handle,*const BoxPdf)->i32,
    append_quad="FPDFAnnot_AppendAttachmentPoints":unsafe extern "system" fn(Handle,*const Quad)->i32,
    color="FPDFAnnot_SetColor":unsafe extern "system" fn(Handle,i32,u32,u32,u32,u32)->i32,
    flags="FPDFAnnot_SetFlags":unsafe extern "system" fn(Handle,i32)->i32,
    text="FPDFAnnot_SetStringValue":unsafe extern "system" fn(Handle,*const c_char,*const u16)->i32,
    text_page="FPDFText_LoadPage":unsafe extern "system" fn(Handle)->Handle,
    close_text="FPDFText_ClosePage":unsafe extern "system" fn(Handle),
    text_count="FPDFText_CountChars":unsafe extern "system" fn(Handle)->i32,
    glyph="FPDFText_GetCharBox":unsafe extern "system" fn(Handle,i32,*mut f64,*mut f64,*mut f64,*mut f64)->i32,
    save="FPDF_SaveAsCopy":unsafe extern "system" fn(Handle,*mut WriteInterface,c_ulong)->i32,
}

impl Api {
    unsafe fn exact_boxes(
        &self,
        page: Handle,
        crop: BoxPdf,
        mark: &ExportMark,
    ) -> Option<Vec<BoxPdf>> {
        let mut rects: Vec<_> = mark.rects.iter().copied().map(|r| crop.map(r)).collect();
        if !mark.ocr_rects.is_empty() {
            let rotation = unsafe { (self.rotation)(page) };
            if !(0..=3).contains(&rotation) {
                return None;
            }
            rects.extend(
                mark.ocr_rects
                    .iter()
                    .copied()
                    .map(|rect| crop.map(crate::ocr::original_rect(rect, rotation as u16 * 90))),
            );
        }
        if mark.glyphs.is_empty() {
            return Some(rects);
        }
        unsafe {
            let text = (self.text_page)(page);
            if text.is_null() {
                return None;
            }
            let count = (self.text_count)(text);
            let attempt = || -> Option<Vec<BoxPdf>> {
                let mut lines: Vec<BoxPdf> = Vec::new();
                for &index in &mark.glyphs {
                    let index = i32::try_from(index).ok()?;
                    if index >= count {
                        return None;
                    }
                    let (mut left, mut right, mut bottom, mut top) = (0., 0., 0., 0.);
                    if (self.glyph)(text, index, &mut left, &mut right, &mut bottom, &mut top) == 0
                    {
                        continue;
                    }
                    let bounds = BoxPdf {
                        left: (left as f32).max(crop.left),
                        right: (right as f32).min(crop.right),
                        top: (top as f32).min(crop.top),
                        bottom: (bottom as f32).max(crop.bottom),
                    };
                    if !bounds.valid() {
                        continue;
                    }
                    if let Some(last) = lines.last_mut().filter(|last| last.intersects_line(bounds))
                    {
                        *last = last.union(bounds);
                    } else {
                        lines.push(bounds);
                    }
                }
                (!lines.is_empty()).then_some(lines)
            };
            let result = attempt();
            (self.close_text)(text);
            rects.extend(result?);
        }
        Some(rects)
    }

    unsafe fn append(
        &self,
        page: Handle,
        crop: BoxPdf,
        mark: &ExportMark,
        token: &str,
    ) -> Option<()> {
        unsafe {
            let boxes = self.exact_boxes(page, crop, mark)?;
            let rect = if mark.highlight {
                boxes.iter().copied().reduce(BoxPdf::union)?
            } else {
                let anchor = boxes.first()?;
                let left = anchor.left.min((crop.right - 16.).max(crop.left));
                let top = anchor.top.max((crop.bottom + 16.).min(crop.top));
                BoxPdf {
                    left,
                    top,
                    right: (left + 16.).min(crop.right),
                    bottom: (top - 16.).max(crop.bottom),
                }
            };
            let annot = (self.create)(page, if mark.highlight { 9 } else { 1 });
            if annot.is_null() {
                return None;
            }
            let rgb = mark.color;
            let write_string = |key: &std::ffi::CStr, value: &str| {
                let text: Vec<_> = value.encode_utf16().chain([0]).collect();
                (self.text)(annot, key.as_ptr(), text.as_ptr()) != 0
            };
            let name = format!("{token}-{}-{}", mark.group, mark.page);
            let good = rect.valid()
                && (self.box_annotation)(annot, &rect) != 0
                && (self.color)(
                    annot,
                    0,
                    rgb[0],
                    rgb[1],
                    rgb[2],
                    if mark.highlight { 90 } else { 255 },
                ) != 0
                && (self.flags)(annot, 4) != 0
                && write_string(c"NM", &name)
                && write_string(c"T", "CloudeaReader")
                && (mark.note.is_empty() || write_string(c"Contents", &mark.note))
                && (!mark.highlight
                    || boxes
                        .into_iter()
                        .all(|r| (self.append_quad)(annot, &r.into()) != 0));
            (self.close_annotation)(annot);
            good.then_some(())
        }
    }

    unsafe fn edit_pages(
        &self,
        doc: Handle,
        pages: u32,
        marks: &[ExportMark],
    ) -> Option<BTreeMap<u32, i32>> {
        let mut grouped = BTreeMap::<u32, Vec<&ExportMark>>::new();
        for mark in marks {
            if mark.page >= pages
                || mark.rects.len() + mark.ocr_rects.len() > 512
                || mark.glyphs.len() > 4000
                || mark.note.chars().count() > 6000
                || mark.note.contains('\0')
                || mark.color.iter().any(|c| *c > 255)
                || !mark.rects.iter().chain(&mark.ocr_rects).all(|r| r.valid())
            {
                return None;
            }
            grouped.entry(mark.page).or_default().push(mark);
        }
        let token = uuid::Uuid::new_v4().to_string();
        let mut expected = BTreeMap::new();
        unsafe {
            for (index, entries) in grouped {
                let page = (self.page)(doc, index as i32);
                if page.is_null() {
                    return None;
                }
                let mut crop = BoxPdf::default();
                let before = (self.count_annotations)(page);
                let good = (self.crop)(page, &mut crop) != 0
                    && crop.valid()
                    && before >= 0
                    && entries
                        .iter()
                        .all(|mark| self.append(page, crop, mark, &token).is_some());
                let after = (self.count_annotations)(page);
                (self.close_page)(page);
                if !good || after != before + entries.len() as i32 {
                    return None;
                }
                expected.insert(index, after);
            }
        }
        Some(expected)
    }
}

fn run(path: &Path, bytes: &[u8], plan: Request) -> Option<(Info, Vec<u8>)> {
    // All native handles, callbacks and backing buffers are confined to the isolated child.
    unsafe {
        let dll = libloading::Library::new(path).ok()?;
        let api = Api::load(&dll)?;
        (api.init)();
        let doc = (api.open)(bytes.as_ptr().cast(), bytes.len(), std::ptr::null());
        if doc.is_null() {
            let restricted = matches!((api.last_error)(), 4 | 5);
            (api.destroy)();
            return restricted.then_some((
                Info {
                    pages: 0,
                    signed: false,
                    restricted,
                    written: 0,
                },
                Vec::new(),
            ));
        }
        let result = (|| {
            let total = (api.page_count)(doc);
            if !(1..=6000).contains(&total) {
                return None;
            }
            let mut info = Info {
                pages: total as u32,
                signed: (api.signatures)(doc) > 0,
                restricted: (api.security)(doc) >= 0,
                written: 0,
            };
            if !plan.write || info.restricted {
                return Some((info, Vec::new()));
            }
            if plan.marks.is_empty() || plan.marks.len() > 2000 {
                return None;
            }
            let expected = api.edit_pages(doc, info.pages, &plan.marks)?;
            let mut writer = MemoryWriter {
                interface: WriteInterface {
                    version: 1,
                    write: write_block,
                },
                bytes: Vec::new(),
            };
            if (api.save)(doc, &mut writer.interface, 2) == 0 || writer.bytes.is_empty() {
                return None;
            }
            let copy = (api.open)(
                writer.bytes.as_ptr().cast(),
                writer.bytes.len(),
                std::ptr::null(),
            );
            if copy.is_null() {
                return None;
            }
            let valid = (api.page_count)(copy) == total
                && expected.into_iter().all(|(index, want)| {
                    let page = (api.page)(copy, index as i32);
                    if page.is_null() {
                        return false;
                    }
                    let count = (api.count_annotations)(page);
                    (api.close_page)(page);
                    count == want
                });
            (api.close)(copy);
            if !valid {
                return None;
            }
            info.written = plan.marks.len();
            Some((info, writer.bytes))
        })();
        (api.close)(doc);
        (api.destroy)();
        result
    }
}

pub fn helper() -> bool {
    (|| -> Option<()> {
        let mut pipe = std::io::stdin().lock();
        let mut prefix = [0; 4];
        pipe.read_exact(&mut prefix).ok()?;
        let size = u32::from_le_bytes(prefix) as usize;
        if size > MAX_PLAN {
            return None;
        }
        let mut header = vec![0; size];
        pipe.read_exact(&mut header).ok()?;
        let request = serde_json::from_slice(&header).ok()?;
        let mut pdf = Vec::new();
        pipe.take((LIMIT + 1) as u64).read_to_end(&mut pdf).ok()?;
        if pdf.len() > LIMIT {
            return None;
        }
        let path = std::env::current_exe().ok()?;
        let (info, copy) = run(&path.parent()?.join("resources/pdfium.dll"), &pdf, request)?;
        let header = serde_json::to_vec(&info).ok()?;
        let mut out = std::io::stdout().lock();
        out.write_all(&(header.len() as u32).to_le_bytes()).ok()?;
        out.write_all(&header).ok()?;
        out.write_all(&copy).ok()?;
        Some(())
    })()
    .is_some()
}
