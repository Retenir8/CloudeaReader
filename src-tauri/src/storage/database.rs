use super::{
    fault,
    keys::{derive, Key},
    Result, DATABASE,
};
use crate::policy::NetworkMode;
use rusqlite::{Connection, TransactionBehavior};
use std::path::Path;
use zeroize::Zeroizing;
pub struct Repository(pub(super) Connection);
const MIGRATIONS: &[&str] = &[
    include_str!("../../migrations/001_core.sql"),
    include_str!("../../migrations/002_library.sql"),
    include_str!("../../migrations/003_reading.sql"),
    include_str!("../../migrations/004_ir.sql"),
    include_str!("../../migrations/005_html.sql"),
    include_str!("../../migrations/006_vocabulary.sql"),
    include_str!("../../migrations/007_statistics.sql"),
    include_str!("../../migrations/008_collections.sql"),
    include_str!("../../migrations/009_annotations.sql"),
    include_str!("../../migrations/010_ai_conversation.sql"),
];
pub(super) fn migrate(conn: &mut Connection, migrations: &[&str]) -> Result<()> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let v: usize = tx.pragma_query_value(None, "user_version", |r| r.get(0))?;
    if v > migrations.len() {
        return Err(fault("NEWER_DATABASE", "资料库版本较新，请升级应用"));
    }
    for (idx, sql) in migrations.iter().enumerate().skip(v) {
        tx.execute_batch(sql)?;
        let version = idx + 1;
        tx.execute(
            "INSERT INTO schema_migrations(version) VALUES(?1)",
            [version],
        )?;
        tx.pragma_update(None, "user_version", version)?;
    }
    tx.commit()?;
    Ok(())
}
impl Repository {
    pub(super) fn open(path: &Path, key: &Key) -> Result<Self> {
        let mut conn = Connection::open(path)?;
        let derived = derive(key, b"database");
        let hex = Zeroizing::new(hex::encode(derived.as_slice()));
        conn.pragma_update(None, "key", hex.as_str())?;
        let version: String = conn.pragma_query_value(None, "cipher_version", |r| r.get(0))?;
        if version.is_empty() {
            return Err(DATABASE);
        }
        conn.execute_batch(
            "PRAGMA foreign_keys=ON; PRAGMA temp_store=MEMORY; PRAGMA synchronous=FULL;",
        )?;
        migrate(&mut conn, MIGRATIONS)?;
        Ok(Self(conn))
    }
    pub fn network_mode(&self) -> Result<NetworkMode> {
        let value: String = self.0.query_row(
            "SELECT value FROM settings WHERE name='network_mode'",
            [],
            |r| r.get(0),
        )?;
        match value.as_str() {
            "offline" => Ok(NetworkMode::Offline),
            "onDemand" => Ok(NetworkMode::OnDemand),
            _ => Err(DATABASE),
        }
    }
    pub fn set_network_mode(&mut self, mode: NetworkMode) -> Result<()> {
        let tx = self.0.transaction()?;
        if tx.execute(
            "UPDATE settings SET value=?1 WHERE name='network_mode'",
            [match mode {
                NetworkMode::Offline => "offline",
                NetworkMode::OnDemand => "onDemand",
            }],
        )? != 1
        {
            return Err(DATABASE);
        }
        tx.commit()?;
        Ok(())
    }
}
