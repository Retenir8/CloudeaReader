use crate::storage::{fault, Result};
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde::Serialize;
use std::path::Path;

#[derive(Serialize)]
pub struct Definition {
    pub word: String,
    pub phonetic: String,
    pub definition: String,
}

pub fn normalize(text: &str) -> Option<String> {
    let term = text
        .trim_matches(|c: char| !c.is_ascii_alphabetic())
        .replace('’', "'")
        .to_ascii_lowercase();
    if term.is_empty()
        || term.len() > 80
        || !term
            .bytes()
            .all(|c| c.is_ascii_lowercase() || matches!(c, b'\'' | b'-'))
    {
        return None;
    }
    Some(term)
}

pub fn lookup(path: &Path, text: &str) -> Result<Option<Definition>> {
    let Some(word) = normalize(text) else {
        return Ok(None);
    };
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|_| fault("DICTIONARY_UNAVAILABLE", "无法打开随应用安装的离线词典"))?;
    let mut query = db.prepare(
        "SELECT COALESCE(base.word, entry.word), COALESCE(base.phonetic, entry.phonetic), COALESCE(base.definition, entry.definition)
         FROM definitions entry LEFT JOIN definitions base ON entry.lemma=base.word WHERE entry.word=?1",
    )?;
    let mut find = |key: &str| -> rusqlite::Result<Option<Definition>> {
        query
            .query_row([key], |r| {
                Ok(Definition {
                    word: r.get(0)?,
                    phonetic: r.get(1)?,
                    definition: r.get(2)?,
                })
            })
            .optional()
    };
    if let Some(entry) = find(&word)? {
        return Ok(Some(entry));
    }
    if let Some(stem) = word.strip_suffix("'s") {
        return Ok(find(stem)?);
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bundled_dictionary_resolves_inflections_offline() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/ecdict.db");
        let entry = lookup(&path, "“Analyses”").unwrap().unwrap();
        assert_eq!(entry.word, "analysis");
        assert!(entry.definition.contains("分析"));
        assert!(lookup(&path, "not a word").unwrap().is_none());
        assert!(lookup(&path, "zzzzcloudea").unwrap().is_none());
    }
}
