use crate::storage::{fault, Fault, Result, Store};
use openssl::{
    pkey::{Id, PKey},
    sign::Verifier,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::sync::OnceLock;
use time::OffsetDateTime;
use uuid::Uuid;

const PUBLIC_KEY: &str = "ecc13fdcb93a5333c88e712cd1c8c24a87fdd94ea5bb8a4d9be103e32a9f4d8c";
const PRODUCT: &str = "app.cloudea.reader";
pub const KEY_INVALID: Fault = fault("LICENSE_INVALID", "授权文件格式或签名无效");
const DEVICE: Fault = fault("LICENSE_DEVICE", "授权文件属于另一设备");
const EXPIRED: Fault = fault("LICENSE_EXPIRED", "授权已失效，请导入新的授权文件");
const MACHINE: Fault = fault("LICENSE_MACHINE", "无法获取设备标识");
pub const REQUIRED: Fault = fault(
    "LICENSE_REQUIRED",
    "远程共读需要离线授权，请在书架设置中导入授权文件",
);

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    payload: String,
    signature: String,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Payload {
    schema_version: u32,
    license_id: String,
    product_id: String,
    machine_hash: String,
    issued_at: i64,
    expires_at: Option<i64>,
    features: Vec<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub machine_code: Option<String>,
    pub licensed: bool,
    pub message: &'static str,
    pub expires_at: Option<i64>,
    pub features: Vec<String>,
}

#[cfg(windows)]
fn identifier() -> Option<String> {
    use winreg::{
        enums::{HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_64KEY},
        RegKey,
    };
    RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey_with_flags(
            r"SOFTWARE\Microsoft\Cryptography",
            KEY_READ | KEY_WOW64_64KEY,
        )
        .ok()?
        .get_value("MachineGuid")
        .ok()
}
#[cfg(target_os = "macos")]
fn identifier() -> Option<String> {
    let data = std::process::Command::new("/usr/sbin/ioreg")
        .args(["-rd1", "-c", "IOPlatformExpertDevice"])
        .output()
        .ok()?;
    if !data.status.success() {
        return None;
    }
    let text = String::from_utf8(data.stdout).ok()?;
    let row = text.lines().find(|line| line.contains("IOPlatformUUID"))?;
    let (_, id) = row.split_once('=')?;
    Some(id.trim().trim_matches('"').to_string())
}
#[cfg(not(any(windows, target_os = "macos")))]
fn identifier() -> Option<String> {
    std::fs::read_to_string("/etc/machine-id").ok()
}

pub fn machine_code() -> Result<&'static str> {
    static MACHINE_CODE: OnceLock<Option<String>> = OnceLock::new();
    MACHINE_CODE
        .get_or_init(|| {
            let value = identifier()?;
            let id = Uuid::parse_str(value.trim()).ok()?;
            let mut digest = Sha256::new();
            digest.update(b"CloudeaReader/offline-license/device/v1\0");
            digest.update(id.as_bytes());
            Some(hex::encode(digest.finalize()))
        })
        .as_deref()
        .ok_or(MACHINE)
}

fn verify(text: &str, key: &[u8], machine: &str, time: i64) -> Result<Payload> {
    if text.len() > 16000 {
        return Err(KEY_INVALID);
    }
    let env: Envelope = serde_json::from_str(text).map_err(|_| KEY_INVALID)?;
    let signature = hex::decode(env.signature).map_err(|_| KEY_INVALID)?;
    let bytes = hex::decode(env.payload).map_err(|_| KEY_INVALID)?;
    if signature.len() != 64 || bytes.len() > 7000 {
        return Err(KEY_INVALID);
    }
    let public = PKey::public_key_from_raw_bytes(key, Id::ED25519).map_err(|_| KEY_INVALID)?;
    let mut verifier = Verifier::new_without_digest(&public).map_err(|_| KEY_INVALID)?;
    if !verifier
        .verify_oneshot(&signature, &bytes)
        .map_err(|_| KEY_INVALID)?
    {
        return Err(KEY_INVALID);
    }
    let payload: Payload = serde_json::from_slice(&bytes).map_err(|_| KEY_INVALID)?;
    if payload.schema_version != 1
        || payload.product_id != PRODUCT
        || Uuid::parse_str(&payload.license_id).is_err()
        || payload.issued_at <= 0
        || payload.issued_at > time.saturating_add(300)
        || payload.features.is_empty()
        || payload.features.iter().any(|f| f != "remote-ai")
    {
        return Err(KEY_INVALID);
    }
    if payload.machine_hash != machine {
        return Err(DEVICE);
    }
    if payload
        .expires_at
        .is_some_and(|at| at <= time || at <= payload.issued_at)
    {
        return Err(EXPIRED);
    }
    Ok(payload)
}

