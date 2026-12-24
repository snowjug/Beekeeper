//! The long picture of a scroll capture is the page itself: the properties that the app's tests hold the stitcher to
//! (`tests/unit/main/studio/scroll/stitch.test.ts`), on made-up pages whose rows are all different.

use beekeeper_core::scroll::stitch::{Added, Frame, Stitcher, movement};

const WIDTH: usize = 640;
const VIEW: usize = 480;
const TOP: usize = 56;
const BOTTOM: usize = 40;
const SIDE: usize = 120;
const BAR: usize = 14;

/// A grey that depends on `value` alone.
fn mix(value: u32) -> u8 {
    let mut mixed = (value ^ (value >> 16)).wrapping_mul(0x45d_9f3b);
    mixed = (mixed ^ (mixed >> 16)).wrapping_mul(0x45d_9f3b);
    ((mixed ^ (mixed >> 16)) >> 24) as u8
}

fn filled(width: usize, height: usize, grey: u8) -> Frame {
    Frame {
        width,
        height,
        data: [grey, grey, grey, 255].repeat(width * height),
    }
}

/// Rows of 8 pixel blocks of grey, mixed from the row and the block; `seed` makes another page.
fn page(width: usize, rows: usize, seed: u32) -> Frame {
    let mut frame = filled(width, rows, 255);
    for y in 0..rows {
        for x in 0..width {
            let grey = mix(seed + (y as u32) * 4096 + (x as u32 >> 3) + 1);
            frame.data[(y * width + x) * 4..][..3].fill(grey);
        }
    }
    frame
}

fn set(frame: &mut Frame, x: usize, y: usize, color: u32) {
    frame.data[(y * frame.width + x) * 4..][..4].copy_from_slice(&color.to_le_bytes());
}

/// Draws `count` rows of `part` from row `from` into `frame` at `(x, y)`.
fn put(frame: &mut Frame, part: &Frame, x: usize, y: usize, from: usize, count: usize) {
    for row in 0..count.min(frame.height - y) {
        let source = &part.data[(from + row) * part.width * 4..][..part.width * 4];
        frame.data[((y + row) * frame.width + x) * 4..][..part.width * 4].copy_from_slice(source);
    }
}

/// Columns `[left, right)` of rows `[from, to)`, for comparing.
fn part(frame: &Frame, from: usize, to: usize, left: usize, right: usize) -> Vec<u8> {
    (from..to)
        .flat_map(|y| {
            frame.data[(y * frame.width + left) * 4..(y * frame.width + right) * 4].to_vec()
        })
        .collect()
}

#[derive(Clone, Copy, Default)]
struct Chrome {
    header: bool,
    footer: bool,
    side: bool,
    bar: bool,
}

struct Window {
    page: Frame,
    header: Frame,
    footer: Frame,
    side: Frame,
}

impl Window {
    fn new() -> Self {
        // A side bar of a few words, the rest plain.
        let mut side = filled(SIDE, VIEW, 0xe7);
        for word in 0..8 {
            for y in 28 + word * 36..40 + word * 36 {
                for x in (16..90).step_by(3) {
                    set(&mut side, x, y, 0xff11_1111);
                }
            }
        }
        Window {
            page: page(WIDTH - SIDE - BAR, 2160, 0),
            header: page(WIDTH, TOP, 1 << 24),
            footer: page(WIDTH, BOTTOM, 2 << 24),
            side,
        }
    }

    /// What the window shows with the page scrolled down by `at` rows.
    fn at(&self, at: usize, chrome: Chrome) -> Frame {
        let mut frame = filled(WIDTH, VIEW, 255);
        let top = if chrome.header { TOP } else { 0 };
        let x = if chrome.side { SIDE } else { 0 };
        let shown = VIEW - top;
        put(
            &mut frame,
            &self.page,
            x,
            top,
            at,
            shown.min(self.page.height - at),
        );
        if chrome.side {
            put(&mut frame, &self.side, 0, 0, 0, VIEW);
        }
        if chrome.header {
            put(&mut frame, &self.header, 0, 0, 0, TOP);
        }
        if chrome.footer {
            put(&mut frame, &self.footer, 0, VIEW - BOTTOM, 0, BOTTOM);
        }
        if chrome.bar {
            let thumb = (at as f64 / (self.page.height - shown) as f64 * (shown - 60) as f64)
                .round() as usize;
            let bottom = if chrome.footer { BOTTOM } else { 0 };
            for row in top..VIEW - bottom {
                let inked = row - top >= thumb && row - top < thumb + 60;
                let color = if inked { 0xff88_8888 } else { 0xfff0_f0f0 };
                for column in WIDTH - BAR..WIDTH {
                    set(&mut frame, column, row, color);
                }
            }
        }
        frame
    }

