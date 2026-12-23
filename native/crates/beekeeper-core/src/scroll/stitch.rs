//! Puts the frames of a window that scrolls down into one long picture (`src/main/studio/scroll/stitch.ts`). A frame is
//! matched to the one before by the brightness of its rows: what stays in place (a title bar, a sticky header or footer)
//! is left out of the match, and only the rows that newly came into view are added. A part at the left or right edge that
//! does not move with the page (a side bar, the scroll bar) is drawn once, with its background below.

use std::collections::{HashMap, HashSet};

/// Rows of BGRA pixels, the top one first.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Frame {
    pub width: usize,
    pub height: usize,
    pub data: Vec<u8>,
}

impl Frame {
    /// The pixel at `(x, y)` as a word, blue in the lowest byte.
    pub fn word(&self, x: usize, y: usize) -> u32 {
        let at = (y * self.width + x) * 4;
        u32::from_le_bytes([
            self.data[at],
            self.data[at + 1],
            self.data[at + 2],
            self.data[at + 3],
        ])
    }

    fn luminance(&self, x: usize, y: usize) -> u8 {
        let [b, g, r, _] = self.word(x, y).to_le_bytes();
        luma(b, g, r)
    }
}

fn luma(b: u8, g: u8, r: u8) -> u8 {
    ((29 * u32::from(b) + 150 * u32::from(g) + 77 * u32::from(r)) >> 8) as u8
}

/// The content moved up by `offset` rows; `top` and `bottom` rows stayed in place.
#[derive(Debug, Clone, PartialEq)]
pub struct Movement {
    pub offset: usize,
    pub top: usize,
    pub bottom: usize,
    /// For a move: the rows of the next frame (not 0) that go on from the one before, or hold nothing.
    fitting: Vec<u8>,
}

/// A pixel whose brightness differs by more than this is another pixel.
const CHANGED: u8 = 24;
/// Of the rows that say something, at most this share may differ at a match: a hover light, a video, a new header.
const MISMATCH: f64 = 0.3;
/// Offsets whose shares differ by less are equally good (lines that repeat): the expected one is taken.
const TIE: f64 = 0.005;
/// A match beyond a tall band, while the middle stood still, is one only where at most this share differs.
const CLEAR_SHARE: f64 = 0.02;
/// A row or column whose brightness varies by less than this says nothing about where it moved.
const TEXTURE: u8 = 16;
/// Kept off the bottom of every frame but the last, so that a footer that appears later is not copied into the middle.
const FOOTER_SHARE: f64 = 0.25;
/// The rough search compares a row as the means of this many parts of it.
const PARTS: usize = 24;
/// A row that differs more than this (mean brightness) in the rough search counts as this much: a video, a header.
const ROW_CAP: f64 = 24.0;
/// The offsets that the rough search passes on to be looked at closely.
const CANDIDATES: usize = 40;
/// Up to this many columns are looked at closely: every column of a wide screen is not needed.
const FINE_COLUMNS: usize = 1280;
/// An edge strip no wider than this that stays while the page moves is a scroll bar.
const SCROLL_BAR: usize = 40;
/// The thumb of a scroll bar is at least this tall (the smallest of Windows is about 17 px) and this wide.
const MIN_THUMB: usize = 12;
const THUMB_WIDTH: usize = 3;

/// A frame with the brightness of every pixel, row after row: it is looked at twice.
struct Looked {
    frame: Frame,
    luma: Vec<u8>,
}

impl Looked {
    fn new(frame: Frame) -> Self {
        let luma = frame
            .data
            .as_chunks::<4>()
            .0
            .iter()
            .map(|&[b, g, r, _]| luma(b, g, r))
            .collect();
        Looked { frame, luma }
    }
}

/// Two frames as brightness, and the columns that they are compared by.
struct Pair<'a> {
    previous: &'a [u8],
    next: &'a [u8],
    width: usize,
    columns: Vec<usize>,
}

