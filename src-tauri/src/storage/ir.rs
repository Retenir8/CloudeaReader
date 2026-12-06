use super::{library::INVALID, Result, Store, DATABASE};
use crate::parser::{Block, Parsed};
use rusqlite::{params, OptionalExtension};
pub const REVISION: &str = "pdfium-layout-8";
impl Store {
    pub fn indexed(&self, id: &str) -> Result<bool> {
        Ok(self.repository.0.query_row(
            "SELECT EXISTS(SELECT 1 FROM parsed_documents WHERE document_id=?1 AND revision=?2)",
            [id, REVISION],
            |r| r.get(0),
        )?)
    }
    pub fn pdf_length(&self, id: &str) -> Result<u64> {
        self.repository
            .0
            .query_row(
                "SELECT byte_len FROM document_sources WHERE document_id=?1",
                [id],
                |r| r.get(0),
            )
            .optional()?
            .ok_or(INVALID)
    }
    pub fn save_ir(&mut self, id: &str, mut parsed: Parsed) -> Result<()> {
        // Only unique text matches can map a web paragraph back to the original PDF.
        let normalize = |s: &str| {
            s.chars()
                .filter(|c| c.is_alphanumeric())
                .flat_map(char::to_lowercase)
                .collect::<String>()
        };
        let mut html = std::collections::HashMap::<String, Option<u32>>::new();
        {
            let mut query = self
                .repository
                .0
                .prepare("SELECT ordinal,body FROM html_paragraphs WHERE document_id=?1")?;
            for row in
                query.query_map([id], |r| Ok((r.get::<_, u32>(0)?, r.get::<_, String>(1)?)))?
            {
                let (ordinal, text) = row?;
                html.entry(normalize(&text))
                    .and_modify(|v| *v = None)
                    .or_insert(Some(ordinal));
            }
        }
        let mut counts = std::collections::HashMap::new();
        for b in &parsed.blocks {
            *counts.entry(normalize(&b.text)).or_insert(0usize) += 1;
        }
        for b in &mut parsed.blocks {
            let key = normalize(&b.text);
            b.html_paragraph = if !key.is_empty() && counts.get(&key) == Some(&1) {
                html.get(&key).copied().flatten()
            } else {
                None
            };
        }
        let tx = self.repository.0.transaction()?;
        let source: String = tx.query_row(
            "SELECT id FROM document_sources WHERE document_id=?1",
            [id],
            |r| r.get(0),
        )?;
        super::ocr::reuse_layers(&tx, id, &source, &mut parsed.blocks)?;
        tx.execute("DELETE FROM parsed_documents WHERE document_id=?1", [id])?;
        tx.execute(
            "INSERT INTO parsed_documents VALUES(?1,?2,?3,?4)",
            params![id, REVISION, source, parsed.pages],
        )?;
        {
            let mut insert = tx.prepare("INSERT INTO document_blocks VALUES(?1,?2,?3,?4,?5)")?;
            for (i, b) in parsed.blocks.iter().enumerate() {
                insert.execute(params![
                    id,
                    b.id,
                    b.page_index,
                    i,
                    serde_json::to_string(b).map_err(|_| DATABASE)?
                ])?;
                super::search::index_block(&tx, id, i, b)?;
            }
        }
        super::search::save_state(&tx, id, &source, &parsed.blocks)?;
        tx.commit()?;
        Ok(())
    }
    pub fn blocks(&self, id: &str, page: u32) -> Result<Vec<Block>> {
        let mut q=self.repository.0.prepare("SELECT payload FROM document_blocks WHERE document_id=?1 AND page_index=?2 ORDER BY ordinal")?;
        let rows = q.query_map(params![id, page], |r| r.get::<_, String>(0))?;
        rows.map(|s| serde_json::from_str(&s?).map_err(|_| DATABASE))
            .collect()
    }
    pub fn block(&self, id: &str, block: &str) -> Result<Block> {
        let s: String = self
            .repository
            .0
            .query_row(
                "SELECT payload FROM document_blocks WHERE document_id=?1 AND id=?2",
                params![id, block],
                |r| r.get(0),
            )
            .optional()?
            .ok_or(INVALID)?;
        serde_json::from_str(&s).map_err(|_| DATABASE)
    }
}

#[derive(serde::Serialize, serde::Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Anchor {
    pub document_id: String,
    pub source_id: String,
    pub revision: String,
    pub block_id: String,
    pub start_offset: u32,
    pub end_offset: u32,
    pub quote: String,
    pub page_index: u32,
    pub regions: Vec<crate::parser::Rect>,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Selection {
    pub page_index: u32,
    pub quote: String,
    pub block_id: Option<String>,
    pub start_offset: Option<u32>,
    pub end_offset: Option<u32>,
    pub regions: Vec<crate::parser::Rect>,
}

impl Store {
    pub(super) fn pdf_source(&self, id: &str, page: u32) -> Result<String> {
        self.repository.0.query_row(
            "SELECT document_sources.id FROM document_sources JOIN documents ON documents.id=document_id
             WHERE document_id=?1 AND pages>?2", params![id,page], |r| r.get(0),
        ).optional()?.ok_or(INVALID)
    }

