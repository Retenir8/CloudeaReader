use crate::{
    parser::Rect,
    storage::{fault, ir::Anchor, Result, Store},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const MAX_JPEG: usize = 384_000;
const MAX_DIMENSION: usize = 1200;
const PREFIX: &str = "data:image/jpeg;base64,";
const IMAGE: crate::storage::Fault = fault("AI_IMAGE", "请重新选择范围有效的文献图像");

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageInput {
    pub data_url: String,
    pub page_index: u32,
    pub region: Rect,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Picture {
    pub page_index: u32,
    pub region: Rect,
}

pub fn matching_caption(store: &Store, document: &str, picture: Picture) -> Result<Option<Anchor>> {
    store.pdf_source(document, picture.page_index)?;
    if !picture.region.valid() {
        return Err(IMAGE);
    }
    let blocks = store.blocks(document, picture.page_index)?;
    let mut captions = blocks.iter().filter(|block| {
        block.confidence >= 0.55
            && crate::parser::references::caption(&block.text).is_some()
            && block
                .visual_region
                .is_some_and(|region| region.intersects(picture.region))
    });
    let Some(caption) = captions.next() else {
        return Ok(None);
    };
    if captions.next().is_some() {
        return Ok(None);
    }
    store
        .anchor(
            document,
            &caption.id,
            0,
            caption.text.chars().take(4000).count() as u32,
        )
        .map(Some)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Image {
    pub data_url: String,
    pub page_index: u32,
    pub region: Rect,
    pub width: usize,
    pub height: usize,
    pub sha256: String,
}

impl Image {
    pub fn base64(&self) -> &str {
        self.data_url.strip_prefix(PREFIX).unwrap_or_default()
    }
}

fn dimensions(data: &[u8]) -> Option<(usize, usize)> {
    if !data.starts_with(&[0xff, 0xd8]) || !data.ends_with(&[0xff, 0xd9]) {
        return None;
    }
    let mut index = 2;
    while let Some(segment) = data.get(index..index + 4) {
        if segment[0] != 0xff || matches!(segment[1], 0xda | 0xd9) {
            return None;
        }
        let size = usize::from(u16::from_be_bytes([segment[2], segment[3]]));
        if size < 2 || index + size + 2 > data.len() {
            return None;
        }
        if matches!(segment[1], 0xc0..=0xc2) {
            let dims = data.get(index + 5..index + 9)?;
            let height = usize::from(u16::from_be_bytes([dims[0], dims[1]]));
            let width = usize::from(u16::from_be_bytes([dims[2], dims[3]]));
            return ((16..=MAX_DIMENSION).contains(&width)
                && (16..=MAX_DIMENSION).contains(&height))
            .then_some((width, height));
        }
        index += size + 2;
    }
    None
}

pub fn approve(store: &Store, document: &str, input: ImageInput) -> Result<Image> {
    store.pdf_source(document, input.page_index)?;
    if !input.region.valid() {
        return Err(IMAGE);
    }
    let encoded = input.data_url.strip_prefix(PREFIX).ok_or(IMAGE)?;
    if encoded.len() > MAX_JPEG.div_ceil(3) * 4 {
        return Err(IMAGE);
    }
    let image = STANDARD.decode(encoded).map_err(|_| IMAGE)?;
    if image.len() > MAX_JPEG {
        return Err(IMAGE);
    }
    let (width, height) = dimensions(&image).ok_or(IMAGE)?;
    Ok(Image {
        data_url: input.data_url,
        page_index: input.page_index,
        region: input.region,
        width,
        height,
        sha256: hex::encode(Sha256::digest(&image)),
    })
}
