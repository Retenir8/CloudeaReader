use serde::{Deserialize, Serialize};
pub mod references;
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct Rect {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}
impl Rect {
    pub fn valid(self) -> bool {
        self.x >= 0.
            && self.y >= 0.
            && self.w > 0.
            && self.h > 0.
            && self.right() <= 1.0001
            && self.bottom() <= 1.0001
    }
    pub fn intersects(self, other: Self) -> bool {
        self.x < other.right()
            && other.x < self.right()
            && self.y < other.bottom()
            && other.y < self.bottom()
    }
    fn right(self) -> f32 {
        self.x + self.w
    }
    fn bottom(self) -> f32 {
        self.y + self.h
    }
    fn union(self, r: Self) -> Self {
        let x = self.x.min(r.x);
        let y = self.y.min(r.y);
        Self {
            x,
            y,
            w: self.right().max(r.right()) - x,
            h: self.bottom().max(r.bottom()) - y,
        }
    }
}
pub struct Glyph {
    pub ch: char,
    pub baseline: f32,
    pub offset: u32,
    pub rect: Rect,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Block {
    pub id: String,
    pub page_index: u32,
    pub text: String,
    pub rect: Rect,
    pub kind: String,
    pub level: u8,
    pub confidence: f32,
    #[serde(default)]
    pub html_paragraph: Option<u32>,
    #[serde(default)]
    pub visual_region: Option<Rect>,
    pub offsets: Vec<u32>,
    pub lines: Vec<(u32, Rect)>,
    pub sentences: Vec<(u32, u32)>,
}
#[derive(Serialize, Deserialize)]
pub struct Parsed {
    pub pages: u32,
    pub blocks: Vec<Block>,
}
struct Line {
    rect: Rect,
    text: String,
    map: Vec<u32>,
}
fn kind(s: &str) -> (&'static str, u8) {
    let low = s.trim().to_ascii_lowercase();
    if low.starts_with("figure ") || low.starts_with("fig. ") {
        return ("figure", 0);
    }
    if low.starts_with("table ") {
        return ("table", 0);
    }
    if low.starts_with('[') && low.find(']').is_some_and(|i| i < 6) {
        return ("reference", 0);
    }
    if low.len() < 100
        && ([
            "abstract",
            "references",
            "introduction",
            "discussion",
            "conclusion",
            "methods",
            "results",
            "acknowledgments",
        ]
        .contains(&low.as_str())
            || low.split_whitespace().next().is_some_and(|t| {
                t.trim_end_matches('.')
                    .split('.')
                    .all(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
            }) && low.contains(' '))
    {
        return (
            "heading",
            low.split_whitespace().next().map_or(1, |s| {
                (s.trim_end_matches('.').matches('.').count() + 1).min(4) as u8
            }),
        );
    }
    if low.ends_with(')')
        && low
            .rfind('(')
            .is_some_and(|i| low[i + 1..low.len() - 1].parse::<u32>().is_ok())
    {
        return ("equation", 0);
    }
    ("paragraph", 0)
}
fn sentences(text: &str) -> Vec<(u32, u32)> {
    let chars: Vec<char> = text.chars().collect();
    let mut result = Vec::new();
    let mut start = 0;
    for (i, c) in chars.iter().enumerate() {
        if !matches!(c, '.' | '?' | '!') || chars.get(i + 1).is_some_and(|v| !v.is_whitespace()) {
            continue;
        }
        let word: String = chars[..=i]
            .iter()
            .rev()
            .take_while(|v| !v.is_whitespace())
            .copied()
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect();
        if ["fig.", "eq.", "dr.", "al.", "e.g.", "i.e.", "vs."]
            .contains(&word.to_ascii_lowercase().as_str())
        {
            continue;
        }
        result.push((start as u32, (i + 1) as u32));
        start = i + 1;
        while start < chars.len() && chars[start].is_whitespace() {
            start += 1
        }
    }
    if start < chars.len() {
        result.push((start as u32, chars.len() as u32))
    }
    result
}
pub fn layout(index: u32, mut glyphs: Vec<Glyph>) -> Vec<Block> {
    let blanks: std::collections::HashSet<u32> = glyphs
        .iter()
        .filter(|g| g.ch.is_whitespace())
        .map(|g| g.offset)
        .collect();
    glyphs
        .retain(|g| !g.ch.is_whitespace() && !g.ch.is_control() && g.rect.w > 0. && g.rect.h > 0.);
    // PDFium reports raised citations and subscripts on a separate baseline.
    // Keep their real bounds and source offsets, grouping only consecutive
    // smaller glyphs attached horizontally to a normal-sized character.
    let mut base: Option<(Rect, f32)> = None;
    let mut prior_end = 0.;
    for glyph in &mut glyphs {
        let attached = base.is_some_and(|(rect, baseline)| {
            let shift = (glyph.baseline - baseline).abs();
            let gap = glyph.rect.x - prior_end;
            glyph.rect.h <= rect.h * 0.86
                && shift > rect.h * 0.23
                && shift <= rect.h * 0.95
                && glyph.rect.y < rect.bottom()
                && glyph.rect.bottom() > rect.y
                && gap >= -glyph.rect.w * 0.45
                && gap <= rect.w.max(glyph.rect.w) * 1.15
        });
        if attached {
            glyph.baseline = base.unwrap().1;
        } else {
            base = Some((glyph.rect, glyph.baseline));
        }
        prior_end = glyph.rect.right();
    }
    glyphs.sort_by(|a, b| a.baseline.total_cmp(&b.baseline));
    let mut rows: Vec<Vec<Glyph>> = Vec::new();
    for g in glyphs {
        let same = rows
            .last()
            .and_then(|r| r.first())
            .is_some_and(|f| (f.baseline - g.baseline).abs() < f.rect.h.max(g.rect.h) * 0.35);
        if !same {
            rows.push(Vec::new())
        }
        rows.last_mut().unwrap().push(g)
    }
    let mut lines = Vec::new();
    for mut row in rows {
        row.sort_by(|a, b| a.rect.x.total_cmp(&b.rect.x));
        let mut current: Option<Line> = None;
        for g in row {
            if current.as_ref().is_some_and(|l| {
                let gap = g.rect.x - l.rect.right();
                let middle = (g.rect.x + l.rect.right()) * 0.5;
                gap > 0.045 || ((0.33..0.68).contains(&middle) && gap > 0.018)
            }) {
                lines.push(current.take().unwrap())
            }
            let line = current.get_or_insert_with(|| Line {
                rect: g.rect,
                text: String::new(),
                map: Vec::new(),
            });
            if !line.text.ends_with(' ')
                && !g.ch.is_whitespace()
                && !line.text.is_empty()
                && (g.offset.checked_sub(1).is_some_and(|i| blanks.contains(&i))
                    || (line.map.last().is_some_and(|i| i + 1 != g.offset)
                        && !g.ch.is_ascii_punctuation()
                        && g.rect.x - line.rect.right() > g.rect.w.max(0.002) * 0.65))
            {
                line.text.push(' ');
                line.map.push(g.offset)
            }
            line.rect = line.rect.union(g.rect);
            line.text.push(g.ch);
            line.map.push(g.offset)
        }
        if let Some(l) = current {
            lines.push(l)
        }
    }
    // Infer the gutter from pairs sharing a baseline. A lone short title is
    // insufficient evidence for a second column.
    let mut gutters: Vec<f32> = lines
        .windows(2)
        .filter_map(|pair| {
            let (l, r) = (pair[0].rect, pair[1].rect);
            let midpoint = (l.right() + r.x) / 2.;
            ((l.y - r.y).abs() < l.h.max(r.h) * 0.55
                && l.w > 0.12
                && r.w > 0.12
                && r.x - l.right() > 0.018
                && (0.34..0.68).contains(&midpoint))
            .then_some(midpoint)
        })
        .collect();
    gutters.sort_by(f32::total_cmp);
    let two = gutters.len() >= 3;
    let gutter = gutters.get(gutters.len() / 2).copied().unwrap_or(0.5);
    let left = |l: &Line| l.rect.right() <= gutter + 0.008;
    let right = |l: &Line| l.rect.x >= gutter - 0.008;
    if two {
        let mut from = 0;
        for i in 0..=lines.len() {
            if i == lines.len() || (!left(&lines[i]) && !right(&lines[i])) {
                lines[from..i].sort_by_key(|l| right(l));
                from = i + 1
            }
        }
    }
    let mut blocks: Vec<Block> = Vec::new();
    let mut previous: Option<Rect> = None;
    for line in lines {
        let text = line.text.trim();
        if text.is_empty() {
            continue;
        }
        let trim = line.text.chars().take_while(|c| c.is_whitespace()).count();
        let map = &line.map[trim..trim + text.chars().count()];
        let (category, level) = kind(text);
        let join = previous.is_some_and(|r| {
            line.rect.y > r.y
                && line.rect.y - r.bottom() < r.h * 0.85
                && (line.rect.x - r.x).abs() < 0.04
        }) && category == "paragraph"
            && blocks.last().is_some_and(|b| b.kind == "paragraph");
        previous = Some(line.rect);
        if join {
            let b = blocks.last_mut().unwrap();
            if b.text.ends_with('-') && text.starts_with(char::is_lowercase) {
                b.text.pop();
                b.offsets.pop();
            } else {
                b.text.push(' ');
                b.offsets.push(map[0]);
            }
            b.lines.push((b.offsets.len() as u32, line.rect));
            b.text.push_str(text);
            b.offsets.extend_from_slice(map);
            b.rect = b.rect.union(line.rect)
        } else {
            blocks.push(Block {
                id: format!("p{index}-c{}", map[0]),
                page_index: index,
                text: text.into(),
                rect: line.rect,
                kind: category.into(),
                level,
                confidence: if two { 0.82 } else { 0.9 },
                offsets: map.to_vec(),
                lines: vec![(0, line.rect)],
                sentences: vec![],
                html_paragraph: None,
                visual_region: None,
            })
        }
    }
    // Use the original page when extraction consists mostly of isolated runs,
    // or when the font maps glyphs to replacement/private-use code points.
    let chars: usize = blocks.iter().map(|b| b.text.chars().count()).sum();
    let damaged = blocks
        .iter()
        .flat_map(|b| b.text.chars())
        .filter(|c| *c == '\u{fffd}' || ('\u{e000}'..='\u{f8ff}').contains(c))
        .count();
    let fragments = blocks.iter().filter(|b| b.text.chars().count() < 4).count();
    let sparse = blocks
        .iter()
        .flat_map(|b| b.text.chars())
        .filter(|c| c.is_alphanumeric())
        .take(12)
        .count()
        < 12;
    let uncertain = sparse
        || (chars > 0 && damaged * 100 > chars)
        || (blocks.len() > 12 && fragments * 2 > blocks.len());
    for b in &mut blocks {
        if uncertain {
            b.confidence = 0.35;
        }
        b.sentences = sentences(&b.text)
    }
    blocks
}
impl Parsed {
    pub fn remove_running_heads(&mut self) {
        use std::collections::{HashMap, HashSet};
        if self.pages < 3 {
            return;
        }
        let mut repeated: HashMap<String, HashSet<u32>> = HashMap::new();
        let key = |b: &Block| {
            b.text
                .chars()
                .filter(|c| !c.is_ascii_digit())
                .collect::<String>()
        };
        for b in &self.blocks {
            if b.rect.y < 0.065 || b.rect.bottom() > 0.94 {
                repeated.entry(key(b)).or_default().insert(b.page_index);
            }
        }
        let body_pages: HashSet<_> = self
            .blocks
            .iter()
            .filter(|b| b.rect.y >= 0.065 && b.rect.bottom() <= 0.94)
            .map(|b| b.page_index)
            .collect();
        self.blocks.retain(|b| {
            !body_pages.contains(&b.page_index)
                || !(b.rect.y < 0.065 || b.rect.bottom() > 0.94)
                || repeated
                    .get(&key(b))
                    .is_none_or(|v| v.len() < 3 || v.len() * 2 < self.pages as usize)
        });
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn columns_and_offsets() {
        let mut glyphs = Vec::new();
        for row in 0..3 {
            for (x, ch) in [(0.1, '左'), (0.7, '右')] {
                glyphs.push(Glyph {
                    ch,
                    offset: glyphs.len() as u32,
                    baseline: 0.22 + row as f32 * 0.08,
                    rect: Rect {
                        x,
                        y: 0.2 + row as f32 * 0.08,
                        w: 0.18,
                        h: 0.02,
                    },
                })
            }
        }
        let blocks = layout(0, glyphs);
        assert_eq!(
            blocks.iter().map(|b| b.text.as_str()).collect::<String>(),
            "左左左右右右"
        );
        assert_eq!(blocks[3].offsets, [1]);
    }
    #[test]
    fn raised_citation_stays_between_its_source_characters() {
        let glyphs = [
            ('A', 0.10, 0.2, 0.02),
            ('3', 0.11, 0.19, 0.012),
            ('4', 0.12, 0.19, 0.012),
            ('B', 0.13, 0.2, 0.02),
            ('C', 0.1, 0.24, 0.02),
        ]
        .into_iter()
        .enumerate()
        .map(|(offset, (ch, x, baseline, h))| Glyph {
            ch,
            baseline,
            offset: offset as u32,
            rect: Rect {
                x,
                y: baseline - h,
                w: 0.01,
                h,
            },
        })
        .collect();
        let blocks = layout(0, glyphs);
        assert_eq!(blocks[0].text, "A34B");
        assert_eq!(blocks[0].offsets, [0, 1, 2, 3]);
        assert_eq!(blocks[1].text, "C");
    }
    #[test]
    fn sentence_abbreviation() {
        assert_eq!(sentences("See Fig. 2. Yes!"), [(0, 11), (12, 16)])
    }
}