impl Pair<'_> {
    /// Whether row `y` of the next frame looks like row `from` of the previous one.
    fn alike(&self, y: usize, from: usize) -> bool {
        let next = &self.next[y * self.width..][..self.width];
        let previous = &self.previous[from * self.width..][..self.width];
        let mut left = ((self.columns.len() as f64 * 0.002).ceil() as usize).max(2);
        for &x in &self.columns {
            if next[x].abs_diff(previous[x]) > CHANGED {
                if left == 0 {
                    return false;
                }
                left -= 1;
            }
        }
        true
    }
}

fn textured(luma: &[u8], width: usize, y: usize, columns: &[usize]) -> bool {
    let row = &luma[y * width..][..width];
    let (mut low, mut high) = (u8::MAX, 0);
    for &x in columns {
        low = low.min(row[x]);
        high = high.max(row[x]);
    }
    high.saturating_sub(low) >= TEXTURE
}

/// Every row as the mean brightness of `PARTS` parts of it.
fn profile(luma: &[u8], width: usize, columns: &[usize], height: usize) -> Vec<f32> {
    let mut out = vec![0.0f32; height * PARTS];
    for part in 0..PARTS {
        let from = part * columns.len() / PARTS;
        let to = ((part + 1) * columns.len() / PARTS).max(from + 1);
        for y in 0..height {
            let row = &luma[y * width..][..width];
            let sum: u32 = columns[from..to].iter().map(|&x| u32::from(row[x])).sum();
            out[y * PARTS + part] = (f64::from(sum) / (to - from) as f64) as f32;
        }
    }
    out
}

/// Which rows of each frame say something about where the content went.
struct Says {
    previous: Vec<bool>,
    next: Vec<bool>,
}

/// The mean difference of the rows that say something at this offset; None when too few rows say anything.
fn rough_score(
    previous: &[f32],
    next: &[f32],
    says: &Says,
    top: usize,
    end: usize,
    offset: usize,
) -> Option<f64> {
    let mut rows = 0usize;
    let mut total = 0.0;
    for y in top..end.saturating_sub(offset) {
        if !says.next[y] && !says.previous[y + offset] {
            continue;
        }
        let sum: f64 = next[y * PARTS..][..PARTS]
            .iter()
            .zip(&previous[(y + offset) * PARTS..][..PARTS])
            .map(|(&a, &b)| (f64::from(a) - f64::from(b)).abs())
            .sum();
        total += sum.min(ROW_CAP * PARTS as f64);
        rows += 1;
    }
    let enough = ((end - top) as f64 * 0.03).round().max(8.0) as usize;
    (rows >= enough).then(|| total / rows as f64)
}

/// The share of the rows that say something which do not look alike at this offset; None once it is over `most`.
fn mismatch(
    pair: &Pair,
    says: &Says,
    top: usize,
    end: usize,
    offset: usize,
    most: f64,
) -> Option<f64> {
    let compared: Vec<usize> = (top..end.saturating_sub(offset))
        .filter(|&y| says.next[y] || says.previous[y + offset])
        .collect();
    if compared.is_empty() {
        return None;
    }
    let allowed = most * compared.len() as f64;
    let mut different = 0usize;
    for &y in &compared {
        if !pair.alike(y, y + offset) {
            different += 1;
            if different as f64 > allowed {
                return None;
            }
        }
    }
    Some(different as f64 / compared.len() as f64)
}

/// Columns that stay as they are while the rest moves (a side bar, a margin): they say nothing about the offset.
fn moving_columns(pair: &Pair, top: usize, end: usize) -> Vec<usize> {
    let moving: Vec<usize> = pair
        .columns
        .iter()
        .copied()
        .filter(|&x| {
            let mut rows = 0;
            let mut kept = 0;
            for y in (top..end).step_by(2) {
                rows += 1;
                if pair.next[y * pair.width + x].abs_diff(pair.previous[y * pair.width + x]) <= 6 {
                    kept += 1;
                }
            }
            f64::from(kept) < f64::from(rows) * 0.98
        })
        .collect();
    if moving.len() >= 8 {
        moving
    } else {
        pair.columns.clone()
    }
}

fn spread(columns: &[usize], count: usize) -> Vec<usize> {
    if columns.len() <= count {
        return columns.to_vec();
    }
    (0..count)
        .map(|index| columns[index * columns.len() / count])
        .collect()
}

