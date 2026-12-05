use super::{
    collections::{add_tag, refresh_search, validate_placement, Placement},
    fault, Result, Store, DATABASE,
};
use rusqlite::{params, OptionalExtension, Transaction};
use serde::Serialize;
use sha2::{Digest, Sha256};
use uuid::Uuid;

pub const LIMIT: usize = 64 * 1024 * 1024;
pub const INVALID: super::Fault = fault("INVALID_DOCUMENT", "文献不存在或输入无效");
pub const SIZE: super::Fault = fault("SIZE_LIMIT", "单份 PDF 最大为 64 MiB");
pub const PDF: super::Fault = fault("INVALID_PDF", "文件不是完整的 PDF，请检查后重试");
#[derive(Default)]
pub struct Metadata {
    pub title: String,
    pub authors: String,
    pub pages: Option<u32>,
    pub identifier: Option<String>,
    pub html: bool,
    pub html_text: Vec<String>,
    pub warning: String,
    pub year: Option<u32>,
}
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Paper {
    pub id: String,
    pub title: String,
    pub authors: String,
    pub pages: Option<u32>,
    pub created: String,
    pub bytes: Option<u64>,
    pub tags: Vec<String>,
    pub identifier: Option<String>,
    pub html_available: bool,
    pub warning: String,
    pub folder_id: Option<String>,
    pub year: Option<u32>,
    pub progress: Option<u32>,
    pub difficulty: Option<u32>,
}
pub(super) const PAPER_COLUMNS: &str = "d.id,d.title,d.authors,d.pages,d.created_at,s.byte_len,d.warning,
    (SELECT group_concat(tag,char(31)) FROM document_tags WHERE document_id=d.id),
    (SELECT value FROM identifiers WHERE document_id=d.id ORDER BY value LIMIT 1),
    EXISTS(SELECT 1 FROM identifiers WHERE document_id=d.id AND html_available=1),
    d.folder_id,d.publication_year,
    (SELECT MIN(100,(page_index+1)*100/MAX(1,d.pages)) FROM reading_progress WHERE document_id=d.id),
    (SELECT score FROM library_difficulty WHERE document_id=d.id)";
