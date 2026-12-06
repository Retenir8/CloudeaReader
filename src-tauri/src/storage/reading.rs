use super::{library::INVALID, Result, Store};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Position {
    pub page_index: u32,
    pub top: f64,
    pub left: f64,
    pub zoom: String,
    pub theme: String,
}
impl Position {
    pub(super) fn validate(&self) -> Result<()> {
        if self.page_index > 1000000
            || !self.top.is_finite()
            || !self.left.is_finite()
            || !matches!(self.theme.as_str(), "paper" | "green" | "dark")
            || !(self.zoom == "page-width"
                || self
                    .zoom
                    .parse::<f64>()
                    .is_ok_and(|n| (0.25..=4.0).contains(&n)))
        {
            return Err(INVALID);
        }
        Ok(())
    }
}
impl Store {
    pub fn position(&self, id: &str) -> Result<Option<Position>> {
        Ok(self.repository.0.query_row("SELECT page_index,top,left_pos,zoom,theme FROM reading_progress WHERE document_id=?1",[id],|r|Ok(Position{page_index:r.get(0)?,top:r.get(1)?,left:r.get(2)?,zoom:r.get(3)?,theme:r.get(4)?})).optional()?)
    }
    pub fn save_position(&self, id: &str, p: Position) -> Result<()> {
        p.validate()?;
        self.repository.0.execute("INSERT INTO reading_progress VALUES(?1,?2,?3,?4,?5,?6) ON CONFLICT(document_id) DO UPDATE SET page_index=excluded.page_index,top=excluded.top,left_pos=excluded.left_pos,zoom=excluded.zoom,theme=excluded.theme",params![id,p.page_index,p.top,p.left,p.zoom,p.theme])?;
        Ok(())
    }
}
