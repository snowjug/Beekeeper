//! Which window a scroll capture scrolls, and which are never scrolled.

use beekeeper_core::guardian::off_limits;
use beekeeper_core::scroll::engine::{Area, Point};
use beekeeper_core::scroll::target::{ScreenWindow, pick_target, top_at};
use serde_json::json;

fn window(id: u64, bounds: (i32, i32, i32, i32)) -> ScreenWindow {
    let (x, y, width, height) = bounds;
    ScreenWindow {
        id,
        pid: id as u32,
        app: "notepad".to_string(),
        title: "Untitled".to_string(),
        title_cut: false,
        bounds: Area {
            x,
            y,
            width,
            height,
        },
        own: false,
        click_through: false,
        topmost: false,
        shell: false,
    }
}

const SCREEN: Area = Area {
    x: 0,
    y: 0,
    width: 1920,
    height: 1080,
};

#[test]
fn the_window_in_front_is_scrolled_and_else_the_topmost_big_one() {
    let mut own = window(1, (0, 0, 1920, 1080));
    own.own = true;
    let mut pinned = window(2, (0, 0, 800, 600));
    pinned.topmost = true;
    let mut desktop = window(3, (0, 0, 1920, 1080));
    desktop.shell = true;
    let small = window(4, (0, 0, 150, 600));
    let front = window(6, (100, 100, 800, 600));
    let windows = [
        own,
        pinned,
        desktop,
        small,
        window(5, (1800, 100, 800, 600)),
        front,
    ];
    let picked = |front| pick_target(&windows, SCREEN, front).map(|(w, area)| (w.id, area.width));
    assert_eq!(picked(Some(6)), Some((6, 800)));
    // Only 120 pixels of 5 are on the screen.
    assert_eq!(picked(None), Some((6, 800)));
    assert_eq!(picked(Some(2)), Some((2, 800)));
}

#[test]
fn the_wheel_reaches_the_topmost_window_under_the_pointer() {
    let mut glass = window(1, (0, 0, 500, 500));
    glass.click_through = true;
    let windows = [
        glass,
        window(2, (100, 100, 300, 300)),
        window(3, (0, 0, 900, 900)),
    ];
    let at = |x, y| top_at(&windows, Point { x, y }).map(|w| w.id);
    assert_eq!(at(150, 150), Some(2));
    assert_eq!(at(50, 50), Some(3));
    assert_eq!(at(950, 50), None);
}

#[test]
fn secrets_shells_and_never_rules_are_never_scrolled() {
    let settings = json!({ "guardian": { "appRules": [
        { "app": "Google Chrome", "title": "Bank", "access": "never" },
        { "app": "notepad.exe", "access": "ask" },
    ] } });
    let off = |app, title| off_limits(&settings, app, title, false);
    assert!(off("KeePassXC", "vault"));
    assert!(off("powershell", ""));
    assert!(off("chrome", "My bank - Google Chrome"));
    // A title that cannot be read may hold the words.
    assert!(off("chrome", ""));
    assert!(!off("chrome", "Weather - Google Chrome"));
    assert!(!off("notepad", "Bank"));
}
