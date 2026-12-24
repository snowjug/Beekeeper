//! The scroll loop on a fake window, as the app's tests drive it (`tests/unit/main/studio/scroll/engine.test.ts`).

use std::cell::Cell;

use beekeeper_core::scroll::engine::{
    Area, MAX_HEIGHT, Point, ScrollEnd, ScrollPorts, ScrollRequest, ScrollResult, scroll_and_stitch,
};
use beekeeper_core::scroll::stitch::Frame;

const WIDTH: usize = 240;
const HEIGHT: usize = 300;
const PARK: Point = Point { x: 0, y: 0 };
const USER: Point = Point { x: 640, y: 480 };

fn mix(value: u32) -> u8 {
    let mut mixed = (value ^ (value >> 16)).wrapping_mul(0x45d_9f3b);
    mixed = (mixed ^ (mixed >> 16)).wrapping_mul(0x45d_9f3b);
    ((mixed ^ (mixed >> 16)) >> 24) as u8
}

/// Rows of 8 pixel blocks of grey, each row different.
fn page_rows(rows: usize) -> Vec<u8> {
    let mut data = vec![255; rows * WIDTH * 4];
    for y in 0..rows {
        for x in 0..WIDTH {
            let grey = mix((y as u32) * 4096 + (x as u32 >> 3) + 1);
            data[(y * WIDTH + x) * 4..][..3].fill(grey);
        }
    }
    data
}

/// What happens after a turn of the wheel, with its number and the pointer.
type OnTurn<'a> = Box<dyn FnMut(usize, &mut Point) + 'a>;

struct Fake<'a> {
    rows: usize,
    page: Vec<u8>,
    per_notch: f64,
    /// How far the page moves at each look, as smooth scrolling does.
    smooth: Option<usize>,
    at: usize,
    shown: usize,
    cursor: Point,
    covered: bool,
    turns: Vec<f64>,
    on_turn: OnTurn<'a>,
}

impl<'a> Fake<'a> {
    fn new(rows: usize) -> Self {
        Fake {
            rows,
            page: page_rows(rows),
            per_notch: 40.0,
            smooth: None,
            at: 0,
            shown: 0,
            cursor: USER,
            covered: false,
            turns: Vec::new(),
            on_turn: Box::new(|_, _| {}),
        }
    }

    fn run(&mut self, stopped: &dyn Fn() -> bool, max_height: usize) -> ScrollResult {
        let request = ScrollRequest {
            area: Area {
                x: 100,
                y: 50,
                width: WIDTH as i32,
                height: HEIGHT as i32,
            },
            park: PARK,
            notch: 40.0,
            max_height,
        };
        scroll_and_stitch(self, &request, stopped).unwrap()
    }

    /// Whether the frame is the top `rows` rows of the page.
    fn whole(&self, frame: &Frame, rows: usize) -> bool {
        frame.height == rows && frame.data == self.page[..rows * WIDTH * 4]
    }
}

impl ScrollPorts for Fake<'_> {
    fn reaches(&mut self, _: Point) -> bool {
        !self.covered
    }

    fn grab(&mut self, _: Area) -> Result<Option<Frame>, String> {
        self.shown = match self.smooth {
            Some(step) if self.at > self.shown => self.shown + (self.at - self.shown).min(step),
            Some(step) => self.shown - (self.shown - self.at).min(step),
            None => self.at,
        };
        let mut data = vec![255; HEIGHT * WIDTH * 4];
        let rows = HEIGHT.min(self.rows - self.shown);
        data[..rows * WIDTH * 4]
            .copy_from_slice(&self.page[self.shown * WIDTH * 4..][..rows * WIDTH * 4]);
        Ok(Some(Frame {
            width: WIDTH,
            height: HEIGHT,
            data,
        }))
    }

    fn cursor(&mut self) -> Option<Point> {
        Some(self.cursor)
    }

    fn move_cursor(&mut self, point: Point) {
        self.cursor = point;
    }

    fn pressed(&mut self) -> bool {
        false
    }

    fn wheel(&mut self, notches: f64) -> bool {
        self.turns.push(notches);
        let by = (notches * self.per_notch).round() as i64;
        self.at = (self.at as i64 - by).clamp(0, self.rows as i64 - HEIGHT as i64) as usize;
        (self.on_turn)(self.turns.len(), &mut self.cursor);
        true
    }

    fn sleep(&mut self, _: u64) {}
}

#[test]
fn scrolls_to_the_end_in_bigger_steps_and_gives_the_pointer_back() {
    let mut fake = Fake::new(1500);
    let result = fake.run(&|| false, MAX_HEIGHT);
    assert_eq!((result.end, result.scrolled), (ScrollEnd::End, 1200));
    assert!(fake.whole(&result.frame, 1500));
    // 40 % of 300 rows at 40 rows a notch: three notches.
    assert_eq!(fake.turns[..2], [-1.0, -3.0]);
    assert_eq!(fake.cursor, USER);
}

#[test]
fn waits_for_smooth_scrolling_to_come_to_rest() {
    let mut fake = Fake::new(900);
    fake.smooth = Some(17);
    let result = fake.run(&|| false, MAX_HEIGHT);
    assert_eq!(result.end, ScrollEnd::End);
    assert!(fake.whole(&result.frame, 900));
}

#[test]
fn stop_keeps_what_it_has() {
    let stopped = Cell::new(false);
    let mut fake = Fake::new(1500);
    fake.on_turn = Box::new(|turn, _| stopped.set(turn == 3));
    let result = fake.run(&|| stopped.get(), MAX_HEIGHT);
    assert_eq!(result.end, ScrollEnd::Stopped);
    assert!(result.scrolled > 0);
    assert!(fake.whole(&result.frame, HEIGHT + result.scrolled));
}

#[test]
fn a_user_who_takes_the_mouse_keeps_it() {
    let mut fake = Fake::new(1500);
    let taken = Point { x: 700, y: 300 };
    fake.on_turn = Box::new(move |turn, cursor| {
        if turn == 2 {
            *cursor = taken;
        }
    });
    let result = fake.run(&|| false, MAX_HEIGHT);
    assert_eq!(result.end, ScrollEnd::Mouse);
    assert_eq!(fake.turns.len(), 2);
    assert_eq!(fake.cursor, taken);
}

#[test]
fn a_covered_window_is_not_scrolled() {
    let mut fake = Fake::new(1500);
    fake.covered = true;
    let result = fake.run(&|| false, MAX_HEIGHT);
    assert_eq!((result.end, result.scrolled), (ScrollEnd::Covered, 0));
    assert!(fake.turns.is_empty());
}

#[test]
fn a_page_that_leaps_past_what_was_shown_is_backed_up() {
    let mut fake = Fake::new(1500);
    // A notch that leaps most of a window: a whole one cannot be matched, so it is backed up and halved.
    fake.per_notch = 280.0;
    let result = fake.run(&|| false, MAX_HEIGHT);
    assert_eq!(fake.turns[..3], [-1.0, 1.0, -0.5]);
    assert!(fake.whole(&result.frame, 1500), "{:?}", result.end);
}

#[test]
fn a_picture_has_no_more_rows_than_allowed() {
    let mut fake = Fake::new(3000);
    let result = fake.run(&|| false, 1000);
    assert_eq!(result.end, ScrollEnd::Limit);
    assert_eq!(result.frame.height, 1000);
    assert!(result.frame.data == fake.page[..1000 * WIDTH * 4]);
}
