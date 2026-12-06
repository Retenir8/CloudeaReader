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

fn merge(a: Rect, b: Rect) -> Rect {
    let x = a.x.min(b.x);
    let y = a.y.min(b.y);
    Rect {
        x,
        y,
        w: a.right().max(b.right()) - x,
        h: a.bottom().max(b.bottom()) - y,
    }
}

fn overlaps_columns(a: Rect, b: Rect) -> bool {
    (a.right().min(b.right()) - a.x.max(b.x)) >= 0.4 * a.w.min(b.w)
}

fn figure_region(caption: Rect, images: &[Rect], graphics: &[Rect], text: &[Rect]) -> Option<Rect> {
    let near = |r: Rect| {
        let gap = caption.y - r.bottom();
        (-0.006..0.12).contains(&gap) && overlaps_columns(caption, r)
    };
    let clear = |r: Rect| {
        !text.iter().any(|t| {
            overlaps_columns(*t, r) && t.y >= r.bottom() - 0.004 && t.bottom() < caption.y - 0.004
        })
    };
    let mut bitmaps = images
        .iter()
        .copied()
        .filter(|r| near(*r) && r.w >= 0.08 && (0.03..=0.75).contains(&r.h) && clear(*r));
    if let Some(first) = bitmaps.next() {
        return bitmaps.next().is_none().then_some(first);
    }
    // The nearest graphic establishes the panel above the caption. Expand only
    // through connected geometry, so a neighbouring column cannot join it.
    let mut candidates: Vec<_> = graphics
        .iter()
        .copied()
        .filter(|r| {
            r.bottom() <= caption.y + 0.006
                && r.y >= caption.y - 0.65
                && r.w < 0.97
                && r.h < 0.72
                && r.intersects(Rect {
                    x: (caption.x - 0.12).max(0.),
                    y: (caption.y - 0.65).max(0.),
                    w: (caption.w + 0.24).min(1.),
                    h: 0.66,
                })
        })
        .collect();
    if candidates.len() > 1000 {
        return None;
    }
    let seed = candidates
        .iter()
        .enumerate()
        .filter(|(_, r)| near(**r) && r.w.max(r.h) >= 0.055)
        .max_by(|(_, a), (_, b)| a.bottom().total_cmp(&b.bottom()))?
        .0;
    let mut region = candidates.swap_remove(seed);
    loop {
        let around = Rect {
            x: region.x - 0.025,
            y: region.y - 0.025,
            w: region.w + 0.05,
            h: region.h + 0.05,
        };
        let Some(next) = candidates.iter().position(|rect| around.intersects(*rect)) else {
            break;
        };
        region = merge(region, candidates.swap_remove(next));
        if region.w > 0.94 || region.h > 0.65 {
            return None;
        }
    }
    (near(region)
        && clear(region)
        && region.w >= 0.09
        && region.h >= 0.04
        && !text.iter().any(|t| {
            t.w >= 0.22
                && t.h >= 0.035
                && t.y < region.bottom() - 0.008
                && t.bottom() > region.y
                && overlaps_columns(*t, region)
        }))
    .then_some(region)
}

pub fn attach_regions(blocks: &mut [Block], images: &[Rect], rules: &[Rect], graphics: &[Rect]) {
    let text: Vec<_> = blocks
        .iter()
        .filter(|b| caption(&b.text).is_none())
        .map(|b| b.rect)
        .collect();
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
            block.visual_region = figure_region(caption, images, graphics, &text);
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
        attach_regions(&mut blocks[..1], &[region, region], &[], &[]);
        assert!(blocks[0].visual_region.is_none());
        attach_regions(&mut blocks[..1], &[region], &[], &[]);
        assert!(blocks[0].visual_region.is_some());
    }
}
