use super::overlaps_columns;
use crate::parser::{Glyph, Rect};

#[derive(Clone, Copy)]
struct Cell {
    rect: Rect,
    chars: usize,
    numeric: bool,
}

#[derive(Default)]
pub struct TableRows(Vec<Vec<Cell>>);

impl TableRows {
    pub fn from_glyphs(glyphs: &[Glyph]) -> Self {
        if !glyphs.iter().any(|glyph| glyph.ch == '表')
            && !glyphs.windows(5).any(|glyphs| {
                glyphs
                    .iter()
                    .zip("table".chars())
                    .all(|(glyph, letter)| glyph.ch.eq_ignore_ascii_case(&letter))
            })
        {
            return Self::default();
        }
        let mut glyphs: Vec<_> = glyphs.iter().filter(|glyph| glyph.rect.valid()).collect();
        glyphs.sort_by(|a, b| a.baseline.total_cmp(&b.baseline));
        let mut rows = Vec::new();
        for line in glyphs.chunk_by(|a, b| {
            (a.baseline - b.baseline).abs() <= (a.rect.h.min(b.rect.h) * 0.3).clamp(0.0015, 0.004)
        }) {
            let mut line = line.to_vec();
            line.sort_by(|a, b| a.rect.x.total_cmp(&b.rect.x));
            let mut cells: Vec<Cell> = Vec::new();
            for glyph in line {
                if let Some(cell) = cells.last_mut().filter(|cell| {
                    glyph.rect.x - cell.rect.right() < (glyph.rect.h * 1.25).max(0.016)
                }) {
                    cell.rect = cell.rect.union(glyph.rect);
                    cell.chars += 1;
                    cell.numeric |= glyph.ch.is_numeric();
                } else {
                    cells.push(Cell {
                        rect: glyph.rect,
                        chars: 1,
                        numeric: glyph.ch.is_numeric(),
                    });
                }
            }
            rows.push(cells);
        }
        Self(rows)
    }
}

#[derive(Clone, Copy)]
struct Match {
    region: Rect,
    distance: f32,
    framed: bool,
}

fn orient(rect: Rect, above: bool) -> Rect {
    if above {
        Rect {
            y: 1. - rect.bottom(),
            ..rect
        }
    } else {
        rect
    }
}

fn end_before_label(caption: Rect, labels: &[Rect], above: bool) -> f32 {
    labels
        .iter()
        .map(|rect| orient(*rect, above))
        .filter(|rect| rect.y >= caption.bottom() && overlaps_columns(caption, *rect))
        .map(|rect| rect.y)
        .fold(1., f32::min)
}

fn aligned(a: &[Cell], b: &[Cell]) -> bool {
    let mut next = 0;
    let mut matches = 0;
    for a in a {
        if let Some(index) = b[next..].iter().position(|b| {
            let ar = a.rect;
            let br = b.rect;
            (ar.x - br.x).abs() < 0.015
                || (ar.right() - br.right()).abs() < 0.015
                || ((ar.x + ar.right()) - (br.x + br.right())).abs() < 0.024
        }) {
            next += index + 1;
            matches += 1;
        }
        if matches == 2 {
            return true;
        }
    }
    false
}

fn bounds(cells: &[Cell]) -> Option<Rect> {
    cells.iter().map(|cell| cell.rect).reduce(Rect::union)
}

fn compatible_edge(edge: Rect, body: Rect) -> bool {
    edge.x <= body.x + 0.015 && edge.right() >= body.right() - 0.015 && edge.w <= body.w + 0.33
}

fn padded(region: Rect) -> Rect {
    let x = (region.x - 0.005).max(0.);
    let y = (region.y - 0.004).max(0.);
    Rect {
        x,
        y,
        w: (region.right() + 0.005).min(1.) - x,
        h: (region.bottom() + 0.004).min(1.) - y,
    }
}

fn include_repeated_rows(
    mut region: Rect,
    rows: &TableRows,
    previous: &[Cell],
    pieces: &[Rect],
    stop: f32,
    above: bool,
) -> Rect {
    for index in 0..rows.0.len() {
        let row = &rows.0[if above {
            rows.0.len() - index - 1
        } else {
            index
        }];
        let cells: Vec<_> = row
            .iter()
            .map(|cell| Cell {
                rect: orient(cell.rect, above),
                ..*cell
            })
            .filter(|cell| {
                let r = cell.rect;
                r.y >= region.bottom() - 0.003
                    && r.y - region.bottom() <= 0.026
                    && r.bottom() < stop
                    && r.x >= region.x - 0.005
                    && r.right() <= region.right() + 0.005
            })
            .collect();
        if !aligned(previous, &cells) {
            continue;
        }
        let Some(next) = bounds(&cells) else { continue };
        region = region.union(next);
        // Filled or ruled last rows can be separated from the grid by a gap.
        // Only include neighbouring pieces once the row's columns match.
        let min_x = next.x.min(region.x) - 0.012;
        let max_right = region.right() + 0.012;
        for piece in pieces.iter().filter(|piece| {
            piece.x >= min_x
                && piece.right() <= max_right
                && piece.y <= next.bottom() + 0.004
                && piece.bottom() >= next.y
                && piece.bottom() <= (next.bottom() + 0.034).min(stop)
        }) {
            region = region.union(*piece);
        }
    }
    region
}