    pub fn selection_anchor(&self, id: &str, selection: &Selection) -> Result<Anchor> {
        let quote = selection.quote.trim();
        let len = quote.chars().count();
        if len == 0 || len > 4000 {
            return Err(INVALID);
        }
        if let (Some(block_id), Some(start), Some(end)) = (
            &selection.block_id,
            selection.start_offset,
            selection.end_offset,
        ) {
            let anchor = self.anchor(id, block_id, start, end)?;
            if anchor.page_index != selection.page_index || anchor.quote != quote {
                return Err(INVALID);
            }
            return Ok(anchor);
        }
        if selection.regions.is_empty()
            || selection.regions.len() > 128
            || !selection.regions.iter().all(|r| r.valid())
        {
            return Err(INVALID);
        }
        let source_id = self.pdf_source(id, selection.page_index)?;
        let mut matched = None;
        for block in self.blocks(id, selection.page_index)? {
            if block.confidence < 0.55
                || !selection.regions.iter().any(|r| r.intersects(block.rect))
            {
                continue;
            }
            let mut search_from = 0;
            while let Some(relative) = block.text[search_from..].find(quote) {
                let byte = search_from + relative;
                // Overlapping occurrences can share a line and the same PDF bounds.
                search_from = byte + quote.chars().next().ok_or(INVALID)?.len_utf8();
                let start = block.text[..byte].chars().count() as u32;
                let anchor = self.anchor(id, &block.id, start, start + len as u32)?;
                if anchor
                    .regions
                    .iter()
                    .any(|line| selection.regions.iter().any(|r| r.intersects(*line)))
                {
                    if matched.is_some() {
                        return Ok(pdf_anchor(id, source_id, selection));
                    }
                    matched = Some(anchor);
                }
            }
        }
        Ok(matched.unwrap_or_else(|| pdf_anchor(id, source_id, selection)))
    }
    pub fn anchor(&self, id: &str, block_id: &str, start: u32, end: u32) -> Result<Anchor> {
        let b = self.block(id, block_id)?;
        if start >= end || end as usize > b.offsets.len() || end - start > 4000 {
            return Err(INVALID);
        }
        let (source_id, mut revision) = self.repository.0.query_row(
            "SELECT source_id,revision FROM parsed_documents WHERE document_id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get::<_, String>(1)?)),
        )?;
        if b.id.starts_with("ocr-") {
            revision = super::ocr::REVISION.into();
        }
        let regions = b
            .lines
            .iter()
            .enumerate()
            .filter_map(|(i, (first, rect))| {
                let last = b.lines.get(i + 1).map_or(b.offsets.len() as u32, |l| l.0);
                (*first < end && last > start).then_some(*rect)
            })
            .collect();
        Ok(Anchor {
            document_id: id.into(),
            source_id,
            revision,
            block_id: block_id.into(),
            start_offset: start,
            end_offset: end,
            quote: b
                .text
                .chars()
                .skip(start as usize)
                .take((end - start) as usize)
                .collect(),
            page_index: b.page_index,
            regions,
        })
    }
    pub fn resolve(&self, old: &Anchor) -> Result<Anchor> {
        if old.block_id.is_empty() && old.revision == "pdf-region-1" {
            if self.pdf_source(&old.document_id, old.page_index)? == old.source_id
                && !old.quote.is_empty()
                && old.quote.chars().count() <= 4000
                && !old.regions.is_empty()
                && old.regions.len() <= 128
                && old.regions.iter().all(|r| r.valid())
            {
                return Ok(old.clone());
            }
            return Err(INVALID);
        }
        let source_matches: bool = self.repository.0.query_row(
            "SELECT EXISTS(SELECT 1 FROM parsed_documents WHERE document_id=?1 AND source_id=?2)",
            params![old.document_id, old.source_id],
            |r| r.get(0),
        )?;
        if !source_matches || old.quote.is_empty() || old.quote.chars().count() > 4000 {
            return Err(INVALID);
        }
        if let Ok(current) = self.anchor(
            &old.document_id,
            &old.block_id,
            old.start_offset,
            old.end_offset,
        ) {
            if current.revision == old.revision && current.quote == old.quote {
                return Ok(current);
            }
        }
        let mut found = None;
        for b in self.blocks(&old.document_id, old.page_index)? {
            if let Some(at) = b.text.find(&old.quote) {
                let next = at + old.quote.chars().next().ok_or(INVALID)?.len_utf8();
                if b.text[next..].contains(&old.quote) {
                    return Err(INVALID);
                }
                if found.is_some() {
                    return Err(INVALID);
                }
                let start = b.text[..at].chars().count() as u32;
                found = Some(self.anchor(
                    &old.document_id,
                    &b.id,
                    start,
                    start + old.quote.chars().count() as u32,
                )?)
            }
        }
        if found.is_none()
            && old.revision == super::ocr::REVISION
            && self.pdf_source(&old.document_id, old.page_index)? == old.source_id
            && !old.regions.is_empty()
            && old.regions.len() <= 128
            && old.regions.iter().all(|r| r.valid())
        {
            return Ok(Anchor {
                revision: "pdf-region-1".into(),
                block_id: String::new(),
                start_offset: 0,
                end_offset: old.quote.chars().count() as u32,
                ..old.clone()
            });
        }
        found.ok_or(INVALID)
    }
}

fn pdf_anchor(id: &str, source_id: String, selection: &Selection) -> Anchor {
    let quote = selection.quote.trim().to_string();
    Anchor {
        document_id: id.into(),
        source_id,
        revision: "pdf-region-1".into(),
        block_id: String::new(),
        start_offset: 0,
        end_offset: quote.chars().count() as u32,
        quote,
        page_index: selection.page_index,
        regions: selection.regions.clone(),
    }
}
