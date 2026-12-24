//! The bar's place on the screen and its showing and hiding.

use std::sync::atomic::{AtomicU64, Ordering};

use beekeeper_core::bar::{
    BLUR_GRACE_MS, Bar, Rect, accent_hex, assistant_bounds, numbered, pick_screen, sizes, theme,
};

#[test]
fn a_look_that_changed_while_it_was_read_is_read_again() {
    let number = AtomicU64::new(1);
    let mut looks = ["old", "new"].into_iter();
    let read = numbered(&number, || {
        let look = looks.next().unwrap();
        // The theme changes while the first one is read.
        if look == "old" {
            number.fetch_add(1, Ordering::SeqCst);
        }
        look
    });
    assert_eq!(read, (2, "new"));
}

#[test]
fn a_chosen_theme_stands_and_system_follows_the_system() {
    assert_eq!(theme("light", true), "light");
    assert_eq!(theme("dark", false), "dark");
    assert_eq!(theme("system", true), "dark");
    assert_eq!(theme("system", false), "light");
}

fn screen() -> Rect {
    Rect {
        x: 0.0,
        y: 0.0,
        width: 1920.0,
        height: 1080.0,
    }
}

#[test]
fn the_window_is_centred_and_its_card_rests_above_the_taskbar() {
    let work = Rect {
        x: 0.0,
        y: 0.0,
        width: 1920.0,
        height: 1040.0,
    };
    let s = sizes();
    let bounds = assistant_bounds(screen(), work, 1.0);
    assert_eq!(bounds.width, s.width + 2.0 * s.padding);
    assert_eq!(bounds.x, ((1920.0 - bounds.width) / 2.0).round());
    // The bottom of the window is below the card by the padding, and not past the screen.
    assert_eq!(
        bounds.y + bounds.height,
        1040.0 - s.bottom_margin + s.padding
    );
    assert_eq!(
        bounds.height,
        (s.max_height + 2.0 * s.padding).min(1040.0 - s.bottom_margin)
    );
}

#[test]
fn scales_with_the_screen_and_stays_on_a_small_one() {
    let work = Rect {
        x: -2880.0,
        y: 0.0,
        width: 2880.0,
        height: 1800.0,
    };
    let screen = Rect {
        x: -2880.0,
        y: 0.0,
        width: 2880.0,
        height: 1800.0,
    };
    let big = assistant_bounds(screen, work, 1.5);
    assert_eq!(
        big.width,
        ((sizes().width + 2.0 * sizes().padding) * 1.5).round()
    );
    assert!(big.x >= -2880.0 && big.x + big.width <= 0.0);
    assert!(big.y + big.height <= 1800.0);
    let tiny = Rect {
        x: 0.0,
        y: 0.0,
        width: 800.0,
        height: 200.0,
    };
    assert_eq!(assistant_bounds(tiny, tiny, 1.0).height, 240.0);
    // A narrow screen at 200%: the window is no wider than it, and the page fits its bar inside.
    let narrow = Rect {
        x: 0.0,
        y: 0.0,
        width: 1280.0,
        height: 800.0,
    };
    let bounds = assistant_bounds(narrow, narrow, 2.0);
    assert_eq!((bounds.x, bounds.width), (0.0, 1280.0));
}

#[test]
fn a_loss_of_focus_hides_it_only_when_it_is_up_unpinned_and_not_just_shown() {
    let mut bar = Bar::default();
    assert!(!bar.blur_hides(10_000));
    bar.show(1_000);
    assert!(!bar.blur_hides(1_000 + BLUR_GRACE_MS - 1));
    assert!(bar.blur_hides(1_000 + BLUR_GRACE_MS));
    bar.set_pinned(true);
    assert!(!bar.blur_hides(5_000));
    assert!(bar.hide().is_some());
    assert!(bar.hide().is_none());
    bar.show(9_000);
    assert!(
        bar.blur_hides(9_000 + BLUR_GRACE_MS),
        "a new showing is not pinned"
    );
}

#[test]
fn the_fallback_of_a_hide_does_nothing_once_the_bar_was_shown_or_hidden_again() {
    let mut bar = Bar::default();
    bar.show(0);
    let first = bar.hide().expect("it was up");
    assert!(bar.still_hides(first));
    bar.show(100);
    assert!(!bar.still_hides(first));
    let second = bar.hide().expect("it was up");
    assert!(
        !bar.still_hides(first),
        "the newer leaving has its own time"
    );
    assert!(bar.still_hides(second));
}

#[test]
fn a_pointer_between_screens_takes_the_nearest() {
    let at = |x: f64| Rect {
        x,
        y: 0.0,
        width: 100.0,
        height: 100.0,
    };
    let screens = [at(0.0), at(200.0)];
    assert_eq!(pick_screen(&screens, 250.0, 50.0), Some(1));
    assert_eq!(pick_screen(&screens, 170.0, 50.0), Some(1));
    assert_eq!(pick_screen(&screens, 130.0, 50.0), Some(0));
    assert_eq!(pick_screen(&screens, 50.0, -40.0), Some(0));
    assert_eq!(pick_screen(&[], 0.0, 0.0), None);
}

#[test]
fn the_accent_is_a_preset_or_the_users_colour() {
    assert_eq!(accent_hex("honey", "#000000"), "#ffb300");
    assert_eq!(accent_hex("custom", "#0a0b0c"), "#0a0b0c");
    assert_eq!(accent_hex("custom", "red"), "#ffb300");
    assert_eq!(accent_hex("made-up", "#0a0b0c"), "#ffb300");
}