fn drawn_grid(
    caption: Rect,
    stop: f32,
    rows: &TableRows,
    graphics: &[Rect],
    above: bool,
) -> Option<Match> {
    let caption = orient(caption, above);
    let start = caption.bottom();
    let mut pieces: Vec<_> = graphics
        .iter()
        .map(|part| orient(*part, above))
        .filter(|part| {
            part.y >= start - 0.004
                && part.bottom() < stop + 0.002
                && part.w <= 0.94
                && part.h <= 0.82
        })
        .collect();
    if pieces.len() > 1600 {
        return None;
    }
    let seed = pieces
        .iter()
        .enumerate()
        .filter(|(_, part)| {
            part.y - start <= 0.09 && part.w >= 0.075 && overlaps_columns(caption, **part)
        })
        .min_by(|(_, a), (_, b)| a.y.total_cmp(&b.y))?
        .0;
    let mut region = pieces.swap_remove(seed);
    loop {
        let expanded = Rect {
            x: region.x - 0.005,
            y: region.y - 0.004,
            w: region.w + 0.01,
            h: region.h + 0.008,
        };
        let Some(index) = pieces.iter().position(|part| expanded.intersects(*part)) else {
            break;
        };
        region = region.union(pieces.swap_remove(index));
        if region.w > 0.97 || region.h > 0.86 {
            return None;
        }
    }
    if region.w < 0.12 || region.h < 0.028 {
        return None;
    }

    // A graphics box alone might be a decoration. Require text that follows
    // at least two of the same columns on two lines inside the connected area.
    let mut seen: Vec<Vec<Cell>> = Vec::new();
    for row in &rows.0 {
        let cells: Vec<_> = row
            .iter()
            .map(|cell| Cell {
                rect: orient(cell.rect, above),
                ..*cell
            })
            .filter(|cell| {
                let r = cell.rect;
                r.y >= region.y - 0.002
                    && r.bottom() <= region.bottom() + 0.002
                    && r.x >= region.x - 0.003
                    && r.right() <= region.right() + 0.003
            })
            .collect();
        if cells.len() < 2 {
            continue;
        }
        if let Some(previous) = seen.iter().find(|previous| aligned(previous, &cells)) {
            let region = include_repeated_rows(region, rows, previous, &pieces, stop, above);
            return Some(Match {
                region: padded(orient(region, above)),
                distance: region.y - start,
                framed: true,
            });
        }
        seen.push(cells);
    }
    None
}

