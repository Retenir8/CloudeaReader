use super::{
    collections::SCOPE,
    fault,
    ir::{Anchor, REVISION},
    library::{Paper, PAPER_COLUMNS},
    Result, Store, DATABASE,
};
use crate::parser::Block;
use icu_normalizer::ComposingNormalizerBorrowed;
use rusqlite::{
    functions::FunctionFlags, named_params, params, Connection, OptionalExtension, Transaction,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
use unicode_segmentation::UnicodeSegmentation;

const VERSION: u32 = 1;
const INVALID: super::Fault = fault("INVALID_SEARCH", "检索条件无效");
const BODY_LIMIT: usize = 500;

#[derive(Default)]
struct SearchText {
    value: String,
    // Byte start of each normalized character, followed by its original scalar range.
    source: Vec<(usize, u32, u32)>,
}

fn normalized(
    text: &str,
    lines: &[(u32, crate::parser::Rect)],
    case_sensitive: bool,
) -> SearchText {
    let normalizer = ComposingNormalizerBorrowed::new_nfkc();
    let starts: HashSet<_> = lines.iter().skip(1).map(|line| line.0).collect();
    let mut result = SearchText::default();
    let mut offset = 0;
    let mut pending_space = None;
    let mut wrapped = false;
    for (byte, cluster) in text.grapheme_indices(true) {
        let start = offset;
        offset += cluster.chars().count() as u32;
        if cluster == "\u{ad}" {
            continue;
        }
        if cluster == "-" {
            let tail = &text[byte + 1..];
            let after = tail.trim_start_matches(char::is_whitespace);
            let first = offset + (tail.len() - after.len()) as u32;
            if (starts.contains(&first) || tail.starts_with(['\r', '\n']))
                && result.value.ends_with(char::is_alphabetic)
                && after.starts_with(char::is_alphabetic)
            {
                wrapped = true;
                continue;
            }
        }
        for ch in normalizer.normalize(cluster).chars() {
            if ch.is_whitespace() {
                if !wrapped && !result.value.is_empty() {
                    let (space_start, _) = pending_space.unwrap_or((start, offset));
                    pending_space = Some((space_start, offset));
                }
                continue;
            }
            wrapped = false;
            if let Some((space_start, space_end)) = pending_space.take() {
                result
                    .source
                    .push((result.value.len(), space_start, space_end));
                result.value.push(' ');
            }
            let folded = if case_sensitive {
                ch.to_string()
            } else {
                match ch {
                    'ß' | 'ẞ' => "ss".into(),
                    'ς' | 'Σ' => "σ".into(),
                    _ => ch.to_lowercase().collect(),
                }
            };
            for ch in folded.chars() {
                result.source.push((result.value.len(), start, offset));
                result.value.push(ch);
            }
        }
    }
    result
}

impl SearchText {
    fn ranges<'a>(&'a self, term: &'a str, whole: bool) -> impl Iterator<Item = (u32, u32)> + 'a {
        // The regular word boundary at either edge follows Unicode word rules.
        let edges: HashSet<_> = if whole {
            self.value
                .split_word_bound_indices()
                .map(|(p, _)| p)
                .chain([self.value.len()])
                .collect()
        } else {
            HashSet::new()
        };
        self.value
            .match_indices(term)
            .map(|(start, hit)| (start, start + hit.len()))
            .filter(move |(start, end)| !whole || (edges.contains(start) && edges.contains(end)))
            .filter_map(|(start, end)| {
                let a = self.source.partition_point(|(byte, _, _)| *byte < start);
                let b = self.source.partition_point(|(byte, _, _)| *byte < end);
                Some((self.source.get(a)?.1, self.source.get(b.checked_sub(1)?)?.2))
            })
    }
}

pub(super) fn register(db: &Connection) -> Result<()> {
    db.create_scalar_function(
        "cloudea_search_normalized",
        1,
        FunctionFlags::SQLITE_UTF8
            | FunctionFlags::SQLITE_DETERMINISTIC
            | FunctionFlags::SQLITE_INNOCUOUS,
        |context| Ok(normalized(context.get::<String>(0)?.as_str(), &[], false).value),
    )?;
    Ok(())
}

pub(super) fn update_metadata(db: &Connection, id: &str) -> Result<()> {
    db.execute(
        "DELETE FROM search_records WHERE document_id=?1 AND section='metadata'",
        [id],
    )?;
    db.execute("INSERT INTO search_records(document_id,section,item,normalized)
        SELECT id,'metadata','',cloudea_search_normalized(text) FROM library_search_source WHERE id=?1", [id])?;
    Ok(())
}

pub(super) fn index_block(
    tx: &Transaction<'_>,
    id: &str,
    ordinal: usize,
    block: &Block,
) -> Result<()> {
    let text = normalized(&block.text, &block.lines, false).value;
    if !text.is_empty() {
        tx.prepare_cached(
            "INSERT INTO search_records(document_id,section,item,ordinal,normalized)
            VALUES(?1,'body',?2,?3,?4)",
        )?
        .execute(params![id, block.id, ordinal, text])?;
    }
    Ok(())
}

pub(super) fn save_state(
    tx: &Transaction<'_>,
    id: &str,
    source: &str,
    blocks: &[Block],
) -> Result<()> {
    let pages: HashSet<_> = blocks
        .iter()
        .filter(|b| b.confidence >= 0.55)
        .map(|b| b.page_index)
        .collect();
    tx.execute("INSERT INTO search_state(document_id,source_id,revision,index_version,next_ordinal,covered_pages,ready)
                VALUES(?1,?2,?3,?4,?5,?6,1)", params![id, source, REVISION, VERSION, blocks.len(), pages.len()])?;
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Coverage {
    pub indexed: u32,
    pub partial: u32,
    pub no_text: u32,
    pub pending: u32,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Field {
    All,
    Metadata,
    Body,
    Note,
}

impl Field {
    fn name(self) -> &'static str {
        match self {
            Self::All => "all",
            Self::Metadata => "metadata",
            Self::Body => "body",
            Self::Note => "note",
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryQuery {
    folder_id: String,
    tag_ids: Vec<String>,
    query: String,
    field: Field,
    sort: String,
    offset: u32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Filter {
    folder_id: String,
    tag_ids: Vec<String>,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FindOptions {
    pub case_sensitive: bool,
    pub entire_word: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    section: String,
    text: String,
    start: u32,
    end: u32,
    anchor: Option<Anchor>,
    page_index: Option<u32>,
    confidence: Option<f32>,
}

#[derive(Serialize)]
pub struct LibraryResults {
    papers: Vec<Paper>,
    hits: BTreeMap<String, Vec<Hit>>,
    total: u64,
    coverage: Coverage,
}

#[derive(Serialize)]
pub struct DocumentResults {
    hits: Vec<Hit>,
    coverage: Coverage,
    truncated: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupQuery {
    pub id: String,
    pub query: String,
    pub field: Field,
    pub offset: u32,
}

#[derive(Serialize)]
pub struct GroupResults {
    hits: Vec<Hit>,
    more: bool,
}

const FILTERED: &str = ", scoped AS (
    SELECT ds.id FROM scope ds WHERE NOT EXISTS (
        SELECT 1 FROM json_each(:tags) selected WHERE NOT EXISTS (
            SELECT 1 FROM document_tags dt JOIN library_tags t ON t.name=dt.tag
            WHERE dt.document_id=ds.id AND t.id=selected.value)))";
const READY_SQL: &str = "ss.ready=1 AND ss.source_id=p.source_id AND ss.revision=:revision AND ss.index_version=:version";
const DETAILS: &str =
    "SELECT section,item FROM search_records WHERE document_id=?1 AND instr(normalized,?2)>0
    AND (?3='all' OR section=?3) AND (section<>'body' OR EXISTS(SELECT 1 FROM search_state ss
        WHERE ss.document_id=?1 AND ss.revision=?4 AND ss.index_version=?5))
    ORDER BY CASE section WHEN 'metadata' THEN 1 WHEN 'body' THEN 2 ELSE 3 END,ordinal,key";

fn q(text: &str) -> Result<String> {
    if text.contains('\0') || text.chars().count() > 200 {
        return Err(INVALID);
    }
    let text = normalized(text, &[], false).value;
    if text.is_empty() || text.chars().count() > 400 {
        return Err(INVALID);
    }
    Ok(text)
}

fn tags(scope: &str, tags: &[String]) -> Result<String> {
    if scope.len() > 40 || tags.len() > 50 || tags.iter().any(|tag| tag.len() > 40) {
        return Err(INVALID);
    }
    serde_json::to_string(tags).map_err(|_| INVALID)
}

fn phrase(term: &str) -> String {
    format!("\"{}\"", term.replace('"', "\"\""))
}

fn candidate_sql(term: &str) -> &'static str {
    if term.chars().count() >= 3 {
        "JOIN research_search ON research_search.rowid=r.key WHERE research_search MATCH :term"
    } else {
        "WHERE instr(r.normalized,:term)>0"
    }
}

fn fragment(text: &str, start: u32, end: u32) -> (String, u32, u32) {
    let before = start.saturating_sub(32);
    let mut excerpt = if before > 0 {
        String::from("…")
    } else {
        String::new()
    };
    let mut rest = text.chars().skip(before as usize);
    excerpt.extend(rest.by_ref().take((end - before + 58) as usize));
    if rest.next().is_some() {
        excerpt.push('…');
    }
    let pad = u32::from(before > 0);
    (excerpt, start - before + pad, end - before + pad)
}

impl Store {
    pub fn bounded_search<T>(
        &mut self,
        cancel: Arc<AtomicBool>,
        run: impl FnOnce(&Self) -> Result<T>,
    ) -> Result<T> {
        let deadline = Instant::now() + Duration::from_secs(8);
        let interrupted = cancel.clone();
        self.repository.0.progress_handler(
            1200,
            Some(move || interrupted.load(Ordering::Relaxed) || Instant::now() >= deadline),
        )?;
        let result = run(self);
        self.repository
            .0
            .progress_handler(0, None::<fn() -> bool>)?;
        if cancel.load(Ordering::Relaxed) {
            return Err(fault("CANCELLED", "检索已取消"));
        }
        if result.is_err() && Instant::now() >= deadline {
            return Err(fault("SEARCH_TIMEOUT", "检索超时，请缩小范围或补充关键词"));
        }
        result
    }

    pub fn filtered_search_coverage(&self, filter: Filter) -> Result<Coverage> {
        self.search_coverage(&filter.folder_id, &filter.tag_ids, None)
    }

    pub fn backfill_search(&mut self, id: &str) -> Result<bool> {
        let tx = self.repository.0.transaction()?;
        let Some((source, revision)) = tx
            .query_row(
                "SELECT source_id,revision FROM parsed_documents WHERE document_id=?1",
                [id],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()?
        else {
            return Err(INVALID);
        };
        let checkpoint = tx.query_row("SELECT next_ordinal,ready FROM search_state WHERE document_id=?1 AND source_id=?2 AND revision=?3 AND index_version=?4", params![id, source, revision, VERSION],
            |r| Ok((r.get::<_, usize>(0)?, r.get::<_, bool>(1)?))).optional()?;
        if checkpoint.is_some_and(|(_, ready)| ready) {
            return Ok(true);
        }
        if checkpoint.is_none() {
            tx.execute(
                "DELETE FROM search_records WHERE document_id=?1 AND section='body'",
                [id],
            )?;
            tx.execute("DELETE FROM search_state WHERE document_id=?1", [id])?;
            tx.execute("INSERT INTO search_state(document_id,source_id,revision,index_version) VALUES(?1,?2,?3,?4)", params![id, source, revision, VERSION])?;
        }
        let start = checkpoint.map_or(0, |(ordinal, _)| ordinal);
        let batch = {
            let mut stmt = tx.prepare("SELECT ordinal,payload FROM document_blocks WHERE document_id=?1 AND ordinal>=?2 ORDER BY ordinal LIMIT 192")?;
            let rows = stmt.query_map(params![id, start], |r| {
                Ok((r.get::<_, usize>(0)?, r.get::<_, String>(1)?))
            })?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        for (ordinal, payload) in &batch {
            index_block(
                &tx,
                id,
                *ordinal,
                &serde_json::from_str(payload).map_err(|_| DATABASE)?,
            )?;
        }
        let done = batch.len() < 192;
        let next = batch.last().map_or(start, |(ordinal, _)| ordinal + 1);
        tx.execute("UPDATE search_state SET next_ordinal=?2,ready=?3,covered_pages=CASE WHEN ?3 THEN (
            SELECT COUNT(DISTINCT page_index) FROM document_blocks WHERE document_id=?1 AND json_extract(payload,'$.confidence')>=0.55
        ) ELSE 0 END WHERE document_id=?1", params![id,next,done])?;
        tx.commit()?;
        Ok(done)
    }

    pub fn search_work(&self, filter: &Filter, after: &str) -> Result<Vec<String>> {
        let tags = tags(&filter.folder_id, &filter.tag_ids)?;
        let mut stmt = self.repository.0.prepare(&format!("{SCOPE}{FILTERED}
            SELECT d.id FROM scoped d JOIN document_sources src ON src.document_id=d.id
            LEFT JOIN parsed_documents p ON p.document_id=d.id LEFT JOIN search_state ss ON ss.document_id=d.id
            WHERE d.id>:after AND NOT COALESCE({READY_SQL},false) ORDER BY d.id LIMIT 32"))?;
        let rows = stmt.query_map(named_params! {":scope":filter.folder_id, ":tags":tags, ":after":after, ":revision":REVISION, ":version":VERSION}, |r|r.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn search_coverage(
        &self,
        folder: &str,
        selected: &[String],
        id: Option<&str>,
    ) -> Result<Coverage> {
        let tags = tags(folder, selected)?;
        Ok(self.repository.0.query_row(&format!("{SCOPE}{FILTERED}, state AS (
            SELECT COALESCE({READY_SQL},false) AS ready, ss.covered_pages AS covered, p.page_count AS pages
            FROM scoped d JOIN document_sources src ON src.document_id=d.id
              LEFT JOIN parsed_documents p ON p.document_id=d.id LEFT JOIN search_state ss ON ss.document_id=d.id
            WHERE (:id IS NULL OR d.id=:id))
            SELECT count(*) FILTER(WHERE ready AND covered=pages AND covered>0),
                count(*) FILTER(WHERE ready AND covered>0 AND covered<pages),
                count(*) FILTER(WHERE ready AND covered=0),count(*) FILTER(WHERE NOT ready) FROM state"),
            named_params!{":scope":folder, ":tags":tags, ":id":id, ":revision":REVISION, ":version":VERSION},
            |r| Ok(Coverage{indexed:r.get(0)?,partial:r.get(1)?,no_text:r.get(2)?,pending:r.get(3)?}))?)
    }

    pub fn search_library(
        &self,
        query: LibraryQuery,
        checkpoint: impl Fn() -> Result<()>,
    ) -> Result<LibraryResults> {
        let term = q(&query.query)?;
        let tags_arg = tags(&query.folder_id, &query.tag_ids)?;
        let field = query.field.name();
        let order = match query.sort.as_str() {
            "title" => "d.title COLLATE NOCASE ASC,d.rowid DESC",
            "oldest" => "d.created_at ASC,d.rowid ASC",
            "recent" => "d.created_at DESC,d.rowid DESC",
            _ => return Err(INVALID),
        };
        let candidate = candidate_sql(&term);
        let bound = if term.chars().count() >= 3 {
            phrase(&term)
        } else {
            term.clone()
        };
        let db = &self.repository.0;
        let filter = format!("{SCOPE}{FILTERED}, matching AS (
            SELECT DISTINCT r.document_id AS id FROM search_records r JOIN scoped ON scoped.id=r.document_id
            LEFT JOIN search_state ss ON ss.document_id=r.document_id
            {candidate} AND (:field='all' OR r.section=:field)
            AND (r.section<>'body' OR (ss.revision=:revision AND ss.index_version=:version)))");
        let args = named_params! {":scope":query.folder_id, ":tags":tags_arg, ":term":bound, ":field":field, ":revision":REVISION, ":version":VERSION};
        let total = db.query_row(
            &format!("{filter} SELECT COUNT(*) FROM matching"),
            args,
            |r| r.get(0),
        )?;
        let mut stmt = db.prepare(&format!("{filter} SELECT {PAPER_COLUMNS} FROM documents d LEFT JOIN document_sources s ON d.id=s.document_id
            JOIN matching m ON m.id=d.id ORDER BY {order} LIMIT 60 OFFSET :offset"))?;
        let rows = stmt.query_map(named_params!{":scope":query.folder_id, ":tags":tags_arg, ":term":bound, ":field":field, ":revision":REVISION, ":version":VERSION, ":offset":query.offset}, Paper::from_row)?;
        let papers = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        let mut hits = BTreeMap::new();
        let mut detail = db.prepare(DETAILS)?;
        for paper in &papers {
            checkpoint()?;
            let mut rows = detail.query(params![paper.id, term, field, REVISION, VERSION])?;
            let mut found = Vec::new();
            let mut displayed = HashSet::new();
            while let Some(row) = rows.next()? {
                let section: String = row.get(0)?;
                if !displayed.insert(section.clone()) {
                    continue;
                }
                let item: String = row.get(1)?;
                if let Some(hit) = self
                    .hits(
                        &paper.id,
                        &section,
                        &item,
                        &term,
                        &FindOptions::default(),
                        1,
                    )?
                    .pop()
                {
                    found.push(hit);
                }
                if field != "all" || displayed.len() == 3 {
                    break;
                }
            }
            hits.insert(paper.id.clone(), found);
        }
        let coverage = self.search_coverage(&query.folder_id, &query.tag_ids, None)?;
        Ok(LibraryResults {
            papers,
            hits,
            total,
            coverage,
        })
    }

    pub fn search_group(
        &self,
        query: GroupQuery,
        checkpoint: impl Fn() -> Result<()>,
    ) -> Result<GroupResults> {
        let term = q(&query.query)?;
        let mut detail = self
            .repository
            .0
            .prepare(&format!("{DETAILS} LIMIT 9 OFFSET ?6"))?;
        let mut rows = detail.query(params![
            query.id,
            term,
            query.field.name(),
            REVISION,
            VERSION,
            query.offset
        ])?;
        let mut hits = Vec::new();
        while let Some(row) = rows.next()? {
            checkpoint()?;
            if hits.len() == 8 {
                return Ok(GroupResults { hits, more: true });
            }
            let (section, item): (String, String) = (row.get(0)?, row.get(1)?);
            hits.extend(self.hits(
                &query.id,
                &section,
                &item,
                &term,
                &FindOptions::default(),
                1,
            )?);
        }
        Ok(GroupResults { hits, more: false })
    }

    pub fn search_document(
        &self,
        id: &str,
        raw: &str,
        options: FindOptions,
        checkpoint: impl Fn() -> Result<()>,
    ) -> Result<DocumentResults> {
        let term = q(raw)?;
        let candidate = candidate_sql(&term);
        let bound = if term.chars().count() >= 3 {
            phrase(&term)
        } else {
            term.clone()
        };
        let tested = if options.case_sensitive {
            normalized(raw, &[], true).value
        } else {
            term
        };
        let coverage = self.search_coverage("all", &[], Some(id))?;
        let db = &self.repository.0;
        let mut stmt=db.prepare(&format!("SELECT r.item FROM search_records r JOIN search_state ss ON ss.document_id=r.document_id
            JOIN document_blocks b ON b.document_id=r.document_id AND b.id=r.item
            {candidate} AND r.document_id=:id AND r.section='body' AND ss.revision=:revision AND ss.index_version=:version ORDER BY b.page_index,r.ordinal"))?;
        let mut rows = stmt.query(
            named_params! {":id":id, ":term":bound, ":revision":REVISION, ":version":VERSION},
        )?;
        let mut hits = Vec::new();
        while let Some(row) = rows.next()? {
            checkpoint()?;
            let item: String = row.get(0)?;
            hits.extend(self.hits(
                id,
                "body",
                &item,
                &tested,
                &options,
                BODY_LIMIT + 1 - hits.len(),
            )?);
            if hits.len() > BODY_LIMIT {
                break;
            }
        }
        let truncated = hits.len() > BODY_LIMIT;
        hits.truncate(BODY_LIMIT);
        Ok(DocumentResults {
            hits,
            coverage,
            truncated,
        })
    }

    fn hits(
        &self,
        id: &str,
        section: &str,
        item: &str,
        term: &str,
        options: &FindOptions,
        limit: usize,
    ) -> Result<Vec<Hit>> {
        let db = &self.repository.0;
        let mut note_anchor = None;
        let mut block = None;
        let text: String = match section {
            "body" => {
                let source = self.block(id, item)?;
                let text = source.text.clone();
                block = Some(source);
                text
            }
            "note" => {
                let (text,span):(String,Option<String>)=db.query_row("SELECT note,json_extract(spans,'$[0].anchor') FROM annotations WHERE document_id=?1 AND id=?2",params![id,item],|r| Ok((r.get(0)?,r.get(1)?)))?;
                note_anchor = span
                    .and_then(|payload| serde_json::from_str::<Anchor>(&payload).ok())
                    .and_then(|a| {
                        if a.document_id != id
                            || self.pdf_source(id, a.page_index).ok().as_ref() != Some(&a.source_id)
                        {
                            return None;
                        }
                        Some(self.resolve(&a).unwrap_or(a))
                    });
                text
            }
            "metadata" => db.query_row(
                "SELECT text FROM library_search_source WHERE id=?1",
                [id],
                |r| r.get(0),
            )?,
            _ => return Err(INVALID),
        };
        let lines = block.as_ref().map_or(&[][..], |b| b.lines.as_slice());
        let normalized = normalized(&text, lines, options.case_sensitive);
        normalized
            .ranges(term, options.entire_word)
            .take(limit)
            .map(|(start, end)| {
                let anchor = if let Some(b) = &block {
                    Some(self.anchor(id, &b.id, start, end)?)
                } else {
                    note_anchor.clone()
                };
                let (text, start, end) = fragment(&text, start, end);
                Ok(Hit {
                    section: section.into(),
                    text,
                    start,
                    end,
                    page_index: anchor.as_ref().map(|a| a.page_index),
                    anchor,
                    confidence: block.as_ref().map(|b| b.confidence),
                })
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compatibility_characters_and_wrapped_words_keep_original_offsets() {
        let body = "é ① ﬁlter 模型 co\u{ad}rpus inter-\nnational Straẞe";
        let indexed = normalized(body, &[], false);
        assert_eq!(
            indexed.value,
            "é 1 filter 模型 corpus international strasse"
        );
        let checked = |term: &str| {
            let (start, end) = indexed.ranges(term, true).next().unwrap();
            body.chars()
                .skip(start as usize)
                .take((end - start) as usize)
                .collect::<String>()
        };
        assert_eq!(checked("filter"), "ﬁlter");
        assert_eq!(checked("international"), "inter-\nnational");
        assert_eq!(checked("strasse"), "Straẞe");
        assert_eq!(normalized("e\u{301}", &[], false).value, "é");
        assert!(indexed.ranges("lter", true).next().is_none());
    }
}
