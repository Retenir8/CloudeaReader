use super::{
    fault,
    ir::{Anchor, Selection},
    reading::Position,
    Result, Store, DATABASE,
};
use crate::parser::Block;
use rusqlite::{params, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

const INVALID: super::Fault = fault("INVALID_BOOKMARK", "书签名称或原文位置无效");
const BOOKMARKS_LIMIT: super::Fault = fault("BOOKMARKS_LIMIT", "该文献的书签已达到上限（1000 个）");

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookmarkInput {
    name: String,
    position: Position,
    selection: Option<Selection>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bookmark {
    id: String,
    document_id: String,
    name: String,
    position: Position,
    anchor: Option<Anchor>,
    needs_review: bool,
    available: bool,
    created_at: String,
    updated_at: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutlineEntry {
    title: String,
    level: u8,
    anchor: Anchor,
    confidence: f32,
}

#[derive(Default, Serialize, Deserialize)]
pub struct History {
    entries: Vec<Location>,
    cursor: usize,
}

#[derive(Serialize, Deserialize)]
struct Location {
    label: String,
    at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    point: Option<Snapshot>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    pdf: Position,
    #[serde(skip_serializing_if = "Option::is_none")]
    flow: Option<FlowPoint>,
    #[serde(skip_serializing_if = "Option::is_none")]
    flow_font: Option<u8>,
}

#[derive(Serialize, Deserialize)]
struct FlowPoint {
    page: u32,
    block: String,
    offset: f64,
}

#[derive(Serialize)]
pub struct SavedHistory {
    keep: bool,
    history: History,
}

fn bookmark_name(name: &str) -> Result<&str> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 120 || name.chars().any(char::is_control) {
        return Err(INVALID);
    }
    Ok(name)
}

const FIELDS: &str = "id,document_id,source_id,name,position,anchor,created_at,updated_at";
type Stored = (
    String,
    String,
    String,
    String,
    String,
    Option<String>,
    String,
    String,
);

fn read(r: &Row<'_>) -> rusqlite::Result<Stored> {
    Ok((
        r.get(0)?,
        r.get(1)?,
        r.get(2)?,
        r.get(3)?,
        r.get(4)?,
        r.get(5)?,
        r.get(6)?,
        r.get(7)?,
    ))
}

impl Store {
    fn history_source(&self, document: &str) -> Result<Option<(String, u32, Option<String>)>> {
        Ok(self.repository.0.query_row("SELECT src.id,d.pages,p.revision FROM documents d
            JOIN document_sources src ON src.document_id=d.id LEFT JOIN parsed_documents p ON p.document_id=d.id
            WHERE d.id=?1 AND d.pages>0",[document],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional()?)
    }

    pub fn saved_navigation(&self, document: &str) -> Result<SavedHistory> {
        let old = self.repository.0.query_row("SELECT source_id,revision,payload FROM reader_navigation_history WHERE document_id=?1",
            [document],|r|Ok((r.get::<_,String>(0)?,r.get::<_,Option<String>>(1)?,r.get::<_,String>(2)?))).optional()?;
        let Some((source, revision, payload)) = old else {
            return Ok(SavedHistory {
                keep: false,
                history: History::default(),
            });
        };
        let Some((current_source, pages, current_ir)) = self.history_source(document)? else {
            return Err(INVALID);
        };
        let mut history = History::default();
        if current_source == source {
            history = serde_json::from_str(&payload).map_err(|_| DATABASE)?;
            for item in &mut history.entries {
                if let Some(point) = &mut item.point {
                    if point.pdf.page_index >= pages {
                        item.point = None;
                    } else if revision != current_ir {
                        point.flow = None;
                    }
                }
            }
        }
        Ok(SavedHistory {
            keep: true,
            history,
        })
    }

    pub fn save_navigation(&self, document: &str, history: Option<History>) -> Result<()> {
        let Some(history) = history else {
            self.repository.0.execute(
                "DELETE FROM reader_navigation_history WHERE document_id=?1",
                [document],
            )?;
            return Ok(());
        };
        let Some((source, pages, revision)) = self.history_source(document)? else {
            return Err(INVALID);
        };
        if history.entries.len() > 100
            || (history.cursor > 0 && history.cursor >= history.entries.len())
        {
            return Err(INVALID);
        }
        for item in &history.entries {
            bookmark_name(&item.label)?;
            if let Some(point) = &item.point {
                point.pdf.validate()?;
                if point.pdf.page_index >= pages
                    || point.flow.as_ref().is_some_and(|f| {
                        f.page == 0
                            || f.page > pages
                            || f.block.is_empty()
                            || f.block.len() > 120
                            || !f.offset.is_finite()
                    })
                {
                    return Err(INVALID);
                }
            }
        }
        let payload = serde_json::to_string(&history).map_err(|_| DATABASE)?;
        self.repository.0.execute("INSERT INTO reader_navigation_history(document_id,source_id,revision,payload) VALUES(?1,?2,?3,?4)
            ON CONFLICT(document_id) DO UPDATE SET source_id=excluded.source_id,revision=excluded.revision,payload=excluded.payload",
            params![document,source,revision,payload])?;
        Ok(())
    }

    fn bookmark_detail(&self, row: Stored) -> Result<Bookmark> {
        let (
            id,
            document_id,
            source,
            name,
            encoded_position,
            encoded_anchor,
            created_at,
            updated_at,
        ) = row;
        let position: Position = serde_json::from_str(&encoded_position).map_err(|_| DATABASE)?;
        position.validate()?;
        let available = self
            .pdf_source(&document_id, position.page_index)
            .ok()
            .as_ref()
            == Some(&source);
        let anchor = if available {
            encoded_anchor
                .as_deref()
                .and_then(|encoded| serde_json::from_str::<Anchor>(encoded).ok())
                .filter(|a| a.source_id == source && a.document_id == document_id)
                .and_then(|a| self.resolve(&a).ok())
        } else {
            None
        };
        Ok(Bookmark {
            id,
            document_id,
            name,
            position,
            needs_review: encoded_anchor.is_some() && anchor.is_none(),
            anchor,
            available,
            created_at,
            updated_at,
        })
    }

    pub fn bookmarks(&self, document: &str) -> Result<Vec<Bookmark>> {
        let mut stmt = self.repository.0.prepare(&format!(
            "SELECT {FIELDS} FROM reader_bookmarks
            WHERE document_id=?1 ORDER BY page_index,created_at,id"
        ))?;
        let rows = stmt.query_map([document], read)?;
        rows.map(|row| self.bookmark_detail(row?)).collect()
    }

    fn get_bookmark(&self, document: &str, id: &str) -> Result<Bookmark> {
        let row = self.repository.0.query_row(
            &format!("SELECT {FIELDS} FROM reader_bookmarks WHERE document_id=?1 AND id=?2"),
            params![document, id],
            read,
        )?;
        self.bookmark_detail(row)
    }

    pub fn create_bookmark(&self, document: &str, input: BookmarkInput) -> Result<Bookmark> {
        let name = bookmark_name(&input.name)?;
        let position = input.position;
        position.validate()?;
        let source_id = self.pdf_source(document, position.page_index)?;
        let anchor = input
            .selection
            .as_ref()
            .map(|selection| self.selection_anchor(document, selection))
            .transpose()?;
        if anchor
            .as_ref()
            .is_some_and(|a| a.page_index != position.page_index || a.source_id != source_id)
        {
            return Err(INVALID);
        }
        let revision = anchor
            .as_ref()
            .map_or("pdf-region-1", |a| a.revision.as_str());
        let encoded_position = serde_json::to_string(&position).map_err(|_| DATABASE)?;
        let encoded_anchor = anchor
            .as_ref()
            .map(serde_json::to_string)
            .transpose()
            .map_err(|_| DATABASE)?;
        let id = Uuid::new_v4().to_string();
        let changed = self.repository.0.execute("INSERT INTO reader_bookmarks(id,document_id,source_id,revision,name,page_index,position,anchor)
            SELECT ?1,?2,?3,?4,?5,?6,?7,?8 WHERE (SELECT count(*) FROM reader_bookmarks WHERE document_id=?2)<1000",
            params![id, document, source_id, revision, name, position.page_index, encoded_position, encoded_anchor])?;
        if changed == 0 {
            return Err(BOOKMARKS_LIMIT);
        }
        self.get_bookmark(document, &id)
    }

    pub fn rename_bookmark(&self, document: &str, id: &str, name: &str) -> Result<Bookmark> {
        if self.repository.0.execute(
            "UPDATE reader_bookmarks SET name=?3,updated_at=CURRENT_TIMESTAMP
            WHERE document_id=?1 AND id=?2",
            params![document, id, bookmark_name(name)?],
        )? != 1
        {
            return Err(INVALID);
        }
        self.get_bookmark(document, id)
    }

    pub fn delete_bookmark(&self, document: &str, id: &str) -> Result<()> {
        if self.repository.0.execute(
            "DELETE FROM reader_bookmarks WHERE document_id=?1 AND id=?2",
            params![document, id],
        )? != 1
        {
            return Err(INVALID);
        }
        Ok(())
    }

    pub fn extracted_outline(&self, document: &str) -> Result<Vec<OutlineEntry>> {
        let mut stmt=self.repository.0.prepare("SELECT payload FROM document_blocks WHERE document_id=?1
            AND json_extract(payload,'$.kind')='heading' AND json_extract(payload,'$.confidence')>=0.55
            ORDER BY ordinal LIMIT 600")?;
        let rows = stmt.query_map([document], |r| r.get::<_, String>(0))?;
        rows.map(|row| {
            let block: Block = serde_json::from_str(&row?).map_err(|_| DATABASE)?;
            let count = block.text.chars().count().min(300) as u32;
            let anchor = self.anchor(document, &block.id, 0, count)?;
            Ok(OutlineEntry {
                title: anchor.quote.clone(),
                level: block.level.max(1),
                anchor,
                confidence: block.confidence,
            })
        })
        .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        parser::{Parsed, Rect},
        storage::{
            keys::{Credential, Key},
            library::Metadata,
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
    fn bookmarks_survive_store_reopen_and_keep_page_when_word_anchor_expires() {
        let root = tempfile::tempdir().unwrap();
        let vault = Vault(Key::new([7; 32]));
        let mut store = Store::with_credential(root.path(), &vault).unwrap();
        let paper = store
            .import(
                Some(include_bytes!("../../../public/specimen.pdf")),
                Metadata {
                    title: "Bookmark test".into(),
                    pages: Some(1),
                    ..Default::default()
                },
                None,
            )
            .unwrap();
        let rect = Rect {
            x: 0.1,
            y: 0.2,
            w: 0.4,
            h: 0.05,
        };
        store
            .save_ir(
                &paper.id,
                Parsed {
                    pages: 1,
                    blocks: vec![Block {
                        id: "heading".into(),
                        page_index: 0,
                        text: "Methods".into(),
                        rect,
                        kind: "heading".into(),
                        level: 1,
                        confidence: 0.9,
                        html_paragraph: None,
                        visual_region: None,
                        offsets: (0..7).collect(),
                        lines: vec![(0, rect)],
                        sentences: vec![(0, 7)],
                    }],
                },
            )
            .unwrap();
        let bookmark = store
            .create_bookmark(
                &paper.id,
                BookmarkInput {
                    name: "复核方法".into(),
                    position: Position {
                        page_index: 0,
                        top: 600.,
                        left: 18.,
                        zoom: "1.25".into(),
                        theme: "paper".into(),
                    },
                    selection: Some(Selection {
                        page_index: 0,
                        quote: "Methods".into(),
                        block_id: Some("heading".into()),
                        start_offset: Some(0),
                        end_offset: Some(7),
                        regions: vec![rect],
                    }),
                },
            )
            .unwrap();
        assert_eq!(bookmark.anchor.unwrap().quote, "Methods");
        let renamed = store
            .rename_bookmark(&paper.id, &bookmark.id, "方法概览")
            .unwrap();
        assert_eq!(renamed.name, "方法概览");
        store
            .save_navigation(
                &paper.id,
                Some(History {
                    cursor: 0,
                    entries: vec![Location {
                        label: "方法概览".into(),
                        at: 1000,
                        point: Some(Snapshot {
                            pdf: renamed.position.clone(),
                            flow: Some(FlowPoint {
                                page: 1,
                                block: "heading".into(),
                                offset: 116.,
                            }),
                            flow_font: Some(19),
                        }),
                    }],
                }),
            )
            .unwrap();
        drop(store);
        let mut store = Store::with_credential(root.path(), &vault).unwrap();
        assert_eq!(store.bookmarks(&paper.id).unwrap()[0].name, "方法概览");
        let navigation = store.saved_navigation(&paper.id).unwrap();
        assert!(navigation.keep);
        assert_eq!(
            navigation.history.entries[0]
                .point
                .as_ref()
                .unwrap()
                .pdf
                .top,
            600.
        );
        store
            .save_ir(
                &paper.id,
                Parsed {
                    pages: 1,
                    blocks: vec![],
                },
            )
            .unwrap();
        let stale = store.bookmarks(&paper.id).unwrap().pop().unwrap();
        assert!(stale.available && stale.needs_review && stale.anchor.is_none());
        assert_eq!(stale.position.top, 600.);
        store.delete(&paper.id, false).unwrap();
        assert!(store.bookmarks(&paper.id).unwrap().is_empty());
        assert!(!store.saved_navigation(&paper.id).unwrap().keep);
    }
}