impl Paper {
    pub(super) fn from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        let tags: Option<String> = r.get(7)?;
        Ok(Self {
            id: r.get(0)?,
            title: r.get(1)?,
            authors: r.get(2)?,
            pages: r.get(3)?,
            created: r.get(4)?,
            bytes: r.get(5)?,
            warning: r.get(6)?,
            tags: tags
                .map(|s| s.split('\x1f').map(str::to_owned).collect())
                .unwrap_or_default(),
            identifier: r.get(8)?,
            html_available: r.get(9)?,
            folder_id: r.get(10)?,
            year: r.get(11)?,
            progress: r.get(12)?,
            difficulty: r.get(13)?,
        })
    }
}
#[derive(Serialize)]
pub struct Imported {
    pub id: String,
    pub duplicate: bool,
}
#[derive(Serialize)]
pub struct WordSource {
    pub word: String,
    pub quote: String,
    pub available: bool,
}
pub fn validate(bytes: &[u8]) -> Result<()> {
    if bytes.len() > LIMIT {
        return Err(SIZE);
    }
    if !bytes.starts_with(b"%PDF-")
        || !bytes[bytes.len().saturating_sub(4096)..]
            .windows(5)
            .any(|w| w == b"%%EOF")
    {
        return Err(PDF);
    }
    Ok(())
}
impl Store {
    pub fn papers(&self) -> Result<Vec<Paper>> {
        let mut stmt=self.repository.0.prepare(&format!("SELECT {PAPER_COLUMNS} FROM documents d LEFT JOIN document_sources s ON s.document_id=d.id ORDER BY d.created_at DESC,d.rowid DESC"))?;
        let rows = stmt.query_map([], Paper::from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
    pub fn paper(&self, id: &str) -> Result<Paper> {
        self.repository.0.query_row(&format!("SELECT {PAPER_COLUMNS} FROM documents d LEFT JOIN document_sources s ON s.document_id=d.id WHERE d.id=?1"),[id],Paper::from_row).optional()?.ok_or(INVALID)
    }
    pub fn collect_pending(&self) -> Result<()> {
        let mut s = self
            .repository
            .0
            .prepare("SELECT blob_id FROM blob_cleanup")?;
        let ids = s
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        drop(s);
        for id in ids {
            self.blobs
                .remove(Uuid::parse_str(&id).map_err(|_| DATABASE)?)?;
            self.repository
                .0
                .execute("DELETE FROM blob_cleanup WHERE blob_id=?1", [id])?;
        }
        Ok(())
    }
    pub fn import(
        &mut self,
        bytes: Option<&[u8]>,
        meta: Metadata,
        target: Option<&str>,
    ) -> Result<Imported> {
        self.import_organized(bytes, meta, target, Placement::default())
    }
    pub fn import_organized(
        &mut self,
        bytes: Option<&[u8]>,
        meta: Metadata,
        target: Option<&str>,
        placement: Placement,
    ) -> Result<Imported> {
        let db = &self.repository.0;
        let tags = validate_placement(db, &placement)?;
        let mut target = target.map(str::to_owned);
        if let Some(value) = &meta.identifier {
            target = db
                .query_row(
                    "SELECT document_id FROM identifiers WHERE value=?1",
                    [value],
                    |r| r.get(0),
                )
                .optional()?
                .or(target);
        }
        if let Some(id) = &target {
            if !db.query_row(
                "SELECT EXISTS(SELECT 1 FROM documents WHERE id=?1)",
                [id],
                |r| r.get::<_, bool>(0),
            )? {
                return Err(INVALID);
            }
        }
        let hash = bytes
            .map(|b| {
                validate(b)?;
                Ok::<_, super::Fault>(hex::encode(Sha256::digest(b)))
            })
            .transpose()?;
        let duplicate: Option<String> = match &hash {
            Some(h) => db
                .query_row(
                    "SELECT document_id FROM document_sources WHERE sha256=?1",
                    [h],
                    |r| r.get(0),
                )
                .optional()?,
            None => None,
        };
        let id = duplicate
            .clone()
            .or_else(|| target.clone())
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        let has_pdf = |id: &str| {
            db.query_row(
                "SELECT EXISTS(SELECT 1 FROM document_sources WHERE document_id=?1)",
                [id],
                |r| r.get::<_, bool>(0),
            )
        };
        if let Some(t) = &target {
            if bytes.is_some() && duplicate.as_ref() != Some(t) && has_pdf(t)? {
                return Err(fault("HAS_PDF", "此条目已有另一个 PDF，请单独导入新版本"));
            }
        }
        let mut staged = None;
        if let (Some(b), None) = (bytes, &duplicate) {
            let blob = Uuid::new_v4();
            db.execute("INSERT INTO blob_cleanup VALUES(?1)", [blob.to_string()])?;
            self.blobs.put_as(blob, b, b.len() as u64)?;
            staged = Some(blob.to_string());
        }
        let tx = self.repository.0.transaction()?;
        tx.execute(
            "INSERT OR IGNORE INTO documents(id,title,authors,warning,folder_id,publication_year) VALUES(?1,?2,?3,?4,?5,?6)",
            params![id, meta.title, meta.authors, meta.warning,placement.folder_id,meta.year],
        )?;
        if let Some(t) = target.as_deref().filter(|t| *t != id) {
            tx.execute("INSERT OR IGNORE INTO document_tags SELECT ?1,tag FROM document_tags WHERE document_id=?2",params![id,t])?;
            tx.execute("UPDATE documents SET title=(SELECT title FROM documents WHERE id=?2), authors=(SELECT authors FROM documents WHERE id=?2), folder_id=COALESCE(folder_id,(SELECT folder_id FROM documents WHERE id=?2)),publication_year=COALESCE(publication_year,(SELECT publication_year FROM documents WHERE id=?2)) WHERE id=?1",params![id,t])?;
            for table in ["identifiers", "vocabulary_sources"] {
                tx.execute(
                    &format!("UPDATE {table} SET document_id=?1 WHERE document_id=?2"),
                    params![id, t],
                )?;
            }
            tx.execute("DELETE FROM documents WHERE id=?1", [t])?;
        }
        if let Some(blob) = staged {
            tx.execute("INSERT INTO document_sources(id,document_id,blob_id,sha256,byte_len) VALUES(?1,?2,?3,?4,?5)",params![Uuid::new_v4().to_string(),id,blob,hash,bytes.unwrap().len()])?;
            tx.execute("DELETE FROM blob_cleanup WHERE blob_id=?1", [blob])?;
            tx.execute("UPDATE documents SET pages=?2,warning=?3,authors=CASE WHEN authors='' THEN ?4 ELSE authors END WHERE id=?1",params![id,meta.pages,meta.warning,meta.authors])?;
        }
        if !meta.html_text.is_empty() {
            tx.execute("DELETE FROM html_paragraphs WHERE document_id=?1", [&id])?;
            let mut ins = tx.prepare("INSERT INTO html_paragraphs VALUES(?1,?2,?3)")?;
            for (idx, text) in meta.html_text.iter().enumerate() {
                ins.execute(params![id, idx, text])?;
            }
        }
        if let Some(key) = meta.identifier {
            tx.execute("INSERT INTO identifiers VALUES(?1,?2,?3) ON CONFLICT(value) DO UPDATE SET html_available=excluded.html_available",params![key,id,meta.html])?;
        }
        if let Some(year) = meta.year {
            tx.execute(
                "UPDATE documents SET publication_year=COALESCE(publication_year,?2) WHERE id=?1",
                params![id, year],
            )?;
        }
        for tag in tags {
            add_tag(&tx, &id, &tag)?;
        }
        refresh_search(&tx, &id)?;
        tx.commit()?;
        Ok(Imported {
            id,
            duplicate: duplicate.is_some() || (bytes.is_none() && target.is_some()),
        })
    }
    pub fn set_tags(&mut self, id: &str, tags: Vec<String>) -> Result<()> {
        if tags.len() > 20
            || tags.iter().any(|s| {
                s.trim().is_empty() || s.chars().count() > 40 || s.chars().any(char::is_control)
            })
        {
            return Err(INVALID);
        }
        let tx = self.repository.0.transaction()?;
        require(&tx, id)?;
        tx.execute("DELETE FROM document_tags WHERE document_id=?1", [id])?;
        for tag in tags {
            tx.execute(
                "INSERT OR IGNORE INTO document_tags VALUES(?1,?2)",
                params![id, tag.trim()],
            )?;
        }
        refresh_search(&tx, id)?;
        tx.commit()?;
        Ok(())
    }
    pub fn delete(&mut self, id: &str, keep: bool) -> Result<()> {
        let tx = self.repository.0.transaction()?;
        require(&tx, id)?;
        if !keep {
            tx.execute("DELETE FROM vocabulary WHERE id IN (SELECT vocabulary_id FROM vocabulary_sources WHERE document_id=?1) AND NOT EXISTS(SELECT 1 FROM vocabulary_sources v WHERE v.vocabulary_id=vocabulary.id AND v.document_id IS NOT ?1)",[id])?;
            tx.execute("DELETE FROM vocabulary_sources WHERE document_id=?1", [id])?;
        }
        tx.execute(
            "INSERT INTO blob_cleanup SELECT blob_id FROM document_sources WHERE document_id=?1",
            [id],
        )?;
        tx.execute("DELETE FROM documents WHERE id=?1", [id])?;
        tx.commit()?;
        self.collect_pending()
    }
    pub fn words(&self) -> Result<Vec<WordSource>> {
        let mut s=self.repository.0.prepare("SELECT word,quote,document_id IS NOT NULL FROM vocabulary JOIN vocabulary_sources ON vocabulary.id=vocabulary_id ORDER BY word")?;
        let rows = s.query_map([], |r| {
            Ok(WordSource {
                word: r.get(0)?,
                quote: r.get(1)?,
                available: r.get(2)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
    pub fn read_pdf(&self, id: &str, start: u64, count: usize) -> Result<Vec<u8>> {
        let blob: String = self
            .repository
            .0
            .query_row(
                "SELECT blob_id FROM document_sources WHERE document_id=?1",
                [id],
                |r| r.get(0),
            )
            .optional()?
            .ok_or(INVALID)?;
        self.blobs
            .read_range(Uuid::parse_str(&blob).map_err(|_| DATABASE)?, start, count)
    }
}
fn require(tx: &Transaction<'_>, id: &str) -> Result<()> {
    if tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM documents WHERE id=?1)",
        [id],
        |r| r.get::<_, bool>(0),
    )? {
        Ok(())
    } else {
        Err(INVALID)
    }
}
