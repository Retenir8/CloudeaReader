use cloudea_reader::storage::{
    fault,
    library::{validate, Metadata, LIMIT},
    Fault, Result,
};
use regex::Regex;
use reqwest::{
    blocking::{Client, Response},
    redirect::Policy,
    Url,
};
use serde_json::Value;
use std::{io::Read, sync::LazyLock, time::Duration};

const NETWORK: Fault = fault("IMPORT_NETWORK", "无法获取远程文献，请检查网络或稍后重试");
const KEY: Fault = fault(
    "INVALID_IDENTIFIER",
    "请输入有效的 arXiv 编号、DOI 或对应链接",
);
static ARXIV: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:[0-9]{2}(?:0[1-9]|1[012])\.[0-9]{4,5}|[a-z][a-z.-]*/[0-9]{2}(?:0[1-9]|1[012])[0-9]{3})(?:v[1-9][0-9]*)?$").unwrap()
});
static DOI: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"^10\.[0-9]{4,9}/[^\s"<>]+$"#).unwrap());
enum Identifier {
    Arxiv(String),
    Doi(String),
}
fn identifier(input: &str) -> Result<Identifier> {
    let mut s = input.trim().to_lowercase();
    if s.len() > 350 {
        return Err(KEY);
    }
    if s.starts_with("https://") || s.starts_with("http://") {
        let url = Url::parse(&s).map_err(|_| KEY)?;
        let path = url.path().trim_start_matches('/');
        s = match url.host_str() {
            Some("arxiv.org" | "www.arxiv.org" | "export.arxiv.org") => path
                .strip_prefix("abs/")
                .or_else(|| path.strip_prefix("pdf/"))
                .or_else(|| path.strip_prefix("html/"))
                .ok_or(KEY)?
                .trim_end_matches(".pdf")
                .into(),
            Some("doi.org" | "dx.doi.org") => urlencoding_decode(path)?,
            _ => return Err(KEY),
        };
    }
    let s = s
        .trim_start_matches("arxiv:")
        .trim_start_matches("doi:")
        .trim();
    if ARXIV.is_match(s) {
        Ok(Identifier::Arxiv(s.into()))
    } else if DOI.is_match(s) && !s.chars().any(char::is_control) {
        Ok(Identifier::Doi(s.into()))
    } else {
        Err(KEY)
    }
}
fn urlencoding_decode(s: &str) -> Result<String> {
    percent_encoding::percent_decode_str(s)
        .decode_utf8()
        .map(|s| s.into_owned())
        .map_err(|_| KEY)
}
pub fn limited(
    mut response: impl Read,
    max: usize,
    check: &impl Fn() -> Result<()>,
) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    let mut chunk = [0; 64 * 1024];
    loop {
        check()?;
        let n = response.read(&mut chunk).map_err(|_| NETWORK)?;
        if n == 0 {
            break;
        }
        if bytes.len() + n > max {
            return Err(cloudea_reader::storage::library::SIZE);
        }
        bytes.extend_from_slice(&chunk[..n]);
    }
    Ok(bytes)
}
fn get(client: &Client, url: Url, max: usize, check: &impl Fn() -> Result<()>) -> Result<Vec<u8>> {
    check()?;
    let r = client
        .get(url)
        .send()
        .and_then(Response::error_for_status)
        .map_err(|_| NETWORK)?;
    if r.content_length().is_some_and(|n| n > max as u64) {
        return Err(cloudea_reader::storage::library::SIZE);
    }
    limited(r, max, check)
}
fn api(base: &str) -> Url {
    Url::parse(base).expect("static endpoint")
}
pub fn fetch(input: &str, check: &impl Fn() -> Result<()>) -> Result<(Metadata, Option<Vec<u8>>)> {
    let id = identifier(input)?;
    check()?;
    let client = Client::builder()
        .https_only(true)
        .user_agent("CloudeaReader/0.1")
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(35))
        .redirect(Policy::custom(|a| {
            let u = a.url();
            if a.previous().len() < 4
                && u.scheme() == "https"
                && matches!(
                    u.host_str(),
                    Some(
                        "arxiv.org"
                            | "www.arxiv.org"
                            | "api.crossref.org"
                            | "www.ebi.ac.uk"
                            | "europepmc.org"
                    )
                )
            {
                a.follow()
            } else {
                a.stop()
            }
        }))
        .build()
        .map_err(|_| NETWORK)?;
    match id {
        Identifier::Arxiv(id) => {
            let pdf = get(
                &client,
                api(&format!("https://arxiv.org/pdf/{id}")),
                LIMIT,
                check,
            )?;
            validate(&pdf)?;
            check()?;
            let html_text = get(
                &client,
                api(&format!("https://arxiv.org/html/{id}")),
                4 * 1024 * 1024,
                check,
            )
            .ok()
            .and_then(|b| String::from_utf8(b).ok())
            .map(|s| safe_paragraphs(&s))
            .unwrap_or_default();
            check()?;
            let html = !html_text.is_empty();
            Ok((
                Metadata {
                    title: format!("arXiv {id}"),
                    identifier: Some(format!("arXiv:{id}")),
                    html,
                    html_text,
                    ..Default::default()
                },
                Some(pdf),
            ))
        }
        Identifier::Doi(doi) => {
            let mut url = api("https://api.crossref.org/works");
            url.path_segments_mut().unwrap().push(&doi);
            let data: Value = serde_json::from_slice(&get(&client, url, 2 * 1024 * 1024, check)?)
                .map_err(|_| NETWORK)?;
            let m = &data["message"];
            let title = m["title"][0]
                .as_str()
                .unwrap_or(&doi)
                .chars()
                .take(1000)
                .collect();
            let authors = m["author"]
                .as_array()
                .into_iter()
                .flatten()
                .take(100)
                .map(|a| {
                    [
                        a["given"].as_str(),
                        a["family"].as_str(),
                        a["name"].as_str(),
                    ]
                    .into_iter()
                    .flatten()
                    .collect::<Vec<_>>()
                    .join(" ")
                })
                .collect::<Vec<_>>()
                .join(", ");
            let mut meta = Metadata {
                title,
                authors,
                year: m
                    .pointer("/issued/date-parts/0/0")
                    .and_then(Value::as_u64)
                    .and_then(|n| u32::try_from(n).ok()),
                identifier: Some(doi.clone()),
                ..Default::default()
            };
            let lookup = || -> Result<Option<Vec<u8>>> {
                // PLOS ONE publishes the version of record directly as an open PDF.
                if doi
                    .strip_prefix("10.1371/journal.pone.")
                    .is_some_and(|suffix| {
                        !suffix.is_empty() && suffix.bytes().all(|b| b.is_ascii_digit())
                    })
                {
                    let mut publisher = api("https://journals.plos.org/plosone/article/file");
                    publisher
                        .query_pairs_mut()
                        .append_pair("id", &doi)
                        .append_pair("type", "printable");
                    if let Ok(bytes) = get(&client, publisher, LIMIT, check) {
                        if validate(&bytes).is_ok() {
                            return Ok(Some(bytes));
                        }
                    }
                    check()?;
                }
                let mut url = api("https://www.ebi.ac.uk/europepmc/webservices/rest/search");
                url.query_pairs_mut()
                    .append_pair("query", &format!("DOI:\"{doi}\" AND OPEN_ACCESS:Y"))
                    .append_pair("format", "json")
                    .append_pair("pageSize", "5");
                let results: Value =
                    serde_json::from_slice(&get(&client, url, 1024 * 1024, check)?)
                        .map_err(|_| NETWORK)?;
                for hit in results["resultList"]["result"]
                    .as_array()
                    .into_iter()
                    .flatten()
                {
                    if !hit["doi"]
                        .as_str()
                        .is_some_and(|d| d.eq_ignore_ascii_case(&doi))
                        || hit["isOpenAccess"] != "Y"
                    {
                        continue;
                    }
                    if let Some(pmc) = hit["pmcid"].as_str().filter(|s| {
                        s.strip_prefix("PMC")
                            .is_some_and(|n| !n.is_empty() && n.bytes().all(|c| c.is_ascii_digit()))
                    }) {
                        let b = get(
                            &client,
                            api(&format!("https://europepmc.org/articles/{pmc}?pdf=render")),
                            LIMIT,
                            check,
                        )?;
                        validate(&b)?;
                        return Ok(Some(b));
                    }
                }
                Ok(None)
            };
            let pdf = match lookup() {
                Ok(b) => b,
                Err(_) => {
                    check()?;
                    None
                }
            };
            if pdf.is_none() {
                meta.warning = "已保存题录，可补充本地 PDF 或重试开放全文查询".into()
            }
            Ok((meta, pdf))
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn identifiers_and_limits() {
        for s in [
            "arXiv:1706.03762v7",
            "https://arxiv.org/pdf/hep-th/9901001.pdf",
            "https://doi.org/10.1234/a%2Fb",
        ] {
            assert!(identifier(s).is_ok())
        }
        for s in [
            "https://example.org/pdf/1706.03762",
            "1700.12345",
            "10.x/no",
            "http://localhost/a",
        ] {
            assert!(identifier(s).is_err())
        }
        assert!(limited(&[0u8; 4][..], 3, &|| Ok(())).is_err());
    }
}
#[cfg(test)]
mod live {
    use super::*;
    #[test]
    #[ignore = "explicit live provider check"]
    fn arxiv_pdf() {
        let (m, b) = fetch("1706.03762", &|| Ok(())).unwrap();
        println!(
            "arXiv HTML available: {}, PDF bytes: {}",
            m.html,
            b.unwrap().len()
        );
    }
    #[test]
    #[ignore = "explicit live provider check"]
    fn crossref_and_open_pdf() {
        let (m, b) = fetch("10.1371/journal.pone.0000308", &|| Ok(())).unwrap();
        assert!(!m.authors.is_empty());
        println!(
            "DOI title: {}, PDF bytes: {}",
            m.title,
            b.as_ref().map_or(0, Vec::len)
        );
        assert!(b.is_some());
    }
}

fn safe_paragraphs(html: &str) -> Vec<String> {
    let document = dom_query::Document::from(html);
    document
        .select("script,style,iframe,nav,form,object,svg,template")
        .remove();
    document
        .select("article p,article h2,article h3")
        .iter()
        .take(20000)
        .map(|el| el.text().split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|s| !s.is_empty() && s.len() < 32000)
        .collect()
}