/// How the content moved from one frame to the next; None when they cannot be matched. `expected` picks between equals.
pub fn movement(previous: &Frame, next: &Frame, expected: Option<f64>) -> Option<Movement> {
    moved(
        &Looked::new(previous.clone()),
        &Looked::new(next.clone()),
        expected,
    )
}

fn moved(previous: &Looked, next: &Looked, expected: Option<f64>) -> Option<Movement> {
    let (width, height) = (previous.frame.width, previous.frame.height);
    if next.frame.width != width || next.frame.height != height || width == 0 || height == 0 {
        return None;
    }
    // The scroll bar at the right edge moves against the page.
    let usable = if width > 200 {
        width - ((width as f64 * 0.02).round() as usize).clamp(16, 40)
    } else {
        width
    };
    let pair = Pair {
        previous: &previous.luma,
        next: &next.luma,
        width,
        columns: (0..usable).collect(),
    };

    let same: Vec<bool> = (0..height).map(|y| pair.alike(y, y)).collect();
    if same.iter().filter(|&&same| same).count() as f64 >= height as f64 * 0.998 {
        return Some(Movement {
            offset: 0,
            top: 0,
            bottom: 0,
            fitting: Vec::new(),
        });
    }
    // How far the rows that stay reach from an edge: to 45 % of the frame, and all the way where something stays beyond
    // that.
    let stays = |row: &dyn Fn(usize) -> usize| -> (usize, usize) {
        let mut run = 0;
        while run < height && same[row(run)] {
            run += 1;
        }
        let near = run.min((height as f64 * 0.45).floor() as usize);
        let textured_beyond =
            (near..run).any(|at| textured(pair.previous, width, row(at), &pair.columns));
        (near, if textured_beyond { run } else { near })
    };
    let (top_near, top_far) = stays(&|at| at);
    let (bottom_near, bottom_far) = stays(&|at| height - 1 - at);
    let near = between(&pair, height, top_near, bottom_near, expected);
    if top_far == top_near && bottom_far == bottom_near {
        return near.map(|found| found.movement);
    }
    // A band taller than that (a cookie banner, a big pane): the page may have moved between it and the other edge only.
    // Its rows taken for page would be added again and again.
    let far = between(&pair, height, top_far, bottom_far, expected);
    let Some(far) = far.filter(|far| far.movement.offset != 0) else {
        return near.map(|found| found.movement);
    };
    // Where the middle stood still, only a page that clearly moved past the band is taken to have, not an animation. A
    // tall band leaves a small strip, of which a step leaves little to match.
    let strip = height.saturating_sub(top_far + bottom_far);
    let clear = far.share <= CLEAR_SHARE
        && far.matched as f64 >= (height as f64 * 0.1).min(strip as f64 * 0.25).max(16.0);
    match near {
        Some(near) if near.movement.offset == 0 && !clear => Some(near.movement),
        _ => Some(far.movement),
    }
}

struct Between {
    movement: Movement,
    share: f64,
    matched: usize,
}

