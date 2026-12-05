use super::{Block, Rect};
use regex::Regex;
use std::{collections::HashMap, sync::LazyLock};

static MENTION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r"(?i)\b(fig(?:ure)?\.?|table|eq(?:uation)?\.?)\s*(?:\(([0-9]+)\)|([0-9]+|[ivxlcdm]+)\b)|\[(\d+)\]|\b([A-Z][a-zA-Z'-]+)(?:\s+et\s+al\.?)?[\s,]+\(?((?:19|20)\d{2}[a-z]?)\b"
).unwrap()
});
static CAPTION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^\s*(fig(?:ure)?\.?|table)\s+([0-9]+|[ivxlcdm]+)\s*(?:[.:–—]|\s*$)").unwrap()
});
static EQUATION: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\((\d+)\)\s*$").unwrap());
static BIB_NUMBER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\s*(?:\[(\d+)\]|(\d+)[.])\s*").unwrap());
static AUTHOR: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\s*([A-Za-z][A-Za-z'-]+)").unwrap());
static YEAR: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\b((?:19|20)\d{2}[a-z]?)\b").unwrap());

pub fn caption(text: &str) -> Option<String> {
    let m = CAPTION.captures(text)?;
    Some(numbered(&m[1], &m[2]))
}

fn numbered(label: &str, number: &str) -> String {
    let kind = match label.to_ascii_lowercase().as_bytes().first() {
        Some(b'f') => "figure",
        Some(b't') => "table",
        _ => "equation",
    };
    format!("{kind}:{}", number.to_ascii_lowercase())
}

pub fn mentions(text: &str) -> impl Iterator<Item = (usize, usize, String)> + '_ {
    MENTION.captures_iter(text).filter_map(|m| {
        let full = m.get(0)?;
        let key = if let Some(kind) = m.get(1) {
            numbered(kind.as_str(), m.get(2).or_else(|| m.get(3))?.as_str())
        } else if let Some(n) = m.get(4) {
            format!("bib:{}", n.as_str())
        } else {
            let author = m.get(5)?.as_str();
            // Require conventional surname casing, even though numeric labels are case insensitive.
            if !author.starts_with(char::is_uppercase) {
                return None;
            }
            format!(
                "author:{}:{}",
                author.to_ascii_lowercase(),
                m.get(6)?.as_str()
            )
        };
        Some((full.start(), full.end(), key))
    })
}

pub fn targets(blocks: &[Block]) -> HashMap<String, Option<&Block>> {
    let mut targets = HashMap::new();
    let mut bibliography = false;
    for block in blocks {
        let text = block.text.trim();
        let heading = text.trim_end_matches(':').to_ascii_lowercase();
        if matches!(
            heading.as_str(),
            "references" | "bibliography" | "literature cited" | "works cited"
        ) {
            bibliography = true;
            continue;
        }
        if block.confidence < 0.55 {
            continue;
        }
        let mut add = |key| {
            targets
                .entry(key)
                .and_modify(|target| *target = None)
                .or_insert(Some(block));
        };
        if let Some(key) = caption(text) {
            add(key);
        }
        if let Some(m) = EQUATION.captures(text) {
            if text.len() < 180 && text.contains(['=', '≈', '≤', '≥']) {
                add(format!("equation:{}", &m[1]));
            }
        }
        if bibliography {
            let mut entry = text;
            if let Some(m) = BIB_NUMBER.captures(text) {
                if let Some(n) = m.get(1).or_else(|| m.get(2)) {
                    add(format!("bib:{}", n.as_str()));
                }
                entry = &text[m.get(0).unwrap().end()..];
            }
            if let (Some(author), Some(year)) = (AUTHOR.captures(entry), YEAR.captures(entry)) {
                add(format!(
                    "author:{}:{}",
                    author[1].to_ascii_lowercase(),
                    &year[1]
                ));
            }
        }
    }
    targets
}

pub fn attach_regions(blocks: &mut [Block], images: &[Rect], rules: &[Rect]) {
    for block in blocks.iter_mut() {
        let Some(key) = caption(&block.text) else {
            continue;
        };
        let caption = block.rect;
        let aligned = |r: Rect| {
            let delta = (r.x + r.w / 2. - caption.x - caption.w / 2.).abs();
            delta < 0.16 && (r.x - caption.x).abs() < 0.18
        };
        if key.starts_with("figure:") {
            let mut nearby = images.iter().copied().filter(|r| {
                let gap = caption.y - r.bottom();
                r.h >= 0.03
                    && r.h <= 0.75
                    && r.w >= 0.08
                    && (-0.003..0.075).contains(&gap)
                    && aligned(*r)
            });
            let first = nearby.next();
            if nearby.next().is_none() {
                block.visual_region = first;
            }
        } else {
            let mut borders: Vec<Rect> = rules
                .iter()
                .copied()
                .filter(|r| {
                    (caption.bottom() - 0.003..caption.bottom() + 0.4).contains(&r.y) && aligned(*r)
                })
                .collect();
            borders.sort_by(|a, b| a.y.total_cmp(&b.y));
            if let Some(top) = borders.first().filter(|r| r.y - caption.bottom() < 0.055) {
                let bottom = borders.iter().rev().find(|r| {
                    (r.x - top.x).abs() < 0.006
                        && (r.w - top.w).abs() < 0.008
                        && r.y - top.y >= 0.025
                });
                if let Some(bottom) = bottom {
                    // Extra similarly sized tables below the caption make the lower edge ambiguous.
                    if borders.len() <= 3 {
                        block.visual_region = Some(Rect {
                            x: top.x,
                            y: top.y,
                            w: top.w,
                            h: bottom.bottom() - top.y,
                        });
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn block(text: &str, page_index: u32) -> Block {
        Block {
            id: format!("p{page_index}-{text}"),
            page_index,
            text: text.into(),
            rect: Rect {
                x: 0.1,
                y: 0.6,
                w: 0.4,
                h: 0.02,
            },
            kind: "paragraph".into(),
            level: 0,
            confidence: 0.9,
            html_paragraph: None,
            visual_region: None,
            offsets: vec![],
            lines: vec![],
            sentences: vec![],
        }
    }

    #[test]
    fn resolves_numbered_equations_and_bibliography_across_pages() {
        let text = "See Eq. (5), Table II, [12] and Smith et al. (2002).";
        let keys: Vec<_> = mentions(text).map(|(_, _, key)| key).collect();
        assert_eq!(
            keys,
            ["equation:5", "table:ii", "bib:12", "author:smith:2002"]
        );
        let blocks = [
            block(text, 0),
            block("x = y (5)", 3),
            block("Table II. Measured results", 4),
            block("References", 6),
            block("[12] Smith and Lee (2002). Example.", 7),
        ];
        let index = targets(&blocks);
        assert_eq!(index["equation:5"].unwrap().page_index, 3);
        assert_eq!(index["table:ii"].unwrap().page_index, 4);
        assert_eq!(index["bib:12"].unwrap().page_index, 7);
        assert_eq!(index["author:smith:2002"].unwrap().page_index, 7);
    }

    #[test]
    fn refuses_ambiguous_captions_and_crops_only_unique_aligned_image() {
        let mut blocks = [
            block("Figure 1. Chart", 0),
            block("Figure 1. Same label", 1),
        ];
        assert!(targets(&blocks)["figure:1"].is_none());
        let region = Rect {
            x: 0.1,
            y: 0.24,
            w: 0.4,
            h: 0.33,
        };
        attach_regions(&mut blocks[..1], &[region, region], &[]);
        assert!(blocks[0].visual_region.is_none());
        attach_regions(&mut blocks[..1], &[region], &[]);
        assert!(blocks[0].visual_region.is_some());
    }
}
