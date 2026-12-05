use super::{
    fault,
    ir::{Anchor, Selection},
    Result, Store, DATABASE,
};
use crate::parser::Rect;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

const INVALID: super::Fault = fault("INVALID_ANNOTATION", "批注内容或原文坐标无效");

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Color {
    Amber,
    Sage,
    MistBlue,
    Rose,
}
impl Color {
    fn name(self) -> &'static str {
        match self {
            Self::Amber => "amber",
            Self::Sage => "sage",
            Self::MistBlue => "mistBlue",
            Self::Rose => "rose",
        }
    }
    fn parse(s: &str) -> Option<Self> {
        match s {
            "amber" => Some(Self::Amber),
            "sage" => Some(Self::Sage),
            "mistBlue" => Some(Self::MistBlue),
            "rose" => Some(Self::Rose),
            _ => None,
        }
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkSelection {
    selection: Selection,
    #[serde(default)]
    pdf_regions: Vec<Rect>,
    #[serde(default)]
    prefix: String,
    #[serde(default)]
    suffix: String,
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Span {
    anchor: Anchor,
    pdf_regions: Vec<Rect>,
    prefix: String,
    suffix: String,
}
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Annotation {
    id: String,
    document_id: String,
    color: Color,
    spans: Vec<Span>,
    note: String,
    created_at: String,
    updated_at: String,
}
#[derive(Serialize)]
pub struct Saved {
    record: Annotation,
    previous: Option<Annotation>,
}

type AnnotationRow = (String, String, String, String, String, String, String);
fn read(r: &rusqlite::Row<'_>) -> rusqlite::Result<AnnotationRow> {
    Ok((
        r.get(0)?,
        r.get(1)?,
        r.get(2)?,
        r.get(3)?,
        r.get(4)?,
        r.get(5)?,
        r.get(6)?,
    ))
}
fn decode(row: AnnotationRow) -> Result<Annotation> {
    let (id, document_id, color, spans, note, created_at, updated_at) = row;
    Ok(Annotation {
        id,
        document_id,
        color: Color::parse(&color).ok_or(DATABASE)?,
        spans: serde_json::from_str(&spans).map_err(|_| DATABASE)?,
        note,
        created_at,
        updated_at,
    })
}
const COLUMNS: &str = "id,document_id,color,spans,note,created_at,updated_at";

fn note_length(note: &str) -> Result<()> {
    if note.chars().count() > 6000 || note.contains('\0') {
        return Err(INVALID);
    }
    Ok(())
}
fn same_rect(a: &Rect, b: &Rect) -> bool {
    (a.x - b.x).abs() < 0.002
        && (a.y - b.y).abs() < 0.002
        && (a.w - b.w).abs() < 0.003
        && (a.h - b.h).abs() < 0.003
}
fn same_span(a: &Span, b: &Span) -> bool {
    if a.anchor.source_id != b.anchor.source_id
        || a.anchor.page_index != b.anchor.page_index
        || a.anchor.quote != b.anchor.quote
    {
        return false;
    }
    if !a.anchor.block_id.is_empty()
        && a.anchor.block_id == b.anchor.block_id
        && a.anchor.start_offset == b.anchor.start_offset
        && a.anchor.end_offset == b.anchor.end_offset
    {
        return true;
    }
    !a.pdf_regions.is_empty()
        && a.pdf_regions.len() == b.pdf_regions.len()
        && a.pdf_regions
            .iter()
            .zip(&b.pdf_regions)
            .all(|(x, y)| same_rect(x, y))
}

impl Store {
    fn annotation(&self, id: &str, document: &str) -> Result<Annotation> {
        let row = self
            .repository
            .0
            .query_row(
                &format!("SELECT {COLUMNS} FROM annotations WHERE id=?1 AND document_id=?2"),
                params![id, document],
                read,
            )
            .optional()?
            .ok_or(INVALID)?;
        decode(row)
    }
    pub fn list_annotations(&self, document: &str) -> Result<Vec<Annotation>> {
        let mut query = self.repository.0.prepare(&format!(
            "SELECT {COLUMNS} FROM annotations WHERE document_id=?1 ORDER BY created_at,id"
        ))?;
        let rows = query.query_map([document], read)?;
        rows.map(|row| {
            let mut item = decode(row?)?;
            for span in &mut item.spans {
                if self
                    .pdf_source(document, span.anchor.page_index)
                    .ok()
                    .as_ref()
                    != Some(&span.anchor.source_id)
                {
                    span.pdf_regions.clear();
                    span.anchor.regions.clear();
                    span.anchor.block_id.clear();
                    continue;
                }
                if let Ok(anchor) = self.resolve(&span.anchor) {
                    span.anchor = anchor;
                } else if !span.anchor.block_id.is_empty() {
                    span.anchor.block_id.clear();
                }
            }
            Ok(item)
        })
        .collect()
    }
    pub fn create_annotation(
        &mut self,
        document: &str,
        selections: Vec<MarkSelection>,
        color: Option<Color>,
        note: Option<String>,
    ) -> Result<Saved> {
        if selections.is_empty()
            || selections.len() > 32
            || selections
                .iter()
                .map(|s| s.selection.quote.chars().count())
                .sum::<usize>()
                > 4000
        {
            return Err(INVALID);
        }
        if let Some(note) = &note {
            note_length(note)?;
        }
        let mut spans = Vec::new();
        for input in selections {
            if input.pdf_regions.len() > 128
                || !input.pdf_regions.iter().all(|r| r.valid())
                || input.prefix.chars().count() > 64
                || input.suffix.chars().count() > 64
                || (!input.pdf_regions.is_empty()
                    && input.pdf_regions.len() != input.selection.regions.len())
            {
                return Err(INVALID);
            }
            let anchor = self.selection_anchor(document, &input.selection)?;
            spans.push(Span {
                anchor,
                pdf_regions: input.pdf_regions,
                prefix: input.prefix,
                suffix: input.suffix,
            });
        }
        let previous = self.list_annotations(document)?.into_iter().find(|other| {
            other.spans.len() == spans.len()
                && other.spans.iter().zip(&spans).all(|(a, b)| same_span(a, b))
        });
        if let Some(record) = &previous {
            let saved = self.update_annotation(document, &record.id, color, note)?;
            return Ok(Saved {
                record: saved,
                previous,
            });
        }
        let id = Uuid::new_v4().to_string();
        let payload = serde_json::to_string(&spans).map_err(|_| DATABASE)?;
        self.repository.0.execute(
            "INSERT INTO annotations(id,document_id,color,spans,note) VALUES(?1,?2,?3,?4,?5)",
            params![
                id,
                document,
                color.unwrap_or(Color::Amber).name(),
                payload,
                note.unwrap_or_default()
            ],
        )?;
        Ok(Saved {
            record: self.annotation(&id, document)?,
            previous: None,
        })
    }
    pub fn update_annotation(
        &self,
        document: &str,
        id: &str,
        color: Option<Color>,
        note: Option<String>,
    ) -> Result<Annotation> {
        if let Some(note) = &note {
            note_length(note)?;
        }
        if self.repository.0.execute("UPDATE annotations SET color=COALESCE(?3,color),note=COALESCE(?4,note),updated_at=CURRENT_TIMESTAMP WHERE id=?1 AND document_id=?2",
            params![id,document,color.map(Color::name),note])?!=1 {return Err(INVALID);}
        self.annotation(id, document)
    }
    pub fn delete_annotation(&self, document: &str, id: &str) -> Result<()> {
        if self.repository.0.execute(
            "DELETE FROM annotations WHERE id=?1 AND document_id=?2",
            params![id, document],
        )? != 1
        {
            return Err(INVALID);
        }
        Ok(())
    }
}
