use super::{library::INVALID, Result, Store, DATABASE};
use crate::parser::{Block, Parsed};
use rusqlite::{params, OptionalExtension};
pub const REVISION: &str = "pdfium-layout-4";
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
            }
        }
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
impl Store {
    pub fn anchor(&self, id: &str, block_id: &str, start: u32, end: u32) -> Result<Anchor> {
        let b = self.block(id, block_id)?;
        if start >= end || end as usize > b.offsets.len() || end - start > 4000 {
            return Err(INVALID);
        }
        let (source_id, revision) = self.repository.0.query_row(
            "SELECT source_id,revision FROM parsed_documents WHERE document_id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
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
        found.ok_or(INVALID)
    }
}
