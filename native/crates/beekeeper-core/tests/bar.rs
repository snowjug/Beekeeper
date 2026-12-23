//! The bar's place on the screen and its showing and hiding.

use beekeeper_core::bar::{BLUR_GRACE_MS, Bar, Rect, accent_hex, assistant_bounds, sizes};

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
    assert!(bar.hide());
    assert!(!bar.hide());
    bar.show(9_000);
    assert!(
        bar.blur_hides(9_000 + BLUR_GRACE_MS),
        "a new showing is not pinned"
    );
}

#[test]
fn the_accent_is_a_preset_or_the_users_colour() {
    assert_eq!(accent_hex("honey", "#000000"), "#ffb300");
    assert_eq!(accent_hex("custom", "#0a0b0c"), "#0a0b0c");
    assert_eq!(accent_hex("custom", "red"), "#ffb300");
    assert_eq!(accent_hex("made-up", "#0a0b0c"), "#ffb300");
}