fn current(text: &str) -> Result<Payload> {
    verify(
        text,
        &hex::decode(PUBLIC_KEY).map_err(|_| KEY_INVALID)?,
        machine_code()?,
        OffsetDateTime::now_utc().unix_timestamp(),
    )
}
impl Store {
    pub fn install_license(&self, text: &str) -> Result<Status> {
        current(text)?;
        self.repository.set_setting("offline_license", &text)?;
        self.license_status()
    }

    pub fn license_status(&self) -> Result<Status> {
        let machine_code = machine_code().ok().map(str::to_string);
        let text: Option<String> = self.repository.setting("offline_license")?;
        let (message, licensed, features, expires_at) = match text.as_deref().map(current) {
            Some(Ok(payload)) => ("授权有效", true, payload.features, payload.expires_at),
            Some(Err(e)) => (e.message, false, Vec::new(), None),
            None => ("尚未导入授权", false, Vec::new(), None),
        };
        Ok(Status {
            machine_code,
            licensed,
            message,
            features,
            expires_at,
        })
    }
    pub fn require_remote_license(&self) -> Result<()> {
        if self
            .license_status()?
            .features
            .iter()
            .any(|f| f == "remote-ai")
        {
            Ok(())
        } else {
            Err(REQUIRED)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use openssl::sign::Signer;

    fn sign(key: &PKey<openssl::pkey::Private>, payload: &Payload) -> String {
        let bytes = serde_json::to_vec(payload).unwrap();
        let signature = Signer::new_without_digest(key)
            .unwrap()
            .sign_oneshot_to_vec(&bytes)
            .unwrap();
        serde_json::to_string(&Envelope {
            payload: hex::encode(bytes),
            signature: hex::encode(signature),
        })
        .unwrap()
    }
    #[test]
    fn accepts_same_device_rejects_tampering_product_and_expiry() {
        let key = PKey::generate_ed25519().unwrap();
        let public = key.raw_public_key().unwrap();
        let mut payload = Payload {
            schema_version: 1,
            license_id: Uuid::new_v4().to_string(),
            product_id: PRODUCT.into(),
            machine_hash: "same".into(),
            issued_at: 1000,
            expires_at: Some(2000),
            features: vec!["remote-ai".into()],
        };
        let text = sign(&key, &payload);
        assert!(verify(&text, &public, "same", 1500).is_ok());
        assert_eq!(verify(&text, &public, "other", 1500).err(), Some(DEVICE));
        assert_eq!(verify(&text, &public, "same", 2000).err(), Some(EXPIRED));
        assert_eq!(current(&text).err(), Some(KEY_INVALID));
        let mut env: Envelope = serde_json::from_str(&text).unwrap();
        env.payload.replace_range(0..2, "00");
        assert_eq!(
            verify(&serde_json::to_string(&env).unwrap(), &public, "same", 1500).err(),
            Some(KEY_INVALID)
        );
        payload.product_id = "unrelated".into();
        assert_eq!(
            verify(&sign(&key, &payload), &public, "same", 1500).err(),
            Some(KEY_INVALID)
        );
    }
}