fn find_side(
    caption: Rect,
    labels: &[Rect],
    rows: &TableRows,
    rules: &[Rect],
    graphics: &[Rect],
    above: bool,
    column: Option<(f32, f32)>,
) -> Option<Match> {
    let caption = orient(caption, above);
    let start = caption.bottom();
    let stop = end_before_label(caption, labels, above);
    let lines: Vec<_> = rules
        .iter()
        .map(|rule| orient(*rule, above))
        .filter(|rule| rule.y >= start - 0.002 && rule.y < stop && overlaps_columns(*rule, caption))
        .collect();
    let boxes: Vec<_> = graphics
        .iter()
        .map(|rect| orient(*rect, above))
        .filter(|rect| {
            rect.y >= start - 0.004
                && rect.bottom() <= stop + 0.002
                && rect.y - start <= 0.085
                && rect.w >= 0.12
                && rect.h >= 0.025
                && overlaps_columns(*rect, caption)
        })
        .collect();
    let boundary = lines
        .iter()
        .chain(&boxes)
        .filter(|rect| rect.y - start < 0.085)
        .min_by(|a, b| a.y.total_cmp(&b.y))
        .copied();
    let mut grid: Vec<(Vec<Cell>, Rect)> = Vec::new();
    for index in 0..rows.0.len() {
        let row = &rows.0[if above {
            rows.0.len() - index - 1
        } else {
            index
        }];
        let row: Vec<_> = row
            .iter()
            .map(|cell| Cell {
                rect: orient(cell.rect, above),
                ..*cell
            })
            .filter(|cell| {
                cell.rect.y >= start - 0.003
                    && cell.rect.bottom() < stop
                    && column.is_none_or(|(left, right)| {
                        cell.rect.x >= left && cell.rect.right() <= right
                    })
                    && boundary.is_none_or(|edge| {
                        cell.rect.x >= edge.x - 0.02 && cell.rect.right() <= edge.right() + 0.02
                    })
            })
            .collect();
        if row.is_empty() {
            continue;
        }
        let Some(rect) = bounds(&row) else { continue };
        let compact = row.len() >= 2
            && row
                .iter()
                .all(|cell| boundary.is_some() || (cell.chars <= 42 && cell.rect.w <= 0.27));
        if let Some((previous, last)) = grid.last() {
            if !compact || rect.y - last.bottom() > 0.065 || !aligned(previous, &row) {
                break;
            }
        } else if !compact || !overlaps_columns(caption, rect) {
            // The caption can have a short second line before the first row.
            if rect.y > start + 0.028 && overlaps_columns(caption, rect) {
                return None;
            }
            continue;
        } else if rect.y - start > 0.11 {
            return None;
        }
        grid.push((row, rect));
    }
    let content = grid.iter().map(|(_, rect)| *rect).reduce(Rect::union)?;
    if grid.len() < 2 || content.w < 0.08 {
        return None;
    }

    let top = lines
        .iter()
        .copied()
        .filter(|edge| {
            edge.y <= content.y + 0.002
                && content.y - edge.y <= 0.048
                && compatible_edge(*edge, content)
        })
        .min_by(|a, b| a.y.total_cmp(&b.y));
    let bottom = lines
        .iter()
        .copied()
        .filter(|edge| {
            edge.y >= content.bottom() - 0.002
                && edge.y - content.bottom() <= 0.06
                && compatible_edge(*edge, content)
        })
        .min_by(|a, b| a.y.total_cmp(&b.y));
    let outline = boxes
        .iter()
        .copied()
        .filter(|edge| {
            edge.y <= content.y + 0.003
                && content.y - edge.y <= 0.055
                && edge.bottom() >= content.bottom() - 0.003
                && edge.bottom() - content.bottom() <= 0.06
                && compatible_edge(*edge, content)
        })
        .min_by(|a, b| (a.w * a.h).total_cmp(&(b.w * b.h)));
    let framed = outline.is_some() || (top.is_some() && bottom.is_some());
    let numeric_rows = grid
        .iter()
        .filter(|(row, _)| row.iter().any(|cell| cell.numeric))
        .count();
    if !framed
        && numeric_rows < 2
        && (grid.len() < 3
            || grid
                .iter()
                .all(|(row, _)| row.len() < 3 && row.iter().any(|cell| cell.chars > 24)))
    {
        return None;
    }

    let region = top
        .into_iter()
        .chain(bottom)
        .chain(outline)
        .fold(content, Rect::union);
    let previous = &grid.last()?.0;
    let neighbouring = graphics
        .iter()
        .map(|piece| orient(*piece, above))
        .collect::<Vec<_>>();
    let region = include_repeated_rows(region, rows, previous, &neighbouring, stop, above);
    Some(Match {
        region: padded(orient(region, above)),
        distance: region.y - start,
        framed,
    })
}

pub(super) fn region(
    caption: Rect,
    labels: &[Rect],
    rows: &TableRows,
    rules: &[Rect],
    graphics: &[Rect],
) -> Option<Rect> {
    let column = if caption.right() <= 0.51 {
        Some((0., 0.52))
    } else if caption.x >= 0.49 {
        Some((0.48, 1.))
    } else {
        None
    };
    let locate = |above| {
        let stop = end_before_label(orient(caption, above), labels, above);
        drawn_grid(caption, stop, rows, graphics, above)
            .or_else(|| find_side(caption, labels, rows, rules, graphics, above, None))
            .or_else(|| {
                column.and_then(|column| {
                    find_side(caption, labels, rows, rules, graphics, above, Some(column))
                })
            })
    };
    let below = locate(false);
    let above = locate(true);
    match (below, above) {
        (Some(a), Some(b)) if a.framed != b.framed => {
            Some(if a.framed { a.region } else { b.region })
        }
        (Some(a), Some(b)) if (a.distance - b.distance).abs() > 0.025 => {
            Some(if a.distance < b.distance {
                a.region
            } else {
                b.region
            })
        }
        (Some(_), Some(_)) => None,
        (one, other) => one.or(other).map(|candidate| candidate.region),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drawing_below_caption_is_not_mistaken_for_a_partial_table_above() {
        let make_rect = |x, y, w, h| Rect { x, y, w, h };
        let rows = TableRows(
            (0..7)
                .map(|index| {
                    [0.18, 0.51, 0.71]
                        .into_iter()
                        .map(|x| Cell {
                            rect: make_rect(x, 0.454 + index as f32 * 0.025, 0.045, 0.01),
                            chars: 6,
                            numeric: true,
                        })
                        .collect()
                })
                .collect(),
        );
        let graphics: Vec<_> = (0..7)
            .map(|index| make_rect(0.16, 0.447 + index as f32 * 0.025, 0.68, 0.024))
            .collect();
        let caption = make_rect(0.16, 0.393, 0.63, 0.014);
        let crop = region(caption, &[caption], &rows, &[], &graphics).expect("complete grid");
        assert!(crop.y < 0.447 && crop.bottom() >= 0.621);
        assert!(crop.x < 0.16 && crop.right() >= 0.839);
    }
}
