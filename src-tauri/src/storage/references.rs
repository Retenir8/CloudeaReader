use super::{ir::Anchor, library::INVALID, Result, Store, DATABASE};
use crate::parser::{references, Block, Rect};
use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReferenceMention {
    block_id: String,
    start: usize,
    end: usize,
    key: String,
    label: String,
}
#[derive(Serialize)]
pub struct ReferenceTarget {
    pub(crate) anchor: Anchor,
    region: Option<Rect>,
    caption: String,
}
impl Store {
    pub fn reference_mentions(&self, document: &str, page: u32) -> Result<Vec<ReferenceMention>> {
        let mut mentions = Vec::new();
        for block in self.blocks(document, page)? {
            if block.confidence < 0.55
                || references::caption(&block.text).is_some()
                || block.kind == "reference"
            {
                continue;
            }
            for (start, end, key) in references::mentions(&block.text) {
                mentions.push(ReferenceMention {
                    block_id: block.id.clone(),
                    start: block.text[..start].encode_utf16().count(),
                    end: block.text[..end].encode_utf16().count(),
                    key,
                    label: block.text[start..end].to_string(),
                });
            }
        }
        Ok(mentions)
    }

    pub fn reference_target(&self, document: &str, key: &str) -> Result<Option<ReferenceTarget>> {
        if key.len() > 160 {
            return Err(INVALID);
        }
        let mut statement = self
            .repository
            .0
            .prepare("SELECT payload FROM document_blocks WHERE document_id=?1 ORDER BY ordinal")?;
        let blocks = statement
            .query_map([document], |r| r.get::<_, String>(0))?
            .map(|row| serde_json::from_str::<Block>(&row?).map_err(|_| DATABASE))
            .collect::<Result<Vec<_>>>()?;
        let targets = references::targets(&blocks);
        let Some(Some(block)) = targets.get(key) else {
            return Ok(None);
        };
        let anchor = self.anchor(
            document,
            &block.id,
            0,
            block.text.chars().take(4000).count() as u32,
        )?;
        let region = if key.starts_with("figure:") || key.starts_with("table:") {
            block.visual_region.filter(|r| r.valid())
        } else if key.starts_with("equation:") {
            Some(block.rect).filter(|r| r.valid())
        } else {
            None
        };
        Ok(Some(ReferenceTarget {
            anchor,
            region,
            caption: block.text.chars().take(480).collect(),
        }))
    }
}
