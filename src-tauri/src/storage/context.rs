use super::{ir::Anchor, library::INVALID, Result, Store, DATABASE};
use crate::parser::{Block, Rect};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageRegion {
    pub page_index: u32,
    pub rect: Rect,
}
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ReaderMode {
    Pdf,
    Reflow,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Viewport {
    pub mode: ReaderMode,
    pub visible_regions: Vec<PageRegion>,
    pub visible_block_ids: Vec<String>,
    pub selected_anchor: Option<Anchor>,
}
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ReadingContext {
    pub source_revision: Option<String>,
    pub mode: &'static str,
    pub visible_regions: Vec<PageRegion>,
    pub visible_block_ids: Vec<String>,
    pub current_section_id: Option<String>,
    pub current_section: Option<String>,
    pub selected_anchor: Option<Anchor>,
    pub focused_anchor: Option<Anchor>,
    pub page_index: Option<u32>,
}
impl Store {
    pub fn reader_context(&self, id: &str, viewport: Viewport) -> Result<ReadingContext> {
        if viewport.visible_regions.len() > 12
            || viewport.visible_block_ids.len() > 48
            || viewport.visible_regions.iter().any(|r| !r.rect.valid())
        {
            return Err(INVALID);
        }
        let db = &self.repository.0;
        let pages = db
            .query_row("SELECT pages FROM documents WHERE id=?1", [id], |r| {
                r.get::<_, Option<u32>>(0)
            })
            .optional()?
            .flatten()
            .ok_or(INVALID)?;
        if viewport
            .visible_regions
            .iter()
            .any(|r| r.page_index >= pages)
        {
            return Err(INVALID);
        }
        let revision = db
            .query_row(
                "SELECT revision FROM parsed_documents WHERE document_id=?1",
                [id],
                |r| r.get(0),
            )
            .optional()?;
        let page_ids: BTreeSet<_> = viewport
            .visible_regions
            .iter()
            .map(|region| region.page_index)
            .collect();
        let mut blocks = Vec::new();
        for page in &page_ids {
            blocks.extend(
                self.blocks(id, *page)?
                    .into_iter()
                    .filter(|block| {
                        block.confidence >= 0.55
                            && match viewport.mode {
                                ReaderMode::Pdf => viewport.visible_regions.iter().any(|r| {
                                    r.page_index == *page
                                        && block
                                            .lines
                                            .iter()
                                            .any(|(_, line)| line.intersects(r.rect))
                                }),
                                ReaderMode::Reflow => {
                                    viewport.visible_block_ids.contains(&block.id)
                                }
                            }
                    })
                    .take(48 - blocks.len()),
            );
        }
        let selected_anchor = match viewport.selected_anchor {
            Some(anchor) if anchor.document_id == id => Some(self.resolve(&anchor)?),
            Some(_) => return Err(INVALID),
            None => None,
        };
        let first = blocks.first();
        let focused_anchor = first
            .map(|b| {
                let (start, end) = b
                    .sentences
                    .first()
                    .copied()
                    .unwrap_or((0, b.offsets.len() as u32));
                self.anchor(id, &b.id, start, end.min(start + 1200))
            })
            .transpose()?;
        let section = if let Some(b) = first {
            let payload: Option<String> = db
                .query_row(
                    "SELECT payload FROM document_blocks WHERE document_id=?1
                 AND ordinal <= (SELECT ordinal FROM document_blocks WHERE document_id=?1 AND id=?2)
                 AND json_extract(payload,'$.kind')='heading' ORDER BY ordinal DESC LIMIT 1",
                    params![id, b.id],
                    |r| r.get(0),
                )
                .optional()?;
            payload
                .map(|p| serde_json::from_str::<Block>(&p))
                .transpose()
                .map_err(|_| DATABASE)?
        } else {
            None
        };
        Ok(ReadingContext {
            source_revision: revision,
            mode: match viewport.mode {
                ReaderMode::Pdf => "pdf",
                ReaderMode::Reflow => "reflow",
            },
            visible_regions: viewport.visible_regions,
            visible_block_ids: blocks.into_iter().map(|b| b.id).collect(),
            current_section_id: section.as_ref().map(|s| s.id.clone()),
            current_section: section.map(|s| s.text.chars().take(160).collect()),
            selected_anchor,
            focused_anchor,
            page_index: page_ids.first().copied(),
        })
    }
}