    fn stitch(&self, positions: &[usize], chrome: Chrome) -> (Stitcher, Vec<Added>) {
        let mut stitcher = Stitcher::new(self.at(positions[0], chrome));
        let added = positions[1..]
            .iter()
            .map(|&at| stitcher.add(self.at(at, chrome), None))
            .collect();
        (stitcher, added)
    }
}

#[test]
fn a_move_is_the_rows_the_page_was_scrolled_by_below_what_stays() {
    let window = Window::new();
    let chrome = Chrome {
        header: true,
        footer: true,
        ..Chrome::default()
    };
    let moved = movement(&window.at(0, chrome), &window.at(130, chrome), None).unwrap();
    assert_eq!(moved.offset, 130);
    assert!(moved.top >= TOP && moved.bottom >= BOTTOM, "{moved:?}");

    // Nothing moved, a caret blinking aside; nothing matches another page.
    let still = window.at(300, Chrome::default());
    let mut blink = still.clone();
    for y in 200..216 {
        set(&mut blink, 90, y, 0xff00_0000);
        set(&mut blink, 91, y, 0xff00_0000);
    }
    assert_eq!(movement(&still, &blink, None).unwrap().offset, 0);
    let other = page(WIDTH, VIEW, 3 << 24);
    assert_eq!(
        movement(&window.at(0, Chrome::default()), &other, None),
        None
    );
    assert_eq!(
        movement(
            &window.at(0, Chrome::default()),
            &window.at(700, Chrome::default()),
            None
        ),
        None
    );
}

#[test]
fn the_long_picture_is_the_page_each_line_once() {
    let window = Window::new();
    let positions = [0, 190, 395, 600, 790, 985, 1180, 1370, 1560, 1680, 1680];
    let (stitcher, added) = window.stitch(&positions, Chrome::default());
    assert_eq!(added.last(), Some(&Added::Still));
    let result = stitcher.result(usize::MAX);
    assert_eq!(result.height, 1680 + VIEW);
    let width = window.page.width;
    assert!(
        part(&result, 0, result.height, 0, width) == part(&window.page, 0, result.height, 0, width)
    );
}

#[test]
fn a_header_and_a_footer_are_kept_once() {
    let window = Window::new();
    let chrome = Chrome {
        header: true,
        footer: true,
        ..Chrome::default()
    };
    let last = window.page.height - (VIEW - TOP);
    let positions: Vec<usize> = (0..12).map(|step| step * 150).chain([last, last]).collect();
    let (stitcher, _) = window.stitch(&positions, chrome);
    let result = stitcher.result(usize::MAX);
    let content = VIEW - TOP + last - BOTTOM;
    assert_eq!(result.height, TOP + content + BOTTOM);
    let width = window.page.width;
    assert!(part(&result, 0, TOP, 0, WIDTH) == part(&window.header, 0, TOP, 0, WIDTH));
    assert!(
        part(&result, TOP, TOP + content, 0, width) == part(&window.page, 0, content, 0, width)
    );
    assert!(
        part(&result, result.height - BOTTOM, result.height, 0, WIDTH)
            == part(&window.footer, 0, BOTTOM, 0, WIDTH)
    );
}

#[test]
fn a_side_bar_and_a_scroll_bar_are_drawn_once() {
    let window = Window::new();
    let chrome = Chrome {
        side: true,
        bar: true,
        ..Chrome::default()
    };
    let (stitcher, _) = window.stitch(&[0, 170, 340, 510, 680, 850, 1020], chrome);
    let result = stitcher.result(usize::MAX);
    assert_eq!(result.height, 1020 + VIEW);
    let width = window.page.width;
    assert!(
        part(&result, 0, result.height, SIDE, SIDE + width)
            == part(&window.page, 0, result.height, 0, width)
    );
    // Below the first screen the side bar's words are not there again, nor the thumb.
    let background = part(&window.side, VIEW - 1, VIEW, 0, SIDE);
    for y in VIEW..result.height {
        assert_eq!(part(&result, y, y + 1, 0, SIDE), background, "row {y}");
    }
    for y in 60..result.height {
        assert!(result.word(WIDTH - 2, y) & 0xff > 0xd0, "row {y}");
    }
}