/// The movement of the rows between the `top` and `bottom` rows that stay, of two frames of `height` rows.
fn between(
    pair: &Pair,
    height: usize,
    top: usize,
    bottom: usize,
    expected: Option<f64>,
) -> Option<Between> {
    let width = pair.width;
    let end = height.saturating_sub(bottom);
    let moving = moving_columns(pair, top, end);
    let says = Says {
        previous: (0..height)
            .map(|y| textured(pair.previous, width, y, &moving))
            .collect(),
        next: (0..height)
            .map(|y| textured(pair.next, width, y, &moving))
            .collect(),
    };
    let region = end.saturating_sub(top);
    let last = region as i64 - ((region as f64 * 0.12).round() as i64).max(16);
    let rough_previous = profile(pair.previous, width, &moving, height);
    let rough_next = profile(pair.next, width, &moving, height);
    let mut found: Vec<(usize, f64)> = (0..=last)
        .filter_map(|offset| {
            let offset = usize::try_from(offset).ok()?;
            rough_score(&rough_previous, &rough_next, &says, top, end, offset)
                .map(|score| (offset, score))
        })
        .collect();
    found.sort_by(|x, y| x.1.total_cmp(&y.1));
    let mut candidates: Vec<usize> = found
        .iter()
        .take(CANDIDATES)
        .map(|&(offset, _)| offset)
        .collect();
    let target = expected.unwrap_or(0.0);
    let around = target.round() as i64;
    for near in around - 2..=around + 2 {
        if let Ok(near) = usize::try_from(near)
            && near as i64 <= last
            && !candidates.contains(&near)
        {
            candidates.push(near);
        }
    }

    let close = Pair {
        previous: pair.previous,
        next: pair.next,
        width,
        columns: spread(&moving, FINE_COLUMNS),
    };
    let mut checked: Vec<(usize, f64)> = Vec::new();
    let mut best = MISMATCH;
    for offset in candidates {
        let Some(share) = mismatch(&close, &says, top, end, offset, best + TIE) else {
            continue;
        };
        checked.push((offset, share));
        best = best.min(share);
    }
    // Lines that repeat match at several offsets: the one nearest to what is expected is the one that happened.
    checked.retain(|&(_, share)| share <= best + TIE);
    checked.sort_by(|x, y| {
        (x.0 as f64 - target)
            .abs()
            .total_cmp(&(y.0 as f64 - target).abs())
    });
    let &(offset, share) = checked.first()?;
    let mut fitting = vec![0u8; height];
    let mut matched = 0;
    for y in top..end.saturating_sub(offset) {
        let compared = says.next[y] || says.previous[y + offset];
        fitting[y] = u8::from(!compared || close.alike(y, y + offset));
        if compared && fitting[y] != 0 {
            matched += 1;
        }
    }
    Some(Between {
        movement: Movement {
            offset,
            top,
            bottom,
            fitting,
        },
        share,
        matched,
    })
}

/// Columns at an edge that do not move with the content, from the left edge and from the right one.
#[derive(Default)]
struct Bands {
    left: usize,
    right: usize,
    /// Those of a band that is only a scroll bar, at the very edge.
    bars: Vec<usize>,
}

/// How a column went.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Column {
    Moves,
    Stays,
    Changes,
    Plain,
}

fn column_kind(previous: &Frame, next: &Frame, x: usize, rows: &[usize], offset: usize) -> Column {
    let mut counts = [0u32; 256];
    let mut background = 0u8;
    for &y in rows {
        let value = next.luminance(x, y);
        counts[usize::from(value)] += 1;
        if counts[usize::from(value)] > counts[usize::from(background)] {
            background = value;
        }
    }
    let blank = |value: u8| value.abs_diff(background) <= 12;
    // Only rows that hold something say how the column went: blank ones are alike wherever they are.
    let (mut held, mut shifted_alike, mut kept) = (0u32, 0u32, 0u32);
    for &y in rows {
        let value = next.luminance(x, y);
        let shifted = previous.luminance(x, y + offset);
        let same = previous.luminance(x, y);
        if blank(value) && blank(shifted) && blank(same) {
            continue;
        }
        held += 1;
        if value.abs_diff(shifted) <= 12 {
            shifted_alike += 1;
        }
        if value.abs_diff(same) <= 12 {
            kept += 1;
        }
    }
    let most = f64::from(held) * 0.8;
    if held < 4 {
        Column::Plain
    } else if f64::from(shifted_alike) >= most {
        Column::Moves
    } else if f64::from(kept) >= most {
        Column::Stays
    } else {
        Column::Changes
    }
}

fn edge_bands(previous: &Frame, next: &Frame, moved: &Movement) -> Bands {
    let (width, height) = (next.width, next.height);
    let end = height.saturating_sub(moved.bottom + moved.offset);
    // Only rows where the content lines up: a header that appeared or a spinner says nothing about a side bar.
    let fitting: Vec<usize> = (moved.top..end)
        .filter(|&y| moved.fitting.get(y) != Some(&0))
        .collect();
    let step = (fitting.len() / 200).max(1);
    let rows: Vec<usize> = fitting.iter().copied().step_by(step).collect();
    if rows.len() < 8 {
        return Bands::default();
    }
    let band = |from_right: bool| -> (usize, Vec<usize>) {
        let at = |count: usize| if from_right { width - 1 - count } else { count };
        // Columns from the edge to the innermost one that stays: blank ones beyond it may get words later.
        let (mut stays, mut count) = (0, 0);
        while count < width {
            let kind = column_kind(previous, next, at(count), &rows, moved.offset);
            // The thumb of the scroll bar, at the right edge, moves on its own; anything else must stay in place.
            let bar = from_right && count < SCROLL_BAR;
            if kind == Column::Moves || (kind == Column::Changes && !bar) {
                break;
            }
            count += 1;
            if kind != Column::Plain {
                stays = count;
            }
        }
        if stays < 2 || stays as f64 > width as f64 * 0.6 {
            return (0, Vec::new());
        }
        let narrow = if stays <= SCROLL_BAR { stays } else { 0 };
        (stays, (0..narrow).map(at).collect())
    };
    let (left, mut bars) = band(false);
    let (right, more) = band(true);
    bars.extend(more);
    Bands { left, right, bars }
}

