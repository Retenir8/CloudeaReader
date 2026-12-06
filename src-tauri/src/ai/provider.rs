use super::{config::Protocol, Prepared, MAX_OUTPUT};
use crate::storage::{fault, Fault, Result};
use reqwest::{Client, RequestBuilder};
use serde_json::{json, Value};
use std::time::Duration;

const STREAM: Fault = fault("AI_STREAM", "模型服务返回了异常或中断的流");
const CONNECTION: Fault = fault("AI_CONNECTION", "无法连接模型服务，请检查网络和服务地址");
const TIMEOUT: Fault = fault("AI_TIMEOUT", "模型服务响应超时");
const AUTH: Fault = fault("AI_AUTH", "模型服务拒绝认证，请检查 API Key");
const LIMIT: Fault = fault("AI_LIMIT", "模型服务限流或配额不足，请稍后手动重试");

pub struct Chunk {
    pub text: String,
    pub usage: Option<(u64, u64)>,
    finished: bool,
}

pub trait LlmProvider: Send + Sync {
    fn request(
        &self,
        client: &Client,
        plan: &Prepared,
        secret: Option<&[u8]>,
    ) -> Result<RequestBuilder>;
    fn chunk(&self, event: &Value) -> Chunk;
}
struct Compatible;
struct Gemini;

impl LlmProvider for Compatible {
    fn request(
        &self,
        client: &Client,
        plan: &Prepared,
        secret: Option<&[u8]>,
    ) -> Result<RequestBuilder> {
        let profile = &plan.config.profile;
        let user_content = plan.image.as_ref().map_or_else(
            || json!(plan.prompt),
            |image| {
                json!([
                    { "type": "text", "text": plan.prompt },
                    { "type": "image_url", "image_url": { "url": image.data_url } }
                ])
            },
        );
        let mut body = json!({
            "model": profile.model, "stream": true,
            "messages": [
                { "role": "system", "content": plan.system },
                { "role": "user", "content": user_content }
            ]
        });
        if plan.skill.is_some() {
            body["response_format"] = if profile.protocol == Protocol::Ollama
                && plan.image.is_some()
            {
                json!({ "type": "json_schema", "json_schema": {
                    "name": "figure_reading", "strict": true, "schema": super::skills::figure_schema()
                } })
            } else {
                json!({ "type": "json_object" })
            };
            body["temperature"] = json!(0.2);
        }
        if profile.protocol == Protocol::OpenAi
            && profile.base_url.starts_with("https://api.openai.com/")
        {
            body["max_completion_tokens"] = json!(MAX_OUTPUT);
            body["stream_options"] = json!({"include_usage":true});
        } else {
            body["max_tokens"] = json!(MAX_OUTPUT);
        }
        let mut req = client.post(profile.endpoint()).json(&body);
        if let Some(key) = secret {
            req = req.bearer_auth(std::str::from_utf8(key).map_err(|_| AUTH)?);
        }
        Ok(req)
    }
    fn chunk(&self, event: &Value) -> Chunk {
        Chunk {
            text: event
                .pointer("/choices/0/delta/content")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string(),
            usage: tokens(event.get("usage"), "prompt_tokens", "completion_tokens"),
            finished: event
                .pointer("/choices/0/finish_reason")
                .and_then(Value::as_str)
                .is_some(),
        }
    }
}

