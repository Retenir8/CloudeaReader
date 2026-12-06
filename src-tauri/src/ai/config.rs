use crate::storage::{fault, library::INVALID, Result};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use zeroize::Zeroizing;

const CREDENTIAL: crate::storage::Fault =
    fault("AI_CREDENTIAL", "请检查系统凭据库或重新保存模型密钥");
pub const OFFLINE: crate::storage::Fault = fault("AI_OFFLINE", "当前网络模式禁止调用该模型");
pub const UNCONFIGURED: crate::storage::Fault =
    fault("AI_UNCONFIGURED", "请先在书架设置中配置模型");
#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Protocol {
    OpenAi,
    Gemini,
    Ollama,
}
#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Tier {
    Light,
    Deep,
}
impl Tier {
    pub fn setting(self) -> &'static str {
        match self {
            Self::Light => "ai_light",
            Self::Deep => "ai_deep",
        }
    }
}

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub protocol: Protocol,
    pub base_url: String,
    pub model: String,
    pub enabled_offline: bool,
    #[serde(default)]
    pub supports_images: bool,
}
#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct Configuration {
    pub profile: Profile,
    pub credential: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileStatus {
    pub profile: Profile,
    pub has_key: bool,
}

impl Profile {
    pub fn normalize(&mut self) -> Result<()> {
        self.model = self.model.trim().to_string();
        if self.model.is_empty()
            || self.model.len() > 150
            || !self
                .model
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b'/' | b':'))
        {
            return Err(INVALID);
        }
        if self.protocol == Protocol::Gemini && self.model.contains(['/', ':']) {
            return Err(INVALID);
        }
        let mut url = Url::parse(self.base_url.trim()).map_err(|_| INVALID)?;
        if self.base_url.len() > 600
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err(INVALID);
        }
        match self.protocol {
            Protocol::Ollama => {
                if !matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
                    || !matches!(url.scheme(), "http" | "https")
                {
                    return Err(fault(
                        "AI_OLLAMA_URL",
                        "本机 Ollama 须使用 localhost、127.0.0.1 或 [::1]",
                    ));
                }
                if url.host_str() == Some("localhost") {
                    url.set_host(Some("127.0.0.1")).map_err(|_| INVALID)?;
                }
            }
            Protocol::Gemini => {
                if url.scheme() != "https"
                    || url.host_str() != Some("generativelanguage.googleapis.com")
                    || url.port().is_some()
                    || !matches!(url.path().trim_end_matches('/'), "/v1beta" | "/v1")
                {
                    return Err(fault(
                        "AI_GEMINI_URL",
                        "Gemini 原生接口须使用 Google 官方 HTTPS 地址",
                    ));
                }
                self.enabled_offline = false;
            }
            Protocol::OpenAi => {
                if url.scheme() != "https" || url.host().is_none() {
                    return Err(fault("AI_HTTPS", "远程兼容接口须使用 HTTPS"));
                }
                self.enabled_offline = false;
            }
        }
        self.base_url = url.as_str().trim_end_matches('/').to_string();
        Ok(())
    }

    pub fn endpoint(&self) -> String {
        match self.protocol {
            Protocol::Gemini => format!(
                "{}/models/{}:streamGenerateContent?alt=sse",
                self.base_url, self.model
            ),
            _ => format!("{}/chat/completions", self.base_url),
        }
    }
    pub fn allowed(&self, mode: crate::policy::NetworkMode) -> Result<()> {
        use crate::policy::NetworkMode;
        if mode == NetworkMode::OnDemand
            || (self.protocol == Protocol::Ollama && self.enabled_offline)
        {
            Ok(())
        } else {
            Err(OFFLINE)
        }
    }
}

fn entry(id: &str) -> Result<keyring::Entry> {
    Uuid::parse_str(id).map_err(|_| INVALID)?;
    keyring::Entry::new("CloudeaReader", &format!("byok-{id}")).map_err(|_| CREDENTIAL)
}

pub fn save_credential(secret: &str) -> Result<String> {
    if secret.is_empty() || secret.len() > 2048 || !secret.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(fault("INVALID_KEY", "API Key 仅支持非空的可见字符"));
    }
    let id = Uuid::new_v4().to_string();
    let item = entry(&id)?;
    item.set_secret(secret.as_bytes()).map_err(|_| CREDENTIAL)?;
    Ok(id)
}
pub fn read_credential(id: &str) -> Result<Zeroizing<Vec<u8>>> {
    Ok(Zeroizing::new(
        entry(id)?.get_secret().map_err(|_| CREDENTIAL)?,
    ))
}
pub fn remove_credential(id: &str) {
    if let Ok(item) = entry(id) {
        let _ = item.delete_credential();
    }
}
