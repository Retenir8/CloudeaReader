use super::{Result, Store, DATABASE};
use crate::ai::Turn;
use rusqlite::params;

const MAX_TURNS: usize = 30;

impl Store {
    pub fn conversation(&self, document: &str) -> Result<Vec<Turn>> {
        let mut query = self.repository.0.prepare(
            "SELECT payload FROM ai_conversation WHERE document_id=?1 ORDER BY sequence DESC LIMIT ?2",
        )?;
        let mut turns = query
            .query_map(params![document, MAX_TURNS], |row| row.get::<_, String>(0))?
            .map(|row| serde_json::from_str::<Turn>(&row?).map_err(|_| DATABASE))
            .collect::<Result<Vec<_>>>()?;
        turns.reverse();
        Ok(turns)
    }

    pub fn record_ai_turn(&mut self, document: &str, turn: &Turn) -> Result<()> {
        let payload = serde_json::to_string(turn).map_err(|_| DATABASE)?;
        let tx = self.repository.0.transaction()?;
        tx.execute(
            "INSERT INTO ai_conversation(document_id,turn_id,payload) VALUES(?1,?2,?3)
             ON CONFLICT(turn_id) DO NOTHING",
            params![document, turn.id, payload],
        )?;
        tx.execute(
            "DELETE FROM ai_conversation WHERE document_id=?1 AND sequence IN (
                SELECT sequence FROM ai_conversation WHERE document_id=?1
                ORDER BY sequence DESC LIMIT -1 OFFSET ?2
             )",
            params![document, MAX_TURNS],
        )?;
        tx.commit()?;
        Ok(())
    }
}
