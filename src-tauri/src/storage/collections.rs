use super::{
    fault,
    library::{Paper, PAPER_COLUMNS},
    Result, Store,
};
use rusqlite::{named_params, params, Connection, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

const INVALID: super::Fault = fault("INVALID_COLLECTION", "分类、名称或文献无效");
const DUPLICATE: super::Fault = fault("COLLECTION_NAME_EXISTS", "相同位置已存在这个名称");
const CYCLE: super::Fault = fault("FOLDER_CYCLE", "文件夹不能移动到自己的子目录");

pub(super) const SCOPE: &str = "WITH RECURSIVE tree(id) AS (
    SELECT id FROM folders WHERE id=:scope
    UNION SELECT f.id FROM folders f JOIN tree ON f.parent_id=tree.id
), scope AS (
    SELECT id FROM documents WHERE :scope='all' OR (:scope='unfiled' AND folder_id IS NULL)
      OR folder_id IN (SELECT id FROM tree)
)";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    id: String,
    parent_id: Option<String>,
    name: String,
    count: u64,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tag {
    id: String,
    name: String,
    color: Option<String>,
    count: u64,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sidebar {
    folders: Vec<Folder>,
    tags: Vec<Tag>,
    total: u64,
    unfiled: u64,
    collapsed: Vec<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Query {
    scope: String,
    tag_ids: Vec<String>,
    search: String,
    sort: String,
    offset: u32,
}
#[derive(Serialize)]
pub struct LibraryPage {
    papers: Vec<Paper>,
    total: u64,
}
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Placement {
    pub folder_id: Option<String>,
    pub tag_ids: Vec<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Organize {
    ids: Vec<String>,
    move_folder: bool,
    folder_id: Option<String>,
    add_tags: Vec<String>,
    remove_tags: Vec<String>,
}

fn name(text: &str) -> Result<&str> {
    let text = text.trim();
    if text.is_empty() || text.chars().count() > 40 || text.chars().any(char::is_control) {
        return Err(INVALID);
    }
    Ok(text)
}
fn require_folder(db: &Connection, parent: Option<&str>) -> Result<()> {
    if let Some(id) = parent {
        if !db.query_row(
            "SELECT EXISTS(SELECT 1 FROM folders WHERE id=?1)",
            [id],
            |r| r.get::<_, bool>(0),
        )? {
            return Err(INVALID);
        }
    }
    Ok(())
}
fn scope(db: &Connection, id: &str) -> Result<()> {
    if matches!(id, "all" | "unfiled") {
        Ok(())
    } else {
        require_folder(db, Some(id))
    }
}
fn tag_names(db: &Connection, ids: &[String]) -> Result<Vec<String>> {
    if ids.len() > 50 {
        return Err(INVALID);
    }
    ids.iter()
        .map(|id| {
            db.query_row("SELECT name FROM library_tags WHERE id=?1", [id], |r| {
                r.get(0)
            })
            .optional()?
            .ok_or(INVALID)
        })
        .collect()
}
pub(super) fn validate_placement(db: &Connection, placement: &Placement) -> Result<Vec<String>> {
    require_folder(db, placement.folder_id.as_deref())?;
    tag_names(db, &placement.tag_ids)
}
pub(super) fn refresh_search(db: &Connection, id: &str) -> Result<()> {
    db.execute("DELETE FROM library_search WHERE document_id=?1", [id])?;
    db.execute(
        "INSERT INTO library_search SELECT id,text FROM library_search_source WHERE id=?1",
        [id],
    )?;
    super::search::update_metadata(db, id)
}
pub(super) fn add_tag(db: &Connection, doc: &str, tag: &str) -> Result<()> {
    db.execute(
        "INSERT OR IGNORE INTO document_tags VALUES(?1,?2)",
        params![doc, tag],
    )?;
    Ok(())
}
fn require_name(
    db: &Connection,
    table: &str,
    label: &str,
    excluded_id: &str,
    parent: Option<&str>,
) -> Result<()> {
    let matched: bool = if table == "folders" {
        db.query_row("SELECT EXISTS(SELECT 1 FROM folders WHERE name=?1 COLLATE NOCASE AND id<>?2 AND parent_id IS ?3)",
            params![label,excluded_id,parent], |r| r.get(0))?
    } else {
        db.query_row(
            "SELECT EXISTS(SELECT 1 FROM library_tags WHERE name=?1 COLLATE NOCASE AND id<>?2)",
            params![label, excluded_id],
            |r| r.get(0),
        )?
    };
    if matched {
        Err(DUPLICATE)
    } else {
        Ok(())
    }
}
fn tagged_documents(tx: &Transaction, label: &str) -> Result<Vec<String>> {
    let mut query = tx.prepare("SELECT document_id FROM document_tags WHERE tag=?1")?;
    let rows = query.query_map([label], |r| r.get(0))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

impl Store {
    pub fn library_sidebar(&self, folder: &str) -> Result<Sidebar> {
        let db = &self.repository.0;
        scope(db, folder)?;
        let mut folders = db.prepare(
            "WITH RECURSIVE family(root,child) AS (
            SELECT id,id FROM folders UNION
            SELECT family.root,f.id FROM family JOIN folders f ON f.parent_id=family.child
        ) SELECT f.id,f.parent_id,f.name,(SELECT COUNT(*) FROM documents d JOIN family
            ON family.child=d.folder_id WHERE family.root=f.id)
            FROM folders f ORDER BY f.sort_order,f.name COLLATE NOCASE,f.id",
        )?;
        let rows = folders.query_map([], |r| {
            Ok(Folder {
                id: r.get(0)?,
                parent_id: r.get(1)?,
                name: r.get(2)?,
                count: r.get(3)?,
            })
        })?;
        let folders = rows.collect::<rusqlite::Result<_>>()?;
        let mut tags=db.prepare(&format!("{SCOPE}
            SELECT t.id,t.name,t.color,(SELECT COUNT(*) FROM document_tags dt JOIN scope ON scope.id=dt.document_id
            WHERE dt.tag=t.name) FROM library_tags t ORDER BY t.name COLLATE NOCASE,t.id"))?;
        let rows = tags.query_map(named_params! {":scope":folder}, |r| {
            Ok(Tag {
                id: r.get(0)?,
                name: r.get(1)?,
                color: r.get(2)?,
                count: r.get(3)?,
            })
        })?;
        let tags = rows.collect::<rusqlite::Result<_>>()?;
        let (total, unfiled) = db.query_row(
            "SELECT COUNT(*),COUNT(*) FILTER(WHERE folder_id IS NULL) FROM documents",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        Ok(Sidebar {
            folders,
            tags,
            total,
            unfiled,
            collapsed: self
                .repository
                .setting("collapsed_folders")?
                .unwrap_or_default(),
        })
    }
    pub fn set_collapsed_folders(&self, ids: Vec<String>) -> Result<()> {
        if ids.len() > 2000 || ids.iter().any(|id| id.len() > 40) {
            return Err(INVALID);
        }
        self.repository.set_setting("collapsed_folders", &ids)
    }
    pub fn query_library(&self, query: Query) -> Result<LibraryPage> {
        let db = &self.repository.0;
        scope(db, &query.scope)?;
        if query.search.chars().count() > 200 || query.tag_ids.len() > 50 {
            return Err(INVALID);
        }
        let search = query.search.trim();
        let phrase = format!("\"{}\"", search.replace('"', "\"\""));
        let tag_ids = serde_json::to_string(&query.tag_ids).map_err(|_| INVALID)?;
        let order = match query.sort.as_str() {
            "title" => "d.title COLLATE NOCASE ASC,d.rowid DESC",
            "oldest" => "d.created_at ASC,d.rowid ASC",
            "recent" => "d.created_at DESC,d.rowid DESC",
            _ => return Err(INVALID),
        };
        let filter=format!("{SCOPE}, filtered AS (
            SELECT ds.id FROM scope ds WHERE (:search='' OR ds.id IN (
                SELECT document_id FROM library_search WHERE library_search MATCH :phrase AND :trigram
                UNION ALL SELECT document_id FROM library_search WHERE NOT :trigram AND instr(lower(text),lower(:search))>0
            )) AND NOT EXISTS (
                SELECT 1 FROM json_each(:tags) selected WHERE NOT EXISTS (
                    SELECT 1 FROM document_tags dt JOIN library_tags t ON t.name=dt.tag
                    WHERE dt.document_id=ds.id AND t.id=selected.value
                )
            )
        )");
        let trigram = search.chars().count() >= 3;
        let total=db.query_row(&format!("{filter} SELECT COUNT(*) FROM filtered"),named_params!{
            ":scope":query.scope, ":search":search, ":phrase":phrase, ":tags":tag_ids, ":trigram":trigram
        },|r|r.get(0))?;
        let mut stmt=db.prepare(&format!("{filter} SELECT {PAPER_COLUMNS} FROM documents d
            LEFT JOIN document_sources s ON s.document_id=d.id JOIN filtered f ON f.id=d.id ORDER BY {order} LIMIT 60 OFFSET :offset"))?;
        let rows=stmt.query_map(named_params!{
            ":scope":query.scope, ":search":search, ":phrase":phrase, ":tags":tag_ids, ":trigram":trigram, ":offset":query.offset,
        },Paper::from_row)?;
        Ok(LibraryPage {
            papers: rows.collect::<rusqlite::Result<_>>()?,
            total,
        })
    }
    pub fn save_folder(
        &mut self,
        id: Option<String>,
        label: String,
        parent: Option<String>,
    ) -> Result<String> {
        let label = name(&label)?;
        let tx = self.repository.0.transaction()?;
        require_folder(&tx, parent.as_deref())?;
        require_name(
            &tx,
            "folders",
            label,
            id.as_deref().unwrap_or(""),
            parent.as_deref(),
        )?;
        let id = if let Some(id) = id {
            require_folder(&tx, Some(&id))?;
            if tx.query_row(
                "WITH RECURSIVE tree(id) AS (
                SELECT ?1 UNION SELECT f.id FROM folders f JOIN tree ON f.parent_id=tree.id
            ) SELECT EXISTS(SELECT 1 FROM tree WHERE id=?2)",
                params![id, parent],
                |r| r.get::<_, bool>(0),
            )? {
                return Err(CYCLE);
            }
            tx.execute(
                "UPDATE folders SET parent_id=?2,name=?3,updated_at=CURRENT_TIMESTAMP WHERE id=?1",
                params![id, parent, label],
            )?;
            id
        } else {
            let id = Uuid::new_v4().to_string();
            tx.execute(
                "INSERT INTO folders(id,parent_id,name) VALUES(?1,?2,?3)",
                params![id, parent, label],
            )?;
            id
        };
        tx.commit()?;
        Ok(id)
    }
    pub fn delete_folder(&mut self, id: &str) -> Result<Option<String>> {
        let tx = self.repository.0.transaction()?;
        let parent: Option<String> = tx
            .query_row("SELECT parent_id FROM folders WHERE id=?1", [id], |r| {
                r.get(0)
            })
            .optional()?
            .ok_or(INVALID)?;
        let mut children =
            tx.prepare("SELECT id,name FROM folders WHERE parent_id=?1 ORDER BY name,id")?;
        let rows = children.query_map([id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })?;
        let rows = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        drop(children);
        tx.execute(
            "UPDATE documents SET folder_id=?2 WHERE folder_id=?1",
            params![id, parent],
        )?;
        // Allocate unique names on promotion, including a child with the same name as the folder being removed.
        for (child, original) in rows {
            let mut label = original.clone();
            let mut suffix = 2;
            while require_name(&tx, "folders", &label, &child, parent.as_deref()) == Err(DUPLICATE)
            {
                let tail = format!(" ({suffix})");
                label = original.chars().take(40 - tail.len()).collect::<String>() + &tail;
                suffix += 1;
            }
            tx.execute(
                "UPDATE folders SET parent_id=?2,name=?3,updated_at=CURRENT_TIMESTAMP WHERE id=?1",
                params![child, parent, label],
            )?;
        }
        tx.execute("DELETE FROM folders WHERE id=?1", [id])?;
        tx.commit()?;
        Ok(parent)
    }
    pub fn save_library_tag(
        &mut self,
        id: Option<String>,
        label: String,
        color: Option<String>,
    ) -> Result<String> {
        let label = name(&label)?;
        if color
            .as_deref()
            .is_some_and(|c| !matches!(c, "amber" | "sage" | "mistBlue" | "rose"))
        {
            return Err(INVALID);
        }
        let tx = self.repository.0.transaction()?;
        require_name(&tx, "tags", label, id.as_deref().unwrap_or(""), None)?;
        let id = if let Some(id) = id {
            let previous: String = tx
                .query_row("SELECT name FROM library_tags WHERE id=?1", [&id], |r| {
                    r.get(0)
                })
                .optional()?
                .ok_or(INVALID)?;
            let documents = tagged_documents(&tx, &previous)?;
            tx.execute(
                "UPDATE library_tags SET name=?2,color=?3 WHERE id=?1",
                params![id, label, color],
            )?;
            tx.execute(
                "UPDATE document_tags SET tag=?2 WHERE tag=?1",
                params![previous, label],
            )?;
            for doc in documents {
                refresh_search(&tx, &doc)?;
            }
            id
        } else {
            let id = Uuid::new_v4().to_string();
            tx.execute(
                "INSERT INTO library_tags VALUES(?1,?2,?3)",
                params![id, label, color],
            )?;
            id
        };
        tx.commit()?;
        Ok(id)
    }
    pub fn delete_library_tag(&mut self, id: &str) -> Result<()> {
        let tx = self.repository.0.transaction()?;
        let label: String = tx
            .query_row("SELECT name FROM library_tags WHERE id=?1", [id], |r| {
                r.get(0)
            })
            .optional()?
            .ok_or(INVALID)?;
        let documents = tagged_documents(&tx, &label)?;
        tx.execute("DELETE FROM document_tags WHERE tag=?1", [label])?;
        tx.execute("DELETE FROM library_tags WHERE id=?1", [id])?;
        for doc in documents {
            refresh_search(&tx, &doc)?;
        }
        tx.commit()?;
        Ok(())
    }
    pub fn organize_documents(&mut self, request: Organize) -> Result<()> {
        if request.ids.is_empty() || request.ids.len() > 240 {
            return Err(INVALID);
        }
        let tx = self.repository.0.transaction()?;
        if request.move_folder {
            require_folder(&tx, request.folder_id.as_deref())?;
        }
        let add = tag_names(&tx, &request.add_tags)?;
        let remove = tag_names(&tx, &request.remove_tags)?;
        for id in request.ids {
            if !tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM documents WHERE id=?1)",
                [&id],
                |r| r.get::<_, bool>(0),
            )? {
                return Err(INVALID);
            }
            if request.move_folder {
                tx.execute(
                    "UPDATE documents SET folder_id=?2 WHERE id=?1",
                    params![id, request.folder_id],
                )?;
            }
            for label in &remove {
                tx.execute(
                    "DELETE FROM document_tags WHERE document_id=?1 AND tag=?2",
                    params![id, label],
                )?;
            }
            for label in &add {
                add_tag(&tx, &id, label)?;
            }
            refresh_search(&tx, &id)?;
        }
        tx.commit()?;
        Ok(())
    }
}