/// The runs of rows `[from, to)` of column `x` between `top` and `end` that differ from the column's usual brightness.
fn marks(frame: &Frame, x: usize, top: usize, end: usize) -> Vec<(usize, usize)> {
    let values: Vec<u8> = (top..end).map(|y| frame.luminance(x, y)).collect();
    let mut counts = [0u32; 256];
    let mut usual = 0u8;
    for &value in &values {
        counts[usize::from(value)] += 1;
        if counts[usize::from(value)] > counts[usize::from(usual)] {
            usual = value;
        }
    }
    let mut runs: Vec<(usize, usize)> = Vec::new();
    for (y, value) in (top..end).zip(values) {
        if value.abs_diff(usual) <= 12 {
            continue;
        }
        match runs.last_mut() {
            Some(last) if last.1 == y => last.1 = y + 1,
            _ => runs.push((y, y + 1)),
        }
    }
    runs
}

/// Whether the rows `[from, to)` of column `x` are all of one brightness.
fn even(frame: &Frame, x: usize, from: usize, to: usize) -> bool {
    let (mut low, mut high) = (u8::MAX, 0);
    for y in from..to {
        let value = frame.luminance(x, y);
        low = low.min(value);
        high = high.max(value);
    }
    high.saturating_sub(low) <= 12
}

/// A mark near the right edge that went down, as a scroll bar's thumb does, while the page went up.
#[derive(Debug, Clone, Copy)]
struct Sighting {
    /// Columns from the right edge that show it.
    reach: usize,
    /// How many rows it went down, and how long it is.
    moved: usize,
    length: usize,
    /// A row of the newer frame on its track, beside it.
    track: usize,
    /// Whether part of it would still be on screen, had it moved with the page: its absence there says it did not.
    proving: bool,
}

/// The thumb that two frames may show: one even mark near the right edge that went down while the page went up by
/// `offset` (arrows stay where they are), and by no more than its length is of the window: a mark that only left the page
/// as another came into view goes further. The rows compared above may hold none of it after a long step.
fn thumb_of(
    previous: &Frame,
    next: &Frame,
    top: usize,
    end: usize,
    offset: usize,
) -> Option<Sighting> {
    let width = next.width;
    let only = |runs: &[(usize, usize)], others: &[(usize, usize)]| -> Vec<(usize, usize)> {
        runs.iter()
            .copied()
            .filter(|run| !others.contains(run))
            .collect()
    };
    let goes_down = |x: usize, reach: usize| -> Option<Sighting> {
        let was = marks(previous, x, top, end);
        let is = marks(next, x, top, end);
        let [before] = only(&was, &is)[..] else {
            return None;
        };
        let [(from, to)] = only(&is, &was)[..] else {
            return None;
        };
        if from <= before.0 || to - from < MIN_THUMB {
            return None;
        }
        let length = (to - from).max(before.1 - before.0);
        // A thumb goes down by the share of the page that the window shows, or by less when it is held at its smallest; a
        // tenth more and a few rows are allowed.
        let window = (end - top) as f64;
        if (from - before.0) as f64 * window > offset as f64 * length as f64 * 1.1 + 4.0 * window {
            return None;
        }
        // At an end of the rows looked at, only part of it shows.
        let whole = before.0 > top && to < end;
        if whole && (to - from).abs_diff(before.1 - before.0) > 4 {
            return None;
        }
        if !even(next, x, from + 3, to.saturating_sub(3)) {
            return None;
        }
        let track = if from >= top + 3 {
            from - 3
        } else {
            (end - 1).min(to + 2)
        };
        // A row of it, moved up with the page, would be among those looked at (and make a second new mark).
        let proving = before.1 > top + offset;
        Some(Sighting {
            reach,
            moved: from - before.0,
            length,
            track,
            proving,
        })
    };
    let mut found = None;
    // Columns side by side that show it: a thumb is wider than a stroke of writing.
    let mut wide = 0;
    for back in 1..=SCROLL_BAR.min(width) {
        let seen = goes_down(width - back, back);
        wide = if seen.is_some() { wide + 1 } else { 0 };
        if wide >= THUMB_WIDTH {
            found = seen;
        }
    }
    found
}