#[test]
fn a_footer_that_appears_later_is_not_copied_into_the_middle() {
    let window = Window::new();
    let footer = Chrome {
        footer: true,
        ..Chrome::default()
    };
    let mut stitcher = Stitcher::new(window.at(0, Chrome::default()));
    for at in [150, 300, 450, 600] {
        stitcher.add(window.at(at, footer), None);
    }
    let result = stitcher.result(usize::MAX);
    let content = VIEW + 600 - BOTTOM;
    assert_eq!(result.height, content + BOTTOM);
    let width = window.page.width;
    assert!(part(&result, 0, content, 0, width) == part(&window.page, 0, content, 0, width));
}

/// A page of `width` whose right 40 columns are white but for dark blocks on rows where `block` says so.
fn marked(rows: usize, block: impl Fn(usize) -> bool) -> Frame {
    let width = 240;
    let mut frame = page(width, rows, 0);
    for y in 0..rows {
        for x in width - 40..width {
            let ink = x >= width - 32 && x < width - 8 && block(y);
            set(
                &mut frame,
                x,
                y,
                if ink { 0xff20_2020 } else { 0xffff_ffff },
            );
        }
    }
    frame
}

fn view(page: &Frame, at: usize, height: usize) -> Frame {
    Frame {
        width: page.width,
        height,
        data: page.data[at * page.width * 4..(at + height) * page.width * 4].to_vec(),
    }
}

#[test]
fn marks_that_only_look_like_a_thumb_are_kept() {
    // A badge every 300 rows: one leaves the top of the window as the next comes in at its bottom.
    let badges = marked(1000, |y| (50..66).contains(&(y % 300)));
    let mut stitcher = Stitcher::new(view(&badges, 0, 300));
    assert_eq!(
        stitcher.add(view(&badges, 100, 300), Some(100.0)),
        Added::Moved(100)
    );
    assert_eq!(stitcher.result(usize::MAX).word(224, 350), 0xff20_2020);
    // Blocks spaced like the steps look like a thumb in every frame.
    let blocks = marked(1400, |y| (50..210).contains(&(y % 430)));
    let mut stitcher = Stitcher::new(view(&blocks, 0, 480));
    for at in [320, 640] {
        assert!(matches!(
            stitcher.add(view(&blocks, at, 480), Some(320.0)),
            Added::Moved(_)
        ));
    }
    let result = stitcher.result(usize::MAX);
    for y in [505, 935] {
        assert_eq!(result.word(224, y), 0xff20_2020, "row {y}");
    }
}

#[test]
fn a_thumb_on_the_page_colour_is_left_out_once_two_steps_show_it() {
    let base = page(240, 1440, 0);
    // A thumb of 160 rows that goes down by a third of what the page goes up, on white.
    let shot = |at: usize| {
        let mut frame = view(&base, 150 + at, 480);
        let thumb = ((150 + at) as f64 / 3.0).round() as usize;
        for y in 0..480 {
            for x in 180..240 {
                let ink = (228..237).contains(&x) && y >= thumb && y < thumb + 160;
                set(
                    &mut frame,
                    x,
                    y,
                    if ink { 0xff88_8888 } else { 0xffff_ffff },
                );
            }
        }
        frame
    };
    let mut stitcher = Stitcher::new(shot(0));
    assert_eq!(stitcher.add(shot(320), Some(320.0)), Added::Moved(320));
    assert_eq!(stitcher.add(shot(340), Some(20.0)), Added::Moved(20));
    let result = stitcher.result(usize::MAX);
    let again: Vec<usize> = (0..result.height)
        .filter(|&y| !(50..210).contains(&y) && result.word(232, y) == 0xff88_8888)
        .collect();
    assert_eq!(again, Vec::<usize>::new());
}

#[test]
fn the_page_is_seen_to_move_above_a_tall_footer() {
    let page_rows = page(240, 1000, 0);
    for (height, footer_rows, step, viewport) in [(400, 340, 20, 60), (1000, 850, 100, 150)] {
        let footer = page(240, footer_rows, 5 << 24);
        let shot = |at: usize| {
            let mut frame = filled(240, height, 255);
            put(&mut frame, &page_rows, 0, 0, at, viewport);
            put(&mut frame, &footer, 0, viewport, 0, footer_rows);
            frame
        };
        let moved = movement(&shot(0), &shot(step), Some(step as f64)).unwrap();
        assert_eq!(moved.offset, step, "{height}");
    }
}
