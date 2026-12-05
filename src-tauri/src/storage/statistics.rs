use super::{library::INVALID, Result, Store, DATABASE};
use crate::parser::Block;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    time::Instant,
};
use time::{Duration, OffsetDateTime};

const DEFAULT_IDLE: u32 = 120;
fn local_date() -> time::Date {
    OffsetDateTime::now_local()
        .unwrap_or_else(|_| OffsetDateTime::now_utc())
        .date()
}
#[derive(Default)]
pub struct Clock {
    previous: Option<(Instant, u32, bool)>,
}
impl Clock {
    pub fn tick(
        &mut self,
        now: Instant,
        page: u32,
        visible: bool,
        idle_ms: u64,
        timeout_ms: u64,
    ) -> Option<(u32, u64)> {
        let (previous, previous_page, was_active) =
            self.previous
                .replace((now, page, visible && idle_ms < timeout_ms))?;
        if !was_active || !visible {
            return None;
        }
        let elapsed = now
            .saturating_duration_since(previous)
            .as_millis()
            .min(7000) as u64;
        let eligible = elapsed.saturating_sub(idle_ms.saturating_sub(timeout_ms));
        (eligible > 0).then_some((previous_page, eligible))
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Day {
    day: String,
    active_ms: u64,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Statistics {
    days: Vec<Day>,
    active_ms: u64,
    documents: u64,
    words: u64,
    idle_seconds: u32,
    recent: Vec<RecentDocument>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RecentDocument {
    id: String,
    title: String,
    day: String,
    active_ms: u64,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Difficulty {
    score: u32,
    vocabulary: u32,
    syntax: u32,
    formula: u32,
    words: usize,
    minutes: u32,
    words_per_minute: f64,
    indexed_pages: usize,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadingDetail {
    visited_pages: usize,
    total_pages: u32,
    active_ms: u64,
    sections: Vec<Section>,
    difficulty: Option<Difficulty>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Section {
    title: String,
    page_index: u32,
    pages: u32,
    visited: usize,
}

impl Store {
    pub fn idle_seconds(&self) -> Result<u32> {
        Ok(self
            .repository
            .setting("reading_idle_seconds")?
            .unwrap_or(DEFAULT_IDLE))
    }

    pub fn change_idle_seconds(&self, seconds: u32) -> Result<()> {
        if !(30..=900).contains(&seconds) {
            return Err(INVALID);
        }
        self.repository
            .set_setting("reading_idle_seconds", &seconds)
    }

    pub fn record_reading(
        &mut self,
        session: &str,
        document: &str,
        page: u32,
        ms: u64,
    ) -> Result<()> {
        if ms == 0 || ms > 7000 {
            return Err(INVALID);
        }
        let date = local_date().to_string();
        let tx = self.repository.0.transaction()?;
        let pages: Option<u32> = tx
            .query_row("SELECT pages FROM documents WHERE id=?1", [document], |r| {
                r.get(0)
            })
            .optional()?
            .flatten();
        if pages.is_none_or(|n| page >= n) {
            return Err(INVALID);
        }
        tx.execute(
            "INSERT INTO reading_activity VALUES(?1,?2,?3,?4) ON CONFLICT(session_id,local_day)
            DO UPDATE SET active_ms=active_ms+excluded.active_ms",
            params![session, date, document, ms],
        )?;
        tx.execute(
            "INSERT INTO reading_pages VALUES(?1,?2,?3) ON CONFLICT(document_id,page_index)
            DO UPDATE SET active_ms=active_ms+excluded.active_ms",
            params![document, page, ms],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn statistics(&self) -> Result<Statistics> {
        let db = &self.repository.0;
        let (active_ms, documents) = db.query_row(
            "SELECT COALESCE(SUM(active_ms),0), COUNT(DISTINCT document_id) FROM reading_activity",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let words = db.query_row("SELECT COUNT(*) FROM vocabulary", [], |r| r.get(0))?;
        let today = local_date();
        let first = today - Duration::days(83);
        let mut rows=db.prepare("SELECT local_day,SUM(active_ms) FROM reading_activity WHERE local_day>=?1 GROUP BY local_day")?;
        let values = rows
            .query_map([first.to_string()], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, u64>(1)?))
            })?
            .collect::<rusqlite::Result<HashMap<_, _>>>()?;
        let days = (0..84)
            .map(|i| {
                let day = (first + Duration::days(i)).to_string();
                let active_ms = values.get(&day).copied().unwrap_or(0);
                Day { day, active_ms }
            })
            .collect();
        let mut recent = db.prepare(
            "SELECT d.id,d.title,MAX(a.local_day),SUM(a.active_ms)
             FROM reading_activity a JOIN documents d ON d.id=a.document_id
             GROUP BY d.id ORDER BY MAX(a.local_day) DESC,MAX(a.rowid) DESC LIMIT 8",
        )?;
        let recent = recent
            .query_map([], |r| {
                Ok(RecentDocument {
                    id: r.get(0)?,
                    title: r.get(1)?,
                    day: r.get(2)?,
                    active_ms: r.get(3)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        Ok(Statistics {
            days,
            active_ms,
            documents,
            words,
            idle_seconds: self.idle_seconds()?,
            recent,
        })
    }

    pub fn reading_detail(&self, id: &str, dictionary: &Path) -> Result<ReadingDetail> {
        let db = &self.repository.0;
        let total_pages = db
            .query_row("SELECT pages FROM documents WHERE id=?1", [id], |r| {
                r.get::<_, Option<u32>>(0)
            })?
            .ok_or(INVALID)?;
        let mut q =
            db.prepare("SELECT page_index,active_ms FROM reading_pages WHERE document_id=?1")?;
        let page_time = q
            .query_map([id], |r| Ok((r.get::<_, u32>(0)?, r.get::<_, u64>(1)?)))?
            .collect::<rusqlite::Result<HashMap<_, _>>>()?;
        let visited: HashSet<u32> = page_time
            .iter()
            .filter(|(_, ms)| **ms >= 3000)
            .map(|(page, _)| *page)
            .collect();
        let mut q = db
            .prepare("SELECT payload FROM document_blocks WHERE document_id=?1 ORDER BY ordinal")?;
        let blocks = q
            .query_map([id], |r| r.get::<_, String>(0))?
            .map(|r| serde_json::from_str::<Block>(&r?).map_err(|_| DATABASE))
            .collect::<Result<Vec<_>>>()?;
        let mut headings = Vec::new();
        let mut section_pages = HashSet::new();
        for b in &blocks {
            if b.kind == "heading" && b.confidence >= 0.55 && section_pages.insert(b.page_index) {
                headings.push((b.page_index, b.text.clone()));
            }
        }
        let sections = headings
            .iter()
            .enumerate()
            .map(|(i, (start, title))| {
                let end = headings
                    .get(i + 1)
                    .map_or(total_pages, |r| r.0)
                    .max(start + 1);
                Section {
                    title: title.clone(),
                    page_index: *start,
                    pages: end - start,
                    visited: (*start..end).filter(|p| visited.contains(p)).count(),
                }
            })
            .collect();
        let difficulty = self.difficulty(&blocks, &page_time, dictionary)?;
        if let Some(difficulty) = &difficulty {
            db.execute("INSERT INTO library_difficulty VALUES(?1,?2) ON CONFLICT(document_id) DO UPDATE SET score=excluded.score",params![id,difficulty.score])?;
        }
        Ok(ReadingDetail {
            visited_pages: visited.len(),
            total_pages,
            active_ms: page_time.values().sum(),
            sections,
            difficulty,
        })
    }

    fn difficulty(
        &self,
        blocks: &[Block],
        page_time: &HashMap<u32, u64>,
        dictionary: &Path,
    ) -> Result<Option<Difficulty>> {
        fn terms(text: &str) -> impl Iterator<Item = &str> {
            text.split(|c: char| !c.is_ascii_alphabetic() && c != '-')
                .filter(|word| word.len() > 1)
        }
        let mut all_words = 0;
        let mut formulae = 0;
        let mut sample = Vec::new();
        let mut sentences = 0;
        let mut long = 0;
        let mut clauses = 0;
        let mut sentence_words = 0;
        let mut page_words = HashMap::<u32, usize>::new();
        for block in blocks.iter().filter(|b| b.confidence >= 0.55) {
            if block.kind == "heading"
                && matches!(
                    block.text.trim().to_ascii_lowercase().as_str(),
                    "references" | "bibliography" | "works cited"
                )
            {
                break;
            }
            if block.kind == "equation" {
                formulae += 1;
            }
            if block.kind != "paragraph" {
                continue;
            }
            for word in terms(&block.text) {
                all_words += 1;
                *page_words.entry(block.page_index).or_default() += 1;
                if sample.len() < 2800 {
                    sample.push(word.to_ascii_lowercase());
                }
            }
            let input: Vec<char> = block.text.chars().collect();
            for (start, end) in &block.sentences {
                let Some(text) = input.get(*start as usize..*end as usize) else {
                    continue;
                };
                let sentence = text.iter().collect::<String>().to_ascii_lowercase();
                let count = terms(&sentence).count();
                if count > 3 {
                    sentences += 1;
                    sentence_words += count;
                    long += usize::from(count >= 26);
                    clauses += usize::from(terms(&sentence).any(|w| {
                        matches!(
                            w,
                            "although"
                                | "which"
                                | "whereas"
                                | "because"
                                | "while"
                                | "whose"
                                | "unless"
                        )
                    }));
                }
            }
        }
        if all_words < 40 {
            return Ok(None);
        }
        let dict = Connection::open_with_flags(dictionary, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let mut rank=dict.prepare("SELECT COALESCE(base.rank,word.rank) FROM definitions word LEFT JOIN definitions base ON word.lemma=base.word WHERE word.word=?1")?;
        let mut q = self
            .repository
            .0
            .prepare("SELECT word,MAX(mastery) FROM vocabulary GROUP BY word")?;
        let mastery = q
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, u8>(1)?)))?
            .collect::<rusqlite::Result<HashMap<_, _>>>()?;
        let mut cached = HashMap::new();
        let mut weighted = 0.;
        for term in &sample {
            let value = if let Some(v) = cached.get(term) {
                *v
            } else {
                let rank = rank
                    .query_row([term], |r| r.get::<_, u32>(0))
                    .optional()?
                    .unwrap_or(0);
                let rarity = if rank == 0 {
                    0.86
                } else {
                    (f64::from(rank).ln() / 50000_f64.ln() - 0.42).clamp(0., 0.58) / 0.58
                };
                let value = match mastery.get(term) {
                    Some(2) => 0.05,
                    Some(1) => rarity * 0.68,
                    Some(_) => (rarity + 0.08).min(1.),
                    None => rarity,
                };
                cached.insert(term, value);
                value
            };
            weighted += value;
        }
        let v = weighted / sample.len().max(1) as f64;
        let s = if sentences > 0 {
            let average = sentence_words as f64 / sentences as f64;
            0.4 * ((average - 8.) / 27.).clamp(0., 1.)
                + (0.35 * long as f64 + 0.25 * clauses as f64) / sentences as f64
        } else {
            0.
        };
        let m = (formulae as f64 * 75. / all_words as f64).min(1.);
        let (personal_words, personal_ms) = page_time
            .iter()
            .filter(|(_, ms)| **ms >= 20_000)
            .filter_map(|(page, ms)| page_words.get(page).map(|words| (*words, *ms)))
            .fold((0, 0), |(w, t), (words, ms)| (w + words, t + ms));
        let speed = if personal_words > 300 && personal_ms > 0 {
            (60000. * personal_words as f64 / personal_ms as f64).clamp(100., 350.)
        } else {
            210.
        };
        let score = 0.4 * v + 0.35 * s + 0.25 * m;
        Ok(Some(Difficulty {
            score: (100. * score).round() as u32,
            vocabulary: (100. * v).round() as u32,
            syntax: (100. * s).round() as u32,
            formula: (100. * m).round() as u32,
            words: all_words,
            minutes: ((all_words as f64 / speed) * (1. + 0.5 * score)).ceil() as u32,
            words_per_minute: speed.round(),
            indexed_pages: page_words.len(),
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;
    #[test]
    fn clock_ignores_background_and_counts_only_time_before_idle_threshold() {
        let mut clock = Clock::default();
        let t = Instant::now();
        assert_eq!(clock.tick(t, 0, true, 0, 30_000), None);
        assert_eq!(
            clock.tick(t + Duration::from_secs(5), 0, true, 5000, 30_000),
            Some((0, 5000))
        );
        assert_eq!(
            clock.tick(t + Duration::from_secs(10), 1, false, 5000, 30_000),
            None
        );
        assert_eq!(
            clock.tick(t + Duration::from_secs(15), 1, true, 28_000, 30_000),
            None
        );
        assert_eq!(
            clock.tick(t + Duration::from_secs(20), 2, true, 33_000, 30_000),
            Some((1, 2000))
        );
        assert_eq!(
            clock.tick(t + Duration::from_secs(80), 2, true, 93_000, 30_000),
            None
        );
    }
}