/// The colour of a column that shows most often in the rows given: its background.
fn background(frame: &Frame, x: usize, end: usize) -> u32 {
    let mut counts: HashMap<u32, usize> = HashMap::new();
    let mut best = (0u32, 0usize);
    for y in (0..end).step_by(2) {
        let color = frame.word(x, y);
        let count = counts.entry(color).or_insert(0);
        *count += 1;
        if *count > best.1 {
            best = (color, *count);
        }
    }
    best.0
}

/// What a frame added.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Added {
    /// It moved by these many rows.
    Moved(usize),
    Still,
    /// It could not be matched to the one before.
    Lost,
}

/// A thumb that a step may have shown.
#[derive(Debug, Clone, Copy)]
struct Seen {
    speed: f64,
    length: usize,
    offset: usize,
    proving: bool,
}

pub struct Stitcher {
    width: usize,
    height: usize,
    /// The first picture, then what each step added.
    chunks: Vec<Vec<u8>>,
    rows: usize,
    last: Looked,
    /// Rows kept off the bottom of every frame but the last; None until the content first moves.
    footer: Option<usize>,
    last_bottom: usize,
    fill: HashMap<usize, u32>,
    bars: HashSet<usize>,
    /// Thumbs that steps may have shown, and how far from the right edge the one reaches that two of them agree on.
    sightings: Vec<Seen>,
    thumb: usize,
}

impl Stitcher {
    pub fn new(first: Frame) -> Self {
        Stitcher {
            width: first.width,
            height: first.height,
            chunks: Vec::new(),
            rows: 0,
            last: Looked::new(first),
            footer: None,
            last_bottom: 0,
            fill: HashMap::new(),
            bars: HashSet::new(),
            sightings: Vec::new(),
            thumb: 0,
        }
    }

    /// How many rows the picture has when it is taken now.
    pub fn length(&self) -> usize {
        self.footer.map_or(self.height, |footer| self.rows + footer)
    }

    /// Adds what the next frame brought into view.
    pub fn add(&mut self, next: Frame, expected: Option<f64>) -> Added {
        let next = Looked::new(next);
        let Some(found) = moved(&self.last, &next, expected) else {
            return Added::Lost;
        };
        if found.offset == 0 {
            return Added::Still;
        }
        let Movement {
            offset,
            top,
            bottom,
            ..
        } = found;
        let height = self.height;
        let before = self.footer;
        // The new rows must be below what stays at the top, whatever that says of the footer.
        let room = height.saturating_sub(offset + top);
        let usual = (height as f64 * FOOTER_SHARE).round() as usize;
        let footer = room.min(before.unwrap_or(usual).max(bottom));
        let bands = edge_bands(&self.last.frame, &next.frame, &found);
        let columns: Vec<usize> = (0..bands.left)
            .chain((0..bands.right).map(|x| self.width - 1 - x))
            .collect();
        let last = std::mem::take(&mut self.last.frame);
        if before.is_none() {
            self.append(&last, 0, height - footer, &[]);
            self.fill = columns
                .iter()
                .map(|&x| (x, background(&last, x, height - footer)))
                .collect();
        } else if let Some(before) = before
            && footer > before
        {
            self.trim(footer - before);
        }
        for &x in &columns {
            self.fill
                .entry(x)
                .or_insert_with(|| background(&next.frame, x, height - footer));
        }
        self.bars.extend(bands.bars);
        let sighting = thumb_of(
            &last,
            &next.frame,
            top,
            height.saturating_sub(bottom),
            offset,
        );
        if let Some(sighting) = sighting {
            self.note(sighting, offset, &next.frame);
        }
        // A step that leaves less than the footer to overlap: the rows that were kept off come from the frame before.
        if let Some(before) = before
            && footer < before
        {
            self.append(&last, height - before, height - footer, &columns);
        }
        self.append(
            &next.frame,
            height.saturating_sub(footer + offset),
            height - footer,
            &columns,
        );
        self.footer = Some(footer);
        self.last_bottom = bottom;
        self.last = next;
        Added::Moved(offset)
    }

