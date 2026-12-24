//! Which window a scroll capture scrolls (`pickTarget` in `studio/scroll/service.ts`, `topAt` in `hive/drive/windows.ts`).

use super::engine::{Area, Point};

/// A window smaller than this each way is not one whose content is scrolled.
pub const MIN_SIDE: i32 = 200;

/// A window on the screen, as the system lists it, the topmost first.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScreenWindow {
    pub id: u64,
    pub pid: u32,
    /// The program's file name, without ".exe".
    pub app: String,
    pub title: String,
    /// Only the beginning of the title could be read.
    pub title_cut: bool,
    pub bounds: Area,
    /// One of Beekeeper's.
    pub own: bool,
    /// Clicks go through it.
    pub click_through: bool,
    /// Kept above the others (a pinned picture, a video in a corner).
    pub topmost: bool,
    /// The desktop or a taskbar.
    pub shell: bool,
}

/// The part that two areas share.
pub fn intersect(a: Area, b: Area) -> Option<Area> {
    let x = a.x.max(b.x);
    let y = a.y.max(b.y);
    let width = (a.x + a.width).min(b.x + b.width) - x;
    let height = (a.y + a.height).min(b.y + b.height) - y;
    (width > 0 && height > 0).then_some(Area {
        x,
        y,
        width,
        height,
    })
}

/// The window that a picture of the screen shows on top: the one in front, else the topmost one that is big enough.
pub fn pick_target(
    windows: &[ScreenWindow],
    work: Area,
    front: Option<u64>,
) -> Option<(&ScreenWindow, Area)> {
    let candidates: Vec<(&ScreenWindow, Area)> = windows
        .iter()
        .filter(|window| !window.own && !window.click_through && !window.shell)
        .filter(|window| !window.topmost || Some(window.id) == front)
        .filter_map(|window| {
            let area = intersect(window.bounds, work)?;
            (area.width >= MIN_SIDE && area.height >= MIN_SIDE).then_some((window, area))
        })
        .collect();
    candidates
        .iter()
        .find(|(window, _)| Some(window.id) == front)
        .or_else(|| candidates.first())
        .copied()
}

/// The window that the wheel at `point` reaches: the topmost there that clicks do not go through.
pub fn top_at(windows: &[ScreenWindow], point: Point) -> Option<&ScreenWindow> {
    windows.iter().find(|window| {
        let area = window.bounds;
        !window.click_through
            && point.x >= area.x
            && point.y >= area.y
            && point.x < area.x + area.width
            && point.y < area.y + area.height
    })
}
