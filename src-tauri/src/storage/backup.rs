use super::{
    fault,
    keys::{Credential, Key, SystemCredential},
    Fault, Result, Store, INTEGRITY, IO,
};
use chacha20poly1305::{
    aead::{Aead, Payload},
    KeyInit, XChaCha20Poly1305, XNonce,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
};
use uuid::Uuid;
use zeroize::Zeroizing;

const MAGIC: &[u8; 8] = b"CLDBAK01";
const FORMAT: Fault = fault("BACKUP_FORMAT", "备份文件损坏或口令不正确");
const PASSWORD: Fault = fault("BACKUP_PASSWORD", "备份口令至少需要 12 个字符");
const MANIFEST_LIMIT: usize = 8 * 1024 * 1024;
const DATABASE: &str = "database/cloudeareader.db";
const POINTER: &str = "active-profile";

#[derive(Deserialize, Serialize)]
struct Entry {
    blob: Option<UuidName>,
    len: u64,
    checksum: String,
}
#[derive(Deserialize, Serialize)]
struct UuidName(String);

fn blob_path(root: &Path, id: &str) -> PathBuf {
    root.join("documents").join(format!("{id}.enc"))
}
fn target(root: &Path, item: &Entry) -> Result<PathBuf> {
    if let Some(UuidName(value)) = &item.blob {
        let id = Uuid::parse_str(value).map_err(|_| FORMAT)?;
        if value != &id.to_string() {
            return Err(FORMAT);
        }
        Ok(blob_path(root, value))
    } else {
        Ok(root.join(DATABASE))
    }
}
fn derivation(password: &str, salt: &[u8]) -> Result<XChaCha20Poly1305> {
    if password.chars().count() < 12 || password.len() > 4096 {
        return Err(PASSWORD);
    }
    let mut key = Key::new([0; 32]);
    openssl::pkcs5::scrypt(
        password.as_bytes(),
        salt,
        1 << 17,
        8,
        1,
        192 * 1024 * 1024,
        key.as_mut(),
    )
    .map_err(|_| FORMAT)?;
    XChaCha20Poly1305::new_from_slice(key.as_slice()).map_err(|_| FORMAT)
}
fn copy_hash(
    reader: &mut impl Read,
    writer: &mut impl Write,
    maximum: u64,
) -> Result<(u64, String)> {
    let mut digest = Sha256::new();
    let mut buffer = vec![0; 128 * 1024];
    let mut remaining = maximum;
    while remaining > 0 {
        let size = remaining.min(buffer.len() as u64) as usize;
        let count = reader.read(&mut buffer[..size])?;
        if count == 0 {
            break;
        }
        writer.write_all(&buffer[..count])?;
        remaining -= count as u64;
        digest.update(&buffer[..count]);
    }
    Ok((maximum - remaining, hex::encode(digest.finalize())))
}
fn read_file(path: &Path) -> Result<File> {
    let meta = fs::symlink_metadata(path)?;
    if !meta.file_type().is_file() {
        return Err(FORMAT);
    }
    Ok(File::open(path)?)
}
fn profiles(root: &Path) -> Result<PathBuf> {
    let path = root.join("restored");
    fs::create_dir_all(&path)?;
    if !fs::symlink_metadata(&path)?.file_type().is_dir() {
        return Err(FORMAT);
    }
    Ok(path)
}
fn manifest_entry(path: &Path, blob: Option<UuidName>) -> Result<Entry> {
    let mut file = read_file(path)?;
    let len = file.metadata()?.len();
    let (count, checksum) = copy_hash(&mut file, &mut io::sink(), len)?;
    if count != len || len == 0 {
        return Err(FORMAT);
    }
    Ok(Entry {
        blob,
        len,
        checksum,
    })
}

