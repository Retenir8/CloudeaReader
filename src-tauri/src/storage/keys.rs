use super::{fault, Result};
use zeroize::Zeroizing;
pub type Key = Zeroizing<[u8; 32]>;
const VAULT: super::Fault = fault("CREDENTIAL_UNAVAILABLE", "系统凭据库不可用，请解锁后重试");
const MISSING: super::Fault = fault(
    "KEY_RECOVERY_REQUIRED",
    "资料库已有数据，请先恢复原有凭据和备份",
);
pub(super) trait Credential {
    fn read(&self) -> Result<Option<Key>>;
    fn save(&self, key: &Key) -> Result<()>;
}
pub(super) struct SystemCredential(keyring::Entry);
impl SystemCredential {
    pub fn new() -> Result<Self> {
        Ok(Self(
            keyring::Entry::new("CloudeaReader", "local-data-v1").map_err(|_| VAULT)?,
        ))
    }
    pub fn profile(id: uuid::Uuid) -> Result<Self> {
        Ok(Self(
            keyring::Entry::new("CloudeaReader", &format!("restored-{id}")).map_err(|_| VAULT)?,
        ))
    }
    pub fn unset(&self) {
        let _ = self.0.delete_credential();
    }
}
impl Credential for SystemCredential {
    fn read(&self) -> Result<Option<Key>> {
        match self.0.get_secret() {
            Ok(bytes) => {
                let bytes = Zeroizing::new(bytes);
                let mut key = Key::new([0; 32]);
                if bytes.len() != 32 {
                    return Err(MISSING);
                }
                key.copy_from_slice(&bytes);
                Ok(Some(key))
            }
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(VAULT),
        }
    }
    fn save(&self, key: &Key) -> Result<()> {
        self.0.set_secret(key.as_slice()).map_err(|_| VAULT)
    }
}
pub(super) fn load(vault: &impl Credential, existing: bool) -> Result<Key> {
    if let Some(key) = vault.read()? {
        return Ok(key);
    }
    if existing {
        return Err(MISSING);
    }
    let mut key = Key::new([0; 32]);
    getrandom::fill(key.as_mut()).map_err(|_| VAULT)?;
    vault.save(&key)?;
    if vault.read()?.as_deref() != Some(&*key) {
        return Err(VAULT);
    }
    Ok(key)
}
pub(super) fn derive(key: &Key, domain: &[u8]) -> Key {
    let mut out = Key::new([0; 32]);
    hkdf::Hkdf::<sha2::Sha256>::new(Some(b"CloudeaReader/v1"), key.as_slice())
        .expand(domain, out.as_mut())
        .expect("fixed 32-byte expansion");
    out
}
