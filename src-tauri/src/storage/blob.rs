use super::{
    keys::{derive, Key},
    Result, INTEGRITY, RANGE,
};
use chacha20poly1305::{
    aead::{Aead, Payload},
    KeyInit, XChaCha20Poly1305, XNonce,
};
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
};
use uuid::Uuid;
use zeroize::Zeroizing;
pub const CHUNK: usize = 64 * 1024;
const TAG: u64 = 16;
const HEADER: u64 = 32;
const MAGIC: &[u8; 8] = b"CLDBLOB1";
pub const MAX_RANGE: usize = 4 * 1024 * 1024;

#[derive(Clone)]
pub struct Blobs {
    directory: PathBuf,
    key: Key,
}
impl Blobs {
    pub(super) fn new(directory: PathBuf, root: &Key) -> Self {
        Self {
            directory,
            key: derive(root, b"document-blobs"),
        }
    }
    fn cipher(&self) -> XChaCha20Poly1305 {
        XChaCha20Poly1305::new_from_slice(self.key.as_slice()).expect("32-byte blob key")
    }
    fn nonce(id: Uuid, index: u64) -> XNonce {
        let mut n = [0u8; 24];
        n[..16].copy_from_slice(id.as_bytes());
        n[16..].copy_from_slice(&index.to_le_bytes());
        n.into()
    }
    fn path(&self, id: Uuid) -> PathBuf {
        self.directory.join(format!("{id}.enc"))
    }
    /// A new UUID is used even when retrying an interrupted write.
    pub fn put(&self, input: impl Read, len: u64) -> Result<Uuid> {
        let id = Uuid::new_v4();
        self.put_as(id, input, len)?;
        Ok(id)
    }
    pub(super) fn remove(&self, id: Uuid) -> Result<()> {
        match std::fs::remove_file(self.path(id)) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.into()),
        }
    }
    pub(super) fn put_as(&self, id: Uuid, mut input: impl Read, len: u64) -> Result<()> {
        let cipher = self.cipher();
        let mut out = tempfile::Builder::new()
            .prefix(".blob-")
            .tempfile_in(&self.directory)?;
        let mut header = [0u8; 16];
        header[..8].copy_from_slice(MAGIC);
        header[8..].copy_from_slice(&len.to_le_bytes());
        let tag = cipher
            .encrypt(
                &Self::nonce(id, u64::MAX),
                Payload {
                    msg: &[],
                    aad: &header,
                },
            )
            .map_err(|_| INTEGRITY)?;
        out.write_all(&header)?;
        out.write_all(&tag)?;
        let mut buf = Zeroizing::new(vec![0; CHUNK]);
        let mut remaining = len;
        let mut index = 0;
        while remaining > 0 {
            let n = remaining.min(CHUNK as u64) as usize;
            input.read_exact(&mut buf[..n])?;
            let ciphertext = cipher
                .encrypt(
                    &Self::nonce(id, index),
                    Payload {
                        msg: &buf[..n],
                        aad: &header,
                    },
                )
                .map_err(|_| INTEGRITY)?;
            out.write_all(&ciphertext)?;
            remaining -= n as u64;
            index += 1;
        }
        if input.read(&mut [0])? != 0 {
            return Err(RANGE);
        }
        out.as_file().sync_all()?;
        out.persist_noclobber(self.path(id)).map_err(|e| e.error)?;
        Ok(())
    }
    fn open(&self, id: Uuid) -> Result<BlobReader> {
        let mut file = File::open(self.path(id))?;
        let mut header = [0; 16];
        let mut tag = [0; 16];
        file.read_exact(&mut header).map_err(|_| INTEGRITY)?;
        file.read_exact(&mut tag).map_err(|_| INTEGRITY)?;
        let cipher = self.cipher();
        cipher
            .decrypt(
                &Self::nonce(id, u64::MAX),
                Payload {
                    msg: &tag,
                    aad: &header,
                },
            )
            .map_err(|_| INTEGRITY)?;
        if &header[..8] != MAGIC {
            return Err(INTEGRITY);
        }
        let len = u64::from_le_bytes(header[8..].try_into().unwrap());
        let expected = len
            .checked_add(HEADER)
            .and_then(|n| n.checked_add(len.div_ceil(CHUNK as u64) * TAG))
            .ok_or(INTEGRITY)?;
        if file.metadata()?.len() != expected {
            return Err(INTEGRITY);
        }
        Ok(BlobReader {
            file,
            id,
            header,
            cipher,
            len,
        })
    }
    pub fn read_range(&self, id: Uuid, start: u64, count: usize) -> Result<Vec<u8>> {
        let mut reader = self.open(id)?;
        if count > MAX_RANGE || start > reader.len || count as u64 > reader.len - start {
            return Err(RANGE);
        }
        let mut out = Vec::with_capacity(count);
        let mut pos = start;
        while out.len() < count {
            let block = reader.chunk(pos / CHUNK as u64)?;
            let skip = (pos % CHUNK as u64) as usize;
            let n = (count - out.len()).min(block.len() - skip);
            out.extend_from_slice(&block[skip..skip + n]);
            pos += n as u64;
        }
        Ok(out)
    }
    /// The callback can cancel between files or chunks. No cleartext is written to disk.
    pub fn verify(&self, mut checkpoint: impl FnMut(u64) -> Result<()>) -> Result<u64> {
        let mut verified = 0;
        checkpoint(verified)?;
        for entry in self.directory.read_dir()? {
            let path = entry?.path();
            if path.extension() != Some(std::ffi::OsStr::new("enc")) {
                continue;
            }
            let id = uuid_from_path(&path)?;
            let mut reader = self.open(id)?;
            for index in 0..reader.len.div_ceil(CHUNK as u64) {
                checkpoint(verified)?;
                reader.chunk(index)?;
            }
            verified += 1;
            checkpoint(verified)?;
        }
        Ok(verified)
    }
}
fn uuid_from_path(path: &Path) -> Result<Uuid> {
    path.file_stem()
        .and_then(|v| v.to_str())
        .and_then(|v| Uuid::parse_str(v).ok())
        .ok_or(INTEGRITY)
}
struct BlobReader {
    file: File,
    id: Uuid,
    header: [u8; 16],
    cipher: XChaCha20Poly1305,
    len: u64,
}
impl BlobReader {
    fn chunk(&mut self, index: u64) -> Result<Zeroizing<Vec<u8>>> {
        let n = (self.len - index * CHUNK as u64).min(CHUNK as u64);
        self.file
            .seek(SeekFrom::Start(HEADER + index * (CHUNK as u64 + TAG)))?;
        let mut buf = vec![0; (n + TAG) as usize];
        self.file.read_exact(&mut buf).map_err(|_| INTEGRITY)?;
        self.cipher
            .decrypt(
                &Blobs::nonce(self.id, index),
                Payload {
                    msg: &buf,
                    aad: &self.header,
                },
            )
            .map(Zeroizing::new)
            .map_err(|_| INTEGRITY)
    }
}
