//! Where the assistant's window goes, and whether it is up: the port of `src/main/windows/placement.ts` and of the
//! show and hide of `src/main/windows/assistantController.ts`. Sizes come from `src/shared/windows.ts` (generated).

use std::collections::BTreeMap;
use std::sync::LazyLock;
use std::sync::atomic::{AtomicU64, Ordering};

use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sizes {
    pub width: f64,
    pub padding: f64,
    pub max_height: f64,
    pub bottom_margin: f64,
}

#[derive(Deserialize)]
struct Appearance {
    accents: BTreeMap<String, String>,
    assistant: Sizes,
}

static APPEARANCE: LazyLock<Appearance> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../generated/appearance.json"))
        .expect("generated/appearance.json is written by gen/generate.mjs")
});

pub fn sizes() -> &'static Sizes {
    &APPEARANCE.assistant
}

/// The base colour of the accent of the settings: a preset, or the user's own six digits; anything else is the honey.
pub fn accent_hex(choice: &str, custom: &str) -> String {
    let is_hex = |text: &str| {
        text.len() == 7
            && text.starts_with('#')
            && text[1..]
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    };
    if choice == "custom" && is_hex(custom) {
        return custom.to_string();
    }
    APPEARANCE
        .accents
        .get(choice)
        .or_else(|| APPEARANCE.accents.get("honey"))
        .cloned()
        .unwrap_or_default()
}

/// The theme that is painted: the chosen one, or the system's.
pub fn theme(choice: &str, system_dark: bool) -> &'static str {
    match choice {
        "light" => "light",
        "dark" => "dark",
        _ if system_dark => "dark",
        _ => "light",
    }
}

/// A look read along with the number that it was painted under: read again when the number changed meanwhile, so that
/// an old look never goes out under a newer number.
pub fn numbered<T>(number: &AtomicU64, mut read: impl FnMut() -> T) -> (u64, T) {
    loop {
        let at = number.load(Ordering::SeqCst);
        let look = read();
        if number.load(Ordering::SeqCst) == at {
            return (at, look);
        }
    }
}

/// A rectangle in the pixels of the screen.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// The window of the bar on a screen: centred on the work area, its card resting just above the taskbar. The window is
/// taller than the card and see-through, so that cards can grow upwards without the window moving.
pub fn assistant_bounds(screen: Rect, work: Rect, scale: f64) -> Rect {
    let sizes = sizes();
    let px = |points: f64| (points * scale).round();
    let width = px(sizes.width + sizes.padding * 2.0).min(work.width);
    let available = work.height - px(sizes.bottom_margin);
    let height = px(240.0).max(px(sizes.max_height + sizes.padding * 2.0).min(available));
    let x = (work.x + (work.width - width) / 2.0).round();
    let bottom = work.y + work.height - px(sizes.bottom_margin) + px(sizes.padding);
    let bottom = bottom.min(screen.y + screen.height);
    Rect {
        x,
        y: (bottom - height).round(),
        width,
        height,
    }
}

/// The screen that holds the point, else the closest one (the pointer can sit between screens): `pickDisplay`.
pub fn pick_screen(screens: &[Rect], x: f64, y: f64) -> Option<usize> {
    let contains = |r: &Rect| x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height;
    if let Some(at) = screens.iter().position(contains) {
        return Some(at);
    }
    let distance = |r: &Rect| {
        let dx = (r.x - x).max(0.0).max(x - (r.x + r.width));
        let dy = (r.y - y).max(0.0).max(y - (r.y + r.height));
        dx.hypot(dy)
    };
    screens
        .iter()
        .enumerate()
        .min_by(|a, b| distance(a.1).total_cmp(&distance(b.1)))
        .map(|(at, _)| at)
}

/// How long after it is shown a loss of focus is not taken for the user leaving.
pub const BLUR_GRACE_MS: u64 = 350;
/// How long the page has to play its leaving before the window is hidden anyway.
pub const HIDE_FALLBACK_MS: u64 = 700;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HideReason {
    Blur,
    Hotkey,
    Escape,
    Api,
}

impl HideReason {
    pub fn name(self) -> &'static str {
        match self {
            HideReason::Blur => "blur",
            HideReason::Hotkey => "hotkey",
            HideReason::Escape => "escape",
            HideReason::Api => "api",
        }
    }
}

/// Whether the bar is up. Hiding is in two steps: the page is told, plays its leaving and says that it is done.
#[derive(Debug, Default)]
pub struct Bar {
    visible: bool,
    pinned: bool,
    shown_at: u64,
    /// Counts shows and hides, so that the fallback of an earlier hide does nothing after them.
    turn: u64,
}

impl Bar {
    pub fn visible(&self) -> bool {
        self.visible
    }

    pub fn show(&mut self, now: u64) {
        self.visible = true;
        self.pinned = false;
        self.shown_at = now;
        self.turn += 1;
    }

    /// Some when it was up: the page is then told, and the window hidden once it says so, or when the fallback passes and
    /// `still_hides` takes the number given here.
    pub fn hide(&mut self) -> Option<u64> {
        if !self.visible {
            return None;
        }
        self.visible = false;
        self.pinned = false;
        self.turn += 1;
        Some(self.turn)
    }

    /// Whether nothing was shown or hidden since that hide.
    pub fn still_hides(&self, hide: u64) -> bool {
        !self.visible && self.turn == hide
    }

    /// Whether a loss of focus hides it: not while it is pinned, nor right after it was shown.
    pub fn blur_hides(&self, now: u64) -> bool {
        self.visible && !self.pinned && now.saturating_sub(self.shown_at) >= BLUR_GRACE_MS
    }

    pub fn set_pinned(&mut self, pinned: bool) {
        self.pinned = pinned;
    }
}