impl Store {
    pub fn write_backup(&self, path: &Path, password: &str) -> Result<()> {
        let mut salt = [0; 16];
        let mut nonce = [0; 24];
        getrandom::fill(&mut salt).map_err(|_| IO)?;
        getrandom::fill(&mut nonce).map_err(|_| IO)?;
        let cipher = derivation(password, &salt)?;
        let mut entries = vec![manifest_entry(&self.root.join(DATABASE), None)?];
        let mut query = self
            .repository
            .0
            .prepare("SELECT blob_id FROM document_sources ORDER BY blob_id")?;
        for blob in query.query_map([], |r| r.get::<_, String>(0))? {
            let id = Uuid::parse_str(&blob?).map_err(|_| INTEGRITY)?.to_string();
            entries.push(manifest_entry(
                &blob_path(&self.root, &id),
                Some(UuidName(id)),
            )?);
        }
        let mut manifest = Zeroizing::new(Vec::new());
        manifest.extend_from_slice(self.root_key.as_slice());
        serde_json::to_writer(&mut *manifest, &entries).map_err(|_| FORMAT)?;
        if manifest.len() + 16 > MANIFEST_LIMIT {
            return Err(FORMAT);
        }
        let mut header = Vec::from(MAGIC.as_slice());
        header.extend_from_slice(&salt);
        header.extend_from_slice(&nonce);
        header.extend_from_slice(&((manifest.len() + 16) as u32).to_le_bytes());
        let encrypted = cipher
            .encrypt(
                XNonce::from_slice(&nonce),
                Payload {
                    msg: &manifest,
                    aad: &header,
                },
            )
            .map_err(|_| FORMAT)?;
        let parent = path.parent().ok_or(IO)?;
        let mut out = tempfile::NamedTempFile::new_in(parent)?;
        out.write_all(&header)?;
        out.write_all(&encrypted)?;
        for item in entries {
            let mut source = read_file(&target(&self.root, &item)?)?;
            let (copied, checksum) = copy_hash(&mut source, &mut out, item.len)?;
            if copied != item.len || checksum != item.checksum {
                return Err(INTEGRITY);
            }
        }
        out.as_file_mut().sync_all()?;
        out.persist_noclobber(path)
            .map_err(|_| fault("BACKUP_WRITE", "无法保存备份，请选择一个新的文件名"))?;
        Ok(())
    }
}

fn unpack(mut file: File, dest: &Path, password: &str) -> Result<Key> {
    let mut header = [0; 52];
    file.read_exact(&mut header).map_err(|_| FORMAT)?;
    if &header[..8] != MAGIC {
        return Err(FORMAT);
    }
    let len = u32::from_le_bytes(header[48..52].try_into().map_err(|_| FORMAT)?) as usize;
    if !(48..=MANIFEST_LIMIT).contains(&len) {
        return Err(FORMAT);
    }
    let cipher = derivation(password, &header[8..24])?;
    let mut encrypted = vec![0; len];
    file.read_exact(&mut encrypted).map_err(|_| FORMAT)?;
    let plain = Zeroizing::new(
        cipher
            .decrypt(
                XNonce::from_slice(&header[24..48]),
                Payload {
                    msg: &encrypted,
                    aad: &header,
                },
            )
            .map_err(|_| FORMAT)?,
    );
    let (key, manifest) = plain.split_at_checked(32).ok_or(FORMAT)?;
    let key = Key::new(key.try_into().map_err(|_| FORMAT)?);
    let entries: Vec<Entry> = serde_json::from_slice(manifest).map_err(|_| FORMAT)?;
    if entries.first().is_none_or(|e| e.blob.is_some()) || entries.is_empty() {
        return Err(FORMAT);
    }
    let mut unique = HashSet::new();
    let mut expected = 52 + len as u64;
    for item in &entries {
        let path = target(dest, item)?;
        if !unique.insert(path) || item.len == 0 {
            return Err(FORMAT);
        }
        expected = expected.checked_add(item.len).ok_or(FORMAT)?;
    }
    if expected != file.metadata()?.len() {
        return Err(FORMAT);
    }
    fs::create_dir_all(dest.join("database"))?;
    fs::create_dir_all(dest.join("documents"))?;
    for item in &entries {
        let mut out = File::options()
            .write(true)
            .create_new(true)
            .open(target(dest, item)?)?;
        let (copied, checksum) = copy_hash(&mut file, &mut out, item.len)?;
        if copied != item.len || checksum != item.checksum {
            return Err(FORMAT);
        }
        out.sync_all()?;
    }
    Ok(key)
}

pub fn open_active(root: &Path) -> Result<Store> {
    let path = root.join(POINTER);
    if !path.try_exists()? {
        return Store::open(root);
    }
    let mut id = String::new();
    read_file(&path)?.take(64).read_to_string(&mut id)?;
    let id = Uuid::parse_str(id.trim()).map_err(|_| FORMAT)?;
    let profile = profiles(root)?.join(id.to_string());
    if !fs::symlink_metadata(&profile)?.file_type().is_dir() || !profile.join(DATABASE).is_file() {
        return Err(FORMAT);
    }
    Store::with_credential(&profile, &SystemCredential::profile(id)?)
}