    /// The long picture: the first frame, what came into view after it, and the bottom of the last frame.
    pub fn result(mut self, max_height: usize) -> Frame {
        let Some(footer) = self.footer else {
            return self.last.frame;
        };
        let stride = self.width * 4;
        let mut bottom = self.last.frame.data[(self.height - footer) * stride..].to_vec();
        // Of the bottom, only what did not stay in place is page: a scroll bar there is not drawn a second time. A side
        // bar's items at the bottom are kept: they are its end.
        let page = footer - footer.min(self.last_bottom);
        // The thumb, told after the rows that hold it were added: it is painted out of all but the first picture.
        let thumb: Vec<usize> = (0..self.thumb).map(|x| self.width - 1 - x).collect();
        let mut chunks = std::mem::take(&mut self.chunks);
        for chunk in chunks.iter_mut().skip(1) {
            let rows = chunk.len() / stride;
            self.paint(chunk, rows, &thumb);
        }
        let bars: Vec<usize> = self.bars.iter().copied().collect();
        self.paint(&mut bottom, page, &bars);
        let mut data: Vec<u8> = chunks.concat();
        data.extend_from_slice(&bottom);
        data.truncate(max_height.saturating_mul(stride));
        Frame {
            width: self.width,
            height: data.len() / stride,
            data,
        }
    }

    /// A mark that went down as a thumb does is one once another step agrees on its length and on how far it goes for
    /// the page's move, and one of the two shows that it is no part of the page: blocks spaced like the steps look like a
    /// thumb in every frame otherwise. Its columns show their track then.
    fn note(&mut self, sighting: Sighting, offset: usize, frame: &Frame) {
        let speed = sighting.moved as f64 / offset as f64;
        let agrees = self.sightings.iter().any(|one| {
            (one.proving || sighting.proving)
                && one.length.abs_diff(sighting.length) <= 4
                && (one.speed - speed).abs() <= 2.0 / one.offset as f64 + 2.0 / offset as f64
        });
        self.sightings.push(Seen {
            speed,
            length: sighting.length,
            offset,
            proving: sighting.proving,
        });
        if !agrees {
            return;
        }
        self.thumb = self.thumb.max(sighting.reach);
        for x in self.width - self.thumb..self.width {
            self.fill
                .entry(x)
                .or_insert_with(|| frame.word(x, sighting.track));
            self.bars.insert(x);
        }
    }

    fn paint(&self, rows: &mut [u8], count: usize, columns: &[usize]) {
        for &x in columns {
            let Some(color) = self.fill.get(&x) else {
                continue;
            };
            for y in 0..count {
                rows[(y * self.width + x) * 4..][..4].copy_from_slice(&color.to_le_bytes());
            }
        }
    }

    fn append(&mut self, frame: &Frame, from: usize, to: usize, columns: &[usize]) {
        if to <= from {
            return;
        }
        let stride = self.width * 4;
        let mut rows = frame.data[from * stride..to * stride].to_vec();
        self.paint(&mut rows, to - from, columns);
        self.chunks.push(rows);
        self.rows += to - from;
    }

    fn trim(&mut self, count: usize) {
        let mut left = count.min(self.rows);
        self.rows -= left;
        let stride = self.width * 4;
        while left > 0 {
            let Some(chunk) = self.chunks.last_mut() else {
                break;
            };
            let size = chunk.len() / stride;
            if size > left {
                chunk.truncate((size - left) * stride);
                left = 0;
            } else {
                self.chunks.pop();
                left -= size;
            }
        }
    }
}
