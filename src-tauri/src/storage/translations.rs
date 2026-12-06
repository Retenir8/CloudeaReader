use super::{fault, ir::Anchor, Result, Store, DATABASE};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

pub const INVALID: super::Fault = fault("TRANSLATION_SCOPE", "请选择可回溯的原文，或缩小翻译范围");
pub const LIMIT: super::Fault = fault(
    "TRANSLATION_LIMIT",
    "所选范围超过单次翻译预算，请选择一章或更少段落",
);

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Language {
    Zh,
    En,
}
impl Language {
    pub fn name(self) -> &'static str {
        match self {
            Self::Zh => "zh",
            Self::En => "en",
        }
    }
    pub fn display(self) -> &'static str {
        match self {
            Self::Zh => "简体中文",
            Self::En => "English",
        }
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    Selection,
    Paragraph,
    Section,
    Document,
}
impl Scope {
    pub fn title(self) -> &'static str {
        match self {
            Self::Selection => "所选原文",
            Self::Paragraph => "当前段落",
            Self::Section => "当前章节",
            Self::Document => "全文",
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cached {
    pub key: String,
    pub anchor: Anchor,
    pub language: Language,
    pub translation: String,
    pub edited: Option<String>,
}

impl Store {
    pub fn translation_scope(
        &self,
        document: &str,
        scope: Scope,
        selection: Option<&super::ir::Selection>,
        page: u32,
        current: Option<&str>,
    ) -> Result<(Vec<Anchor>, u32)> {
        if matches!(scope, Scope::Selection) {
            let anchor = self.selection_anchor(document, selection.ok_or(INVALID)?)?;
            return Ok((vec![anchor], 0));
        }
        if !self.indexed(document)? {
            return Err(INVALID);
        }
        let db = &self.repository.0;
        let mut stmt = db.prepare("SELECT id,page_index,json_extract(payload,'$.kind'),json_extract(payload,'$.confidence')
            FROM document_blocks WHERE document_id=?1 ORDER BY page_index,ordinal")?;
        let entries = stmt
            .query_map([document], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, u32>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, f32>(3)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let focus = current
            .and_then(|id| entries.iter().position(|e| e.0 == id && e.1 == page))
            .or_else(|| {
                entries
                    .iter()
                    .position(|e| e.1 == page && e.2 == "paragraph")
            })
            .or_else(|| entries.iter().position(|e| e.1 == page));
        let (lo, hi) = match scope {
            Scope::Paragraph => {
                let at = focus.ok_or(INVALID)?;
                (at, at + 1)
            }
            Scope::Section => {
                let at = focus.ok_or(INVALID)?;
                let is_heading = |e: &(String, u32, String, f32)| e.2 == "heading" && e.3 >= 0.55;
                let start = entries[..=at].iter().rposition(is_heading).ok_or_else(|| {
                    fault(
                        "TRANSLATION_SECTION",
                        "没有可识别章节，请选择当前段落或全文",
                    )
                })?;
                let end = entries[at + 1..]
                    .iter()
                    .position(is_heading)
                    .map_or(entries.len(), |end| at + 1 + end);
                (start, end)
            }
            Scope::Document => (0, entries.len()),
            Scope::Selection => unreachable!(),
        };
        let rows = &entries[lo..hi];
        if rows.len() > 220 {
            return Err(LIMIT);
        }
        let mut anchors = Vec::new();
        let mut skipped = 0;
        for (id, _, _, confidence) in rows {
            if *confidence < 0.55 {
                skipped += 1;
                continue;
            }
            let block = self.block(document, id)?;
            let count = block.offsets.len();
            if count > 4000 {
                return Err(LIMIT);
            }
            if count > 0 {
                anchors.push(self.anchor(document, id, 0, count as u32)?);
            }
        }
        if anchors.is_empty() {
            return Err(INVALID);
        }
        Ok((anchors, skipped))
    }

    pub fn translation_cached(
        &self,
        document: &str,
        key: &str,
        anchor: &Anchor,
        language: Language,
    ) -> Result<Option<Cached>> {
        Ok(self
            .repository
            .0
            .query_row(
                "SELECT translation,edited FROM translation_cache WHERE document_id=?1 AND key=?2",
                params![document, key],
                |r| {
                    Ok(Cached {
                        key: key.into(),
                        anchor: anchor.clone(),
                        language,
                        translation: r.get(0)?,
                        edited: r.get(1)?,
                    })
                },
            )
            .optional()?)
    }

    pub fn store_translations(&mut self, document: &str, records: &[Cached]) -> Result<()> {
        for item in records {
            if item.anchor.document_id != document
                || self.resolve(&item.anchor)?.revision != item.anchor.revision
            {
                return Err(INVALID);
            }
        }
        let tx = self.repository.0.transaction()?;
        for item in records {
            tx.execute("INSERT INTO translation_cache(key,document_id,anchor,language,translation) VALUES(?1,?2,?3,?4,?5)
                ON CONFLICT(key) DO NOTHING",params![item.key,document,serde_json::to_string(&item.anchor).map_err(|_|DATABASE)?,item.language.name(),item.translation])?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn edit_translation(&self, document: &str, key: &str, text: &str) -> Result<()> {
        if text.trim().is_empty() || text.chars().count() > 8000 || text.contains('\0') {
            return Err(INVALID);
        }
        if self.repository.0.execute(
            "UPDATE translation_cache SET edited=?3 WHERE document_id=?1 AND key=?2",
            params![document, key, text.trim()],
        )? != 1
        {
            return Err(INVALID);
        }
        Ok(())
    }

    pub fn clear_translations(&self, document: &str) -> Result<()> {
        self.repository.0.execute(
            "DELETE FROM translation_cache WHERE document_id=?1",
            [document],
        )?;
        Ok(())
    }
}
