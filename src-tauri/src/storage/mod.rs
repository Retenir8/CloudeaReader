mod blob;
pub mod bookmarks;
pub mod context;
mod conversation;
mod database;
pub mod ir;
mod keys;
pub mod library;
pub mod ocr;
pub mod reading;
pub mod references;
pub mod reports;
pub mod search;
mod settings;
pub mod statistics;
pub mod translations;
pub mod vocabulary;
pub use blob::Blobs;
pub use database::Repository;
use keys::Credential;
use serde::Serialize;
use std::{
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Fault {
    pub code: &'static str,
    pub message: &'static str,
    pub recoverable: bool,
}
pub const fn fault(code: &'static str, message: &'static str) -> Fault {
    Fault {
        code,
        message,
        recoverable: true,
    }
}
pub const IO: Fault = fault("STORE_IO", "无法访问资料库，请检查磁盘和目录权限");
pub const BUSY: Fault = fault("STORE_BUSY", "资料库正在使用，请稍后重试");
pub const DATABASE: Fault = fault("DATABASE_ERROR", "数据库解锁或事务失败，请检查凭据和备份");
pub const INTEGRITY: Fault = fault("BLOB_INTEGRITY", "文献文件不完整或密钥不匹配");
pub const RANGE: Fault = fault("INVALID_RANGE", "读取范围无效");
pub type Result<T> = std::result::Result<T, Fault>;
impl From<std::io::Error> for Fault {
    fn from(_: std::io::Error) -> Self {
        IO
    }
}
impl From<rusqlite::Error> for Fault {
    fn from(_: rusqlite::Error) -> Self {
        DATABASE
    }
}

pub struct Store {
    pub repository: Repository,
    pub blobs: Blobs,
    log: PathBuf,
    root: PathBuf,
    root_key: keys::Key,
    _lock: File,
}
impl Store {
    pub fn open(root: &Path) -> Result<Self> {
        let entry = keys::SystemCredential::new()?;
        Self::with_credential(root, &entry)
    }
    fn with_credential(root: &Path, credential: &impl Credential) -> Result<Self> {
        fs::create_dir_all(root)?;
        let lock = File::options()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(root.join("store.lock"))?;
        lock.try_lock().map_err(|_| BUSY)?;
        let database = root.join("database");
        let documents = root.join("documents");
        let logs = root.join("logs");
        for dir in [&database, &documents, &logs, &root.join("cache/encrypted")] {
            fs::create_dir_all(dir)?
        }
        let existing = database.read_dir()?.next().transpose()?.is_some()
            || documents.read_dir()?.next().transpose()?.is_some();
        let key = keys::load(credential, existing)?;
        let db_path = database.join("cloudeareader.db");
        if existing && !db_path.try_exists()? {
            return Err(DATABASE);
        }
        let repository = Repository::open(&db_path, &key)?;
        let blobs = Blobs::new(documents, &key);
        let store = Self {
            repository,
            blobs,
            log: logs.join("app.log"),
            root: root.to_path_buf(),
            root_key: key,
            _lock: lock,
        };
        store.collect_pending()?;
        store.audit(Audit::Opened)?;
        Ok(store)
    }
    pub fn audit(&self, event: Audit) -> Result<()> {
        let mut out = File::options().create(true).append(true).open(&self.log)?;
        writeln!(
            out,
            "{}",
            match event {
                Audit::Opened => "storage.open",
                Audit::Checked => "storage.checked",
            }
        )?;
        Ok(())
    }
}
pub enum Audit {
    Opened,
    Checked,
}
pub mod annotations;
pub mod backup;
pub mod collections;
#[cfg(test)]
mod tests;