impl LlmProvider for Gemini {
    fn request(
        &self,
        client: &Client,
        plan: &Prepared,
        secret: Option<&[u8]>,
    ) -> Result<RequestBuilder> {
        let key = secret.ok_or(AUTH)?;
        let mut parts = vec![json!({ "text": plan.prompt })];
        if let Some(image) = &plan.image {
            parts.push(
                json!({ "inlineData": { "mimeType": "image/jpeg", "data": image.base64() } }),
            );
        }
        let mut generation = json!({ "maxOutputTokens": MAX_OUTPUT });
        if plan.skill.is_some() {
            generation["responseMimeType"] = json!("application/json");
            generation["temperature"] = json!(0.2);
        }
        Ok(client
            .post(plan.config.profile.endpoint())
            .header("x-goog-api-key", key)
            .json(&json!({
                "system_instruction": {"parts":[{"text":plan.system}]},
                "contents": [{"role":"user","parts":parts}],
                "generationConfig": generation
            })))
    }
    fn chunk(&self, event: &Value) -> Chunk {
        Chunk {
            text: event
                .pointer("/candidates/0/content/parts")
                .and_then(Value::as_array)
                .iter()
                .flat_map(|parts| parts.iter())
                .filter(|part| part.get("thought") != Some(&Value::Bool(true)))
                .filter_map(|part| part.get("text").and_then(Value::as_str))
                .collect(),
            usage: tokens(
                event.get("usageMetadata"),
                "promptTokenCount",
                "candidatesTokenCount",
            ),
            finished: event
                .pointer("/candidates/0/finishReason")
                .and_then(Value::as_str)
                .is_some(),
        }
    }
}

fn tokens(value: Option<&Value>, input: &str, output: &str) -> Option<(u64, u64)> {
    let v = value?;
    Some((v.get(input)?.as_u64()?, v.get(output)?.as_u64()?))
}

pub async fn stream(
    plan: &Prepared,
    secret: Option<&[u8]>,
    mut output: impl FnMut(Chunk) -> Result<()>,
) -> Result<()> {
    let client = Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .read_timeout(Duration::from_secs(45))
        .timeout(Duration::from_secs(180))
        .build()
        .map_err(|_| CONNECTION)?;
    let provider: &dyn LlmProvider = match plan.config.profile.protocol {
        Protocol::Gemini => &Gemini,
        _ => &Compatible,
    };
    let transport = |e: reqwest::Error| if e.is_timeout() { TIMEOUT } else { CONNECTION };
    let mut response = provider
        .request(&client, plan, secret)?
        .send()
        .await
        .map_err(transport)?;
    if !response.status().is_success() {
        return Err(match response.status().as_u16() {
            401 | 403 => AUTH,
            429 => LIMIT,
            _ => fault("AI_HTTP", "模型服务未接受请求，请检查地址、模型和配置"),
        });
    }
    let mut buffered = Vec::new();
    let mut data = String::new();
    let mut output_bytes = 0;
    let mut bytes = 0usize;
    let mut finished = false;
    while let Some(chunk) = response.chunk().await.map_err(transport)? {
        bytes += chunk.len();
        if bytes > 4 * 1024 * 1024 {
            return Err(STREAM);
        }
        buffered.extend_from_slice(&chunk);
        let mut consumed = 0;
        for line in buffered.split_inclusive(|b| *b == b'\n') {
            if !line.ends_with(b"\n") {
                break;
            }
            consumed += line.len();
            let value = std::str::from_utf8(line)
                .map_err(|_| STREAM)?
                .trim_end_matches(['\n', '\r']);
            if value.is_empty() && !data.is_empty() {
                if data == "[DONE]" {
                    return if output_bytes > 0 {
                        Ok(())
                    } else {
                        Err(STREAM)
                    };
                }
                let event: Value = serde_json::from_str(&data).map_err(|_| STREAM)?;
                if event.get("error").is_some() {
                    return Err(STREAM);
                }
                let normalized = provider.chunk(&event);
                finished |= normalized.finished;
                output_bytes += normalized.text.len();
                if output_bytes > 32_000 {
                    return Err(STREAM);
                }
                if !normalized.text.is_empty() || normalized.usage.is_some() {
                    output(normalized)?;
                }
                data.clear();
            } else if let Some(value) = value.strip_prefix("data:") {
                if !data.is_empty() {
                    data.push('\n');
                }
                data.push_str(value.strip_prefix(' ').unwrap_or(value));
            }
            if data.len() > 128 * 1024 {
                return Err(STREAM);
            }
        }
        buffered.drain(..consumed);
        if buffered.len() > 128 * 1024 {
            return Err(STREAM);
        }
    }
    if !finished || output_bytes == 0 || !data.is_empty() || !buffered.is_empty() {
        return Err(STREAM);
    }
    Ok(())
}