pub fn restore(root: &Path, path: &Path, password: &str) -> Result<Store> {
    let profiles = profiles(root)?;
    let profile = Uuid::new_v4();
    let dest = profiles.join(profile.to_string());
    let stage = tempfile::tempdir_in(profiles)?;
    let key = unpack(read_file(path)?, stage.path(), password)?;
    let credential = SystemCredential::profile(profile)?;
    credential.save(&key)?;
    let result = (|| {
        let verify = Store::with_credential(stage.path(), &credential)?;
        verify.blobs.verify(|_| Ok(()))?;
        let mut query = verify
            .repository
            .0
            .prepare("SELECT blob_id,byte_len FROM document_sources")?;
        for row in query.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, u64>(1)?)))? {
            let (id, len) = row?;
            if len == 0
                || verify
                    .blobs
                    .read_range(Uuid::parse_str(&id).map_err(|_| INTEGRITY)?, len - 1, 1)?
                    .len()
                    != 1
            {
                return Err(INTEGRITY);
            }
        }
        drop(query);
        drop(verify);
        fs::rename(stage.path(), &dest)?;
        let store = Store::with_credential(&dest, &credential)?;
        let mut marker = tempfile::NamedTempFile::new_in(root)?;
        write!(marker, "{profile}")?;
        marker.as_file_mut().sync_all()?;
        marker.persist(root.join(POINTER)).map_err(|_| IO)?;
        Ok(store)
    })();
    if result.is_err() {
        credential.unset();
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    #[derive(Default)]
    struct Memory(RefCell<Option<Key>>);
    impl Credential for Memory {
        fn read(&self) -> Result<Option<Key>> {
            Ok(self.0.borrow().clone())
        }
        fn save(&self, k: &Key) -> Result<()> {
            *self.0.borrow_mut() = Some(k.clone());
            Ok(())
        }
    }
    #[test]
    fn backup_reopens_encrypted_database_and_rejects_wrong_password() {
        let source = tempfile::tempdir().unwrap();
        let vault = Memory::default();
        let mut store = Store::with_credential(source.path(), &vault).unwrap();
        let document = store
            .import(
                Some(include_bytes!("../../../public/specimen.pdf")),
                super::super::library::Metadata {
                    title: "backup fixture".into(),
                    pages: Some(1),
                    ..Default::default()
                },
                None,
            )
            .unwrap();
        let path = source.path().join("fixture.cloudea");
        let password = "test-only fixture password";
        store.write_backup(&path, password).unwrap();
        let dest = tempfile::tempdir().unwrap();
        assert_eq!(
            unpack(
                File::open(&path).unwrap(),
                dest.path(),
                "incorrect password"
            )
            .err(),
            Some(FORMAT)
        );
        let key = unpack(File::open(&path).unwrap(), dest.path(), password).unwrap();
        let recovered =
            Store::with_credential(dest.path(), &Memory(RefCell::new(Some(key)))).unwrap();
        assert_eq!(recovered.papers().unwrap()[0].id, document.id);
        assert_eq!(recovered.read_pdf(&document.id, 0, 5).unwrap(), b"%PDF-");
    }

    #[test]
    fn restored_profile_switch_survives_restart() {
        let source = tempfile::tempdir().unwrap();
        let store = Store::with_credential(source.path(), &Memory::default()).unwrap();
        let path = source.path().join("fixture.cloudea");
        let password = "test-only restore profile password";
        store.write_backup(&path, password).unwrap();
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join("preserved.txt"), b"original profile").unwrap();
        let restored = restore(root.path(), &path, password).unwrap();
        assert!(restored.papers().unwrap().is_empty());
        drop(restored);
        let id = fs::read_to_string(root.path().join(POINTER)).unwrap();
        let credential = SystemCredential::profile(Uuid::parse_str(&id).unwrap()).unwrap();
        let reopened = open_active(root.path());
        credential.unset();
        assert!(reopened.is_ok());
        assert_eq!(
            fs::read(root.path().join("preserved.txt")).unwrap(),
            b"original profile"
        );
    }
}
