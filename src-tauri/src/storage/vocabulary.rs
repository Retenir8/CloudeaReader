use super::{
    ir::{Anchor, Selection},
    library::INVALID,
    Result, Store, DATABASE,
};
use crate::dictionary::normalize;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Serialize, Deserialize)]
pub struct WordDetails {
    pub mastery: u8,
    pub tags: Vec<String>,
    pub note: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WordEntry {
    id: String,
    word: String,
    details: WordDetails,
    sources: Vec<WordOccurrence>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WordOccurrence {
    title: Option<String>,
    quote: String,
    anchor: Option<Anchor>,
}

impl Store {
    pub fn bookmark(
        &mut self,
        document: &str,
        selection: &Selection,
        lemma: Option<&str>,
    ) -> Result<()> {
        let word = normalize(lemma.unwrap_or(&selection.quote)).ok_or(INVALID)?;
        let anchor = self.selection_anchor(document, selection)?;
        let quote = if anchor.block_id.is_empty() {
            anchor.quote.clone()
        } else {
            let block = self.block(document, &anchor.block_id)?;
            block
                .sentences
                .iter()
                .find(|(start, end)| *start <= anchor.start_offset && *end >= anchor.end_offset)
                .map_or_else(
                    || anchor.quote.clone(),
                    |(start, end)| {
                        block
                            .text
                            .chars()
                            .skip(*start as usize)
                            .take((end - start) as usize)
                            .collect()
                    },
                )
        };
        let payload = serde_json::to_string(&anchor).map_err(|_| DATABASE)?;
        let tx = self.repository.0.transaction()?;
        let id: Option<String> = tx
            .query_row(
                "SELECT id FROM vocabulary WHERE word=?1 ORDER BY id LIMIT 1",
                [&word],
                |r| r.get(0),
            )
            .optional()?;
        let id = match id {
            Some(id) => id,
            None => {
                let id = Uuid::new_v4().to_string();
                tx.execute(
                    "INSERT INTO vocabulary(id,word) VALUES(?1,?2)",
                    params![id, word],
                )?;
                id
            }
        };
        tx.execute(
            "INSERT INTO vocabulary_sources(id,vocabulary_id,document_id,quote,anchor)
             SELECT ?1,?2,?3,?4,?5 WHERE NOT EXISTS(SELECT 1 FROM vocabulary_sources WHERE vocabulary_id=?2 AND document_id=?3 AND anchor=?5)",
            params![Uuid::new_v4().to_string(), id, document, quote, payload]
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn word_book(&self) -> Result<Vec<WordEntry>> {
        let db = &self.repository.0;
        let mut list =
            db.prepare("SELECT id,word,mastery,tags,note FROM vocabulary ORDER BY word,id")?;
        let rows = list.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get::<_, String>(3)?,
                r.get(4)?,
            ))
        })?;
        let mut occurrences = db.prepare(
            "SELECT documents.title,quote,CASE WHEN document_id IS NOT NULL THEN anchor END
             FROM vocabulary_sources LEFT JOIN documents ON documents.id=vocabulary_sources.document_id WHERE vocabulary_id=?1 ORDER BY vocabulary_sources.rowid"
        )?;
        rows.map(|row| {
            let (id, word, mastery, tags, note) = row?;
            let sources = occurrences
                .query_map([&id], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get::<_, Option<String>>(2)?))
                })?
                .map(|row| {
                    let (title, quote, payload) = row?;
                    let anchor = payload
                        .map(|a| serde_json::from_str(&a))
                        .transpose()
                        .map_err(|_| DATABASE)?;
                    Ok(WordOccurrence {
                        title,
                        quote,
                        anchor,
                    })
                })
                .collect::<Result<Vec<_>>>()?;
            let tags = serde_json::from_str(&tags).map_err(|_| DATABASE)?;
            Ok(WordEntry {
                id,
                word,
                details: WordDetails {
                    mastery,
                    tags,
                    note,
                },
                sources,
            })
        })
        .collect()
    }

    pub fn edit_word(&mut self, id: &str, mut details: WordDetails) -> Result<()> {
        if details.mastery > 2 || details.tags.len() > 20 || details.note.chars().count() > 2000 {
            return Err(INVALID);
        }
        for tag in &mut details.tags {
            *tag = tag.trim().to_string();
            if tag.chars().count() > 32 {
                return Err(INVALID);
            }
        }
        details.tags.retain(|t| !t.is_empty());
        details.tags.sort();
        details.tags.dedup();
        let tags = serde_json::to_string(&details.tags).map_err(|_| DATABASE)?;
        if self.repository.0.execute(
            "UPDATE vocabulary SET mastery=?2,tags=?3,note=?4 WHERE id=?1",
            params![id, details.mastery, tags, details.note],
        )? != 1
        {
            return Err(INVALID);
        }
        Ok(())
    }

    pub fn delete_word(&mut self, id: &str) -> Result<()> {
        self.repository
            .0
            .execute("DELETE FROM vocabulary WHERE id=?1", [id])?;
        Ok(())
    }
}
