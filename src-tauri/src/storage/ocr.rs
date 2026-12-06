use super::{fault, library::INVALID, search, Result, Store, DATABASE};
use crate::parser::{Block, Rect};
use rusqlite::{params, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

pub const REVISION: &str = "ocr-1";
pub const NEED_INDEX: super::Fault = fault("OCR_INDEX_REQUIRED", "请等待原文索引完成");

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Word {
    pub text: String,
    pub rect: Rect,
    pub confidence: f32,
    pub space_before: bool,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Line {
    pub rect: Rect,
    pub words: Vec<Word>,
    #[serde(default)]
    pub paragraph: [u32; 2],
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Layer {
    pub page_index: u32,
    pub source_id: String,
    pub engine_version: String,
    pub language: String,
    pub rotation: u16,
    pub confidence: f32,
    pub lines: Vec<Line>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageStatus {
    pub page_index: u32,
    pub state: &'static str,
    pub confidence: Option<f32>,
}

impl Layer {
    fn blocks(&self) -> Vec<Block> {
        self.lines
            .chunk_by(|first, next| first.paragraph == next.paragraph)
            .enumerate()
            .map(|(index, lines)| {
                let mut text = String::new();
                let mut positions = Vec::new();
                let mut offset = 0;
                let mut confidence = 0.0;
                let mut rect = lines[0].rect;
                for (line_index, line) in lines.iter().enumerate() {
                    if line_index > 0 {
                        text.push('\n');
                        offset += 1;
                    }
                    rect = bounds(rect, line.rect);
                    for word in &line.words {
                        if word.space_before {
                            text.push(' ');
                            offset += 1;
                        }
                        positions.push((offset, word.rect));
                        confidence += word.confidence;
                        text.push_str(&word.text);
                        offset += word.text.chars().count() as u32;
                    }
                }
                Block {
                    id: format!("ocr-{}-{index}", self.page_index),
                    page_index: self.page_index,
                    text,
                    rect,
                    kind: "paragraph".into(),
                    level: 0,
                    confidence: confidence / positions.len() as f32,
                    html_paragraph: None,
                    visual_region: None,
                    offsets: (0..offset).collect(),
                    lines: positions,
                    sentences: vec![(0, offset)],
                }
            })
            .collect()
    }
}

pub fn bounds(first: Rect, second: Rect) -> Rect {
    let x = first.x.min(second.x);
    let y = first.y.min(second.y);
    Rect {
        x,
        y,
        w: (first.x + first.w).max(second.x + second.w) - x,
        h: (first.y + first.h).max(second.y + second.h) - y,
    }
}

fn usable_native(text: &str, confidence: f32) -> bool {
    let length = text.chars().filter(|c| !c.is_whitespace()).count();
    let garbage = text
        .chars()
        .filter(|c| matches!(c, '\u{fffd}' | '\u{e000}'..='\u{f8ff}') || c.is_control())
        .count();
    let characters = text.chars().filter(|c| c.is_alphanumeric()).count();
    confidence >= 0.55 && (characters >= 3 || text.chars().any(is_cjk)) && garbage * 5 <= length
}

pub fn is_cjk(c: char) -> bool {
    matches!(c, '\u{3400}'..='\u{9fff}' | '\u{f900}'..='\u{faff}' | '\u{20000}'..='\u{3134f}')
}

impl Store {
    pub fn ocr_pages(&self, id: &str) -> Result<Vec<PageStatus>> {
        let database = &self.repository.0;
        let page_count = database
            .query_row(
                "SELECT page_count FROM parsed_documents WHERE document_id=?1 AND revision=?2",
                params![id, super::ir::REVISION],
                |r| r.get::<_, u32>(0),
            )
            .optional()?
            .ok_or(NEED_INDEX)?;
        let mut reliable = HashSet::new();
        let mut uncertain = HashSet::new();
        let mut native = database.prepare(
            "SELECT page_index, json_extract(payload,'$.text'), json_extract(payload,'$.confidence')
             FROM document_blocks WHERE document_id=?1 AND id NOT GLOB 'ocr-*'",
        )?;
        for row in native.query_map([id], |r| {
            Ok((
                r.get::<_, u32>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, f32>(2)?,
            ))
        })? {
            let (page, text, confidence) = row?;
            if usable_native(&text, confidence) {
                reliable.insert(page);
            } else {
                uncertain.insert(page);
            }
        }
        let mut recognized = std::collections::HashMap::new();
        let mut query = database.prepare(
            "SELECT p.page_index,json_extract(p.payload,'$.confidence')
             FROM ocr_pages p JOIN parsed_documents d USING(document_id,source_id)
             WHERE p.document_id=?1",
        )?;
        for result in query.query_map([id], |r| Ok((r.get::<_, u32>(0)?, r.get::<_, f32>(1)?)))? {
            let (page, confidence) = result?;
            recognized.insert(page, confidence);
        }
        Ok((0..page_count)
            .map(|page_index| {
                let confidence = recognized.get(&page_index).copied();
                let state = if reliable.contains(&page_index) {
                    "native"
                } else if confidence.is_some() {
                    "recognized"
                } else if uncertain.contains(&page_index) {
                    "uncertain"
                } else {
                    "missing"
                };
                PageStatus {
                    page_index,
                    state,
                    confidence,
                }
            })
            .collect())
    }

    pub fn ocr_source(&self, id: &str, page: u32) -> Result<String> {
        self.pdf_source(id, page)
    }

    pub fn ocr_layer(&self, id: &str, page: u32) -> Result<Option<Layer>> {
        let payload: Option<String> = self.repository.0.query_row(
            "SELECT o.payload FROM ocr_pages o JOIN parsed_documents p USING(document_id,source_id)
             WHERE o.document_id=?1 AND o.page_index=?2",
            params![id, page],
            |r| r.get(0),
        ).optional()?;
        payload
            .map(|json| serde_json::from_str(&json).map_err(|_| DATABASE))
            .transpose()
    }

    pub fn save_ocr_layer(&mut self, id: &str, layer: Layer) -> Result<()> {
        let page = layer.page_index;
        if self.pdf_source(id, page)? != layer.source_id || !self.indexed(id)? {
            return Err(INVALID);
        }
        let blocks = self.blocks(id, page)?;
        if blocks.iter().any(|block| {
            !block.id.starts_with("ocr-") && usable_native(&block.text, block.confidence)
        }) {
            return Err(fault("OCR_NATIVE_TEXT", "本页已有可靠文字，已跳过识别"));
        }
        let blocks = blocks
            .into_iter()
            .filter(|block| !block.id.starts_with("ocr-"))
            .collect::<Vec<_>>();
        let tx = self.repository.0.transaction()?;
        tx.execute(
            "INSERT INTO ocr_pages(document_id,page_index,source_id,payload,native_blocks)
             VALUES(?1,?2,?3,?4,?5) ON CONFLICT(document_id,page_index)
             DO UPDATE SET payload=excluded.payload
             WHERE ocr_pages.source_id=excluded.source_id",
            params![id, page, layer.source_id, json(&layer)?, json(&blocks)?],
        )?;
        replace_blocks(&tx, id, page, &layer.blocks())?;
        tx.commit()?;
        Ok(())
    }

    pub fn remove_ocr_layer(&mut self, id: &str, page: u32) -> Result<bool> {
        let source = self.pdf_source(id, page)?;
        let tx = self.repository.0.transaction()?;
        let original: Option<String> = tx.query_row(
            "DELETE FROM ocr_pages WHERE document_id=?1 AND page_index=?2 AND source_id=?3 RETURNING native_blocks",
            params![id, page, source],
            |r| r.get(0),
        ).optional()?;
        if let Some(original) = original {
            let native: Vec<Block> = serde_json::from_str(&original).map_err(|_| DATABASE)?;
            replace_blocks(&tx, id, page, &native)?;
            tx.commit()?;
            return Ok(true);
        }
        Ok(false)
    }
}

pub(super) fn reuse_layers(
    tx: &Transaction<'_>,
    id: &str,
    source: &str,
    blocks: &mut Vec<Block>,
) -> Result<()> {
    let mut query =
        tx.prepare("SELECT payload FROM ocr_pages WHERE document_id=?1 AND source_id=?2")?;
    let recognized = query
        .query_map(params![id, source], |row| row.get::<_, String>(0))?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    if recognized.is_empty() {
        return Ok(());
    }
    for payload in recognized {
        let layer: Layer = serde_json::from_str(&payload).map_err(|_| DATABASE)?;
        let native: Vec<_> = blocks
            .iter()
            .filter(|block| block.page_index == layer.page_index)
            .cloned()
            .collect();
        if native
            .iter()
            .any(|block| usable_native(&block.text, block.confidence))
        {
            tx.execute(
                "DELETE FROM ocr_pages WHERE document_id=?1 AND page_index=?2",
                params![id, layer.page_index],
            )?;
            continue;
        }
        tx.execute(
            "UPDATE ocr_pages SET native_blocks=?3 WHERE document_id=?1 AND page_index=?2",
            params![id, layer.page_index, json(&native)?],
        )?;
        blocks.retain(|block| block.page_index != layer.page_index);
        blocks.extend(layer.blocks());
    }
    blocks.sort_by_key(|block| block.page_index);
    Ok(())
}

fn json(value: &impl Serialize) -> Result<String> {
    serde_json::to_string(value).map_err(|_| DATABASE)
}

fn replace_blocks(tx: &Transaction<'_>, id: &str, page: u32, blocks: &[Block]) -> Result<()> {
    tx.execute(
        "DELETE FROM search_records WHERE document_id=?1 AND section='body'
         AND item IN (SELECT id FROM document_blocks WHERE document_id=?1 AND page_index=?2)",
        params![id, page],
    )?;
    tx.execute(
        "DELETE FROM document_blocks WHERE document_id=?1 AND page_index=?2",
        params![id, page],
    )?;
    let first: usize = tx.query_row(
        "SELECT COALESCE(MAX(ordinal)+1,0) FROM document_blocks WHERE document_id=?1",
        [id],
        |row| row.get(0),
    )?;
    for (index, block) in blocks.iter().enumerate() {
        let ordinal = first + index;
        tx.execute(
            "INSERT INTO document_blocks VALUES(?1,?2,?3,?4,?5)",
            params![id, block.id, page, ordinal, json(block)?],
        )?;
        search::index_block(tx, id, ordinal, block)?;
    }
    tx.execute(
        "UPDATE search_state SET covered_pages=(
            SELECT count(DISTINCT page_index) FROM document_blocks
            WHERE document_id=?1 AND json_extract(payload,'$.confidence')>=0.55),
            next_ordinal=(SELECT COALESCE(MAX(ordinal)+1,0) FROM document_blocks WHERE document_id=?1)
         WHERE document_id=?1",
        [id],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        parser::Parsed,
        storage::{
            keys::{Credential, Key},
            library::Metadata,
            search::FindOptions,
        },
    };

    struct Vault(Key);
    impl Credential for Vault {
        fn read(&self) -> Result<Option<Key>> {
            Ok(Some(self.0.clone()))
        }
        fn save(&self, _: &Key) -> Result<()> {
            Ok(())
        }
    }

    #[test]
    fn encrypted_ocr_layer_upgrades_reopens_and_preserves_same_source_anchor() {
        let root = tempfile::tempdir().unwrap();
        let vault = Vault(Key::new([21; 32]));
        let open = || Store::with_credential(root.path(), &vault).unwrap();
        let (id, id_source) = {
            let mut store = open();
            let doc = store
                .import(
                    Some(include_bytes!("../../../public/specimen.pdf")),
                    Metadata {
                        title: "Raster OCR rollback fixture".into(),
                        pages: Some(1),
                        ..Default::default()
                    },
                    None,
                )
                .unwrap();
            store
                .save_ir(
                    &doc.id,
                    Parsed {
                        pages: 1,
                        blocks: Vec::new(),
                    },
                )
                .unwrap();
            store
                .repository
                .0
                .execute_batch(
                    "DROP TABLE reading_report_drafts; DROP TABLE ocr_pages;
                 DELETE FROM schema_migrations WHERE version>13; PRAGMA user_version=13;",
                )
                .unwrap();
            let source = store.pdf_source(&doc.id, 0).unwrap();
            (doc.id, source)
        };
        let rect = Rect {
            x: 0.1,
            y: 0.2,
            w: 0.24,
            h: 0.045,
        };
        let make_layer = || Layer {
            page_index: 0,
            source_id: id_source.clone(),
            engine_version: "tesseract v5".into(),
            language: "eng".into(),
            rotation: 0,
            confidence: 0.93,
            lines: vec![Line {
                rect,
                paragraph: [1, 1],
                words: vec![Word {
                    text: "UncommonRasterNeedle".into(),
                    rect,
                    confidence: 0.93,
                    space_before: false,
                }],
            }],
        };
        let anchor = {
            let mut store = open();
            assert_eq!(store.ocr_pages(&id).unwrap()[0].state, "missing");
            store.save_ocr_layer(&id, make_layer()).unwrap();
            store
                .save_ir(
                    &id,
                    Parsed {
                        pages: 1,
                        blocks: Vec::new(),
                    },
                )
                .unwrap();
            store.anchor(&id, "ocr-0-0", 0, 20).unwrap()
        };
        let mut store = open();
        assert_eq!(store.ocr_pages(&id).unwrap()[0].state, "recognized");
        let query = "UncommonRasterNeedle";
        let hits = |store: &Store| {
            let result = store
                .search_document(&id, query, FindOptions::default(), || Ok(()))
                .unwrap();
            serde_json::to_value(result).unwrap()["hits"]
                .as_array()
                .unwrap()
                .len()
        };
        assert_eq!(hits(&store), 1);
        assert_eq!(store.resolve(&anchor).unwrap().revision, REVISION);
        assert!(store.remove_ocr_layer(&id, 0).unwrap());
        assert_eq!(store.resolve(&anchor).unwrap().revision, "pdf-region-1");
        assert_eq!(hits(&store), 0);
        store.save_ocr_layer(&id, make_layer()).unwrap();
        store
            .repository
            .0
            .execute("DELETE FROM documents WHERE id=?1", [&id])
            .unwrap();
        assert!(store.ocr_layer(&id, 0).unwrap().is_none());
    }
}
