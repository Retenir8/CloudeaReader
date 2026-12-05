use super::{Repository, Result, DATABASE};
use rusqlite::{params, OptionalExtension};
use serde::{de::DeserializeOwned, Serialize};

impl Repository {
    pub fn setting<T: DeserializeOwned>(&self, name: &str) -> Result<Option<T>> {
        let value: Option<String> = self
            .0
            .query_row("SELECT value FROM settings WHERE name=?1", [name], |r| {
                r.get(0)
            })
            .optional()?;
        value
            .map(|s| serde_json::from_str(&s))
            .transpose()
            .map_err(|_| DATABASE)
    }

    pub fn set_setting<T: Serialize>(&self, name: &str, value: &T) -> Result<()> {
        let payload = serde_json::to_string(value).map_err(|_| DATABASE)?;
        self.0.execute("INSERT INTO settings VALUES(?1,?2) ON CONFLICT(name) DO UPDATE SET value=excluded.value", params![name,payload])?;
        Ok(())
    }

    pub fn unset_setting(&self, name: &str) -> Result<()> {
        self.0
            .execute("DELETE FROM settings WHERE name=?1", [name])?;
        Ok(())
    }
}
