//! The scroll loop (`src/main/studio/scroll/engine.ts`): scrolls the window under the picture with the mouse wheel,
//! takes it again and again and puts the frames together, until the page ends, the user stops it (Esc, moving the mouse,
//! a key or a button, "stop") or it is too long. Everything of the system is behind [`ScrollPorts`].

use super::stitch::{Added, Frame, Stitcher};

/// A place on the screen, in its pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Point {
    pub x: i32,
    pub y: i32,
}

/// A part of the screen, in its pixels.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Area {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

pub trait ScrollPorts {
    /// Whether the wheel at this point reaches the window that is scrolled: it is under the point and in front.
    fn reaches(&mut self, point: Point) -> bool;
    /// A picture of the area; none once no picture of it may be taken.
    fn grab(&mut self, area: Area) -> Result<Option<Frame>, String>;
    fn cursor(&mut self) -> Option<Point>;
    fn move_cursor(&mut self, point: Point);
    /// A key or a mouse button was pressed since the capture was asked for: the user is doing something.
    fn pressed(&mut self) -> bool;
    /// Turns the mouse wheel by `notches` (negative scrolls down, also parts of one); false when the system would not
    /// take it.
    fn wheel(&mut self, notches: f64) -> bool;
    fn sleep(&mut self, ms: u64);
}

pub struct ScrollRequest {
    /// The window's part of the screen.
    pub area: Area,
    /// A place off the page where the pointer waits, so that no hover is in the pictures.
    pub park: Point,
    /// How far one notch of the wheel is likely to scroll, in pixels: tells repeating lines apart at the first step.
    pub notch: f64,
    /// The most rows the picture may have.
    pub max_height: usize,
}

/// Why it ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScrollEnd {
    End,
    Stopped,
    Mouse,
    Covered,
    Refused,
    Lost,
    Limit,
}

#[derive(Debug)]
pub struct ScrollResult {
    pub frame: Frame,
    /// How far the page was scrolled, 0 when nothing moved, and why the capture ended.
    pub scrolled: usize,
    pub end: ScrollEnd,
}

/// The most steps and rows of one capture.
pub const MAX_STEPS: usize = 80;
pub const MAX_HEIGHT: usize = 20_000;
/// The user moved the mouse to stop when the pointer is further than this from where it waits; a nudge does not.
const MOVED_PX: f64 = 100.0;
/// The part of the window that one step is meant to scroll: enough overlap is left to match.
const STEP_SHARE: f64 = 0.4;
const MAX_NOTCHES: f64 = 6.0;
const SETTLE_FIRST_MS: u64 = 100;
const SETTLE_BETWEEN_MS: u64 = 70;
const SETTLE_TRIES: usize = 14;
/// A wait for a page that loads as it is scrolled, before it is taken to have ended.
const LOAD_WAIT_MS: u64 = 700;
const END_TRIES: usize = 2;
const RECOVERIES: usize = 3;

/// Whether two pictures are the same but for a blinking caret or a spinner.
fn settled(a: &Frame, b: &Frame) -> bool {
    if a.data == b.data {
        return true;
    }
    if a.data.len() != b.data.len() {
        return false;
    }
    let allowed = (a.width as f64 * a.height as f64 * 0.0005).ceil() as usize;
    let different = a
        .data
        .as_chunks::<4>()
        .0
        .iter()
        .zip(b.data.as_chunks::<4>().0)
        .filter(|(first, second)| first != second)
        .take(allowed + 1)
        .count();
    different <= allowed
}

fn distance(a: Point, b: Point) -> f64 {
    f64::from(a.x - b.x).hypot(f64::from(a.y - b.y))
}

enum Turned {
    Sent,
    Ended(ScrollEnd),
}

struct Loop<'a> {
    ports: &'a mut dyn ScrollPorts,
    request: &'a ScrollRequest,
    stopped: &'a dyn Fn() -> bool,
    /// Where the pointer was put last: only while it is there is it given back to where the user had it.
    placed: Point,
    /// The user took the mouse or a key: the pointer is left where they have it.
    taken_over: bool,
}

impl Loop<'_> {
    fn place(&mut self, point: Point) {
        self.ports.move_cursor(point);
        self.placed = point;
    }

    fn user_acts(&mut self) -> bool {
        let park = self.request.park;
        let moved = self
            .ports
            .cursor()
            .is_some_and(|cursor| distance(cursor, park) > MOVED_PX);
        self.taken_over = self.taken_over || moved || self.ports.pressed();
        self.taken_over
    }

    /// The picture once the scrolling has come to rest; none when no picture may be taken.
    fn rest(&mut self) -> Result<Option<Frame>, String> {
        let area = self.request.area;
        self.ports.sleep(SETTLE_FIRST_MS);
        let Some(mut previous) = self.ports.grab(area)? else {
            return Ok(None);
        };
        // The keys are looked at between pictures too, so that a short press is not missed.
        for _ in 0..SETTLE_TRIES {
            if (self.stopped)() || self.user_acts() {
                break;
            }
            self.ports.sleep(SETTLE_BETWEEN_MS);
            let Some(next) = self.ports.grab(area)? else {
                return Ok(None);
            };
            if settled(&previous, &next) {
                return Ok(Some(next));
            }
            previous = next;
        }
        Ok(Some(previous))
    }

    /// Turns the wheel over the window, or says why it may not.
    fn turn(&mut self, notches: f64) -> Turned {
        let area = self.request.area;
        let wheel_at = Point {
            x: area.x + area.width / 2,
            y: area.y + area.height / 2,
        };
        if (self.stopped)() {
            return Turned::Ended(ScrollEnd::Stopped);
        }
        if self.user_acts() {
            return Turned::Ended(ScrollEnd::Mouse);
        }
        let reaches = self.ports.reaches(wheel_at);
        // Looking took a moment: the user may have acted meanwhile.
        if (self.stopped)() {
            return Turned::Ended(ScrollEnd::Stopped);
        }
        if self.user_acts() {
            return Turned::Ended(ScrollEnd::Mouse);
        }
        if !reaches {
            return Turned::Ended(ScrollEnd::Covered);
        }
        self.place(wheel_at);
        // Where the pointer cannot be told, nor can what the wheel would reach.
        let Some(at) = self.ports.cursor() else {
            return Turned::Ended(ScrollEnd::Covered);
        };
        // Someone else holds the mouse: the wheel would go to whatever is under it.
        if distance(at, wheel_at) > 2.0 {
            self.taken_over = true;
            return Turned::Ended(ScrollEnd::Mouse);
        }
        if !self.ports.wheel(notches) {
            return Turned::Ended(ScrollEnd::Refused);
        }
        self.ports.sleep(20);
        match self.ports.cursor() {
            Some(after) if distance(after, wheel_at) > 2.0 => self.taken_over = true,
            _ => self.place(self.request.park),
        }
        Turned::Sent
    }

    fn scroll(&mut self) -> Result<(Stitcher, usize, ScrollEnd), String> {
        let area = self.request.area;
        let max_height = self.request.max_height;
        self.place(self.request.park);
        let first = self.rest()?.ok_or("No picture may be taken.")?;
        let mut stitcher = Stitcher::new(first);
        let mut scrolled = 0;
        let mut end = ScrollEnd::Limit;
        let mut notches: f64 = 1.0;
        // Fewer once a step has leapt past what could be matched.
        let mut most = MAX_NOTCHES;
        let mut per_notch: Option<f64> = None;
        let mut still = 0;
        let mut recoveries = 0;
        for _ in 0..MAX_STEPS {
            if let Turned::Ended(why) = self.turn(-notches) {
                end = why;
                break;
            }
            let Some(frame) = self.rest()? else {
                end = ScrollEnd::Covered;
                break;
            };
            let expected = per_notch.unwrap_or(self.request.notch) * notches;
            match stitcher.add(frame, Some(expected)) {
                Added::Moved(offset) => {
                    scrolled += offset;
                    let per = offset as f64 / notches;
                    per_notch = Some(per);
                    notches =
                        most.min((f64::from(area.height) * STEP_SHARE / per).floor().max(1.0));
                    still = 0;
                }
                Added::Still => {
                    still += 1;
                    // Before anything moved there is nothing to wait for: it does not scroll.
                    if still > (if scrolled > 0 { END_TRIES } else { 1 }) {
                        end = ScrollEnd::End;
                        break;
                    }
                    self.ports.sleep(LOAD_WAIT_MS);
                }
                Added::Lost if recoveries < RECOVERIES => {
                    // Scrolled too far to be matched: back up and take smaller steps.
                    recoveries += 1;
                    if let Turned::Ended(why) = self.turn(notches) {
                        end = why;
                        break;
                    }
                    if self.rest()?.is_none() {
                        end = ScrollEnd::Covered;
                        break;
                    }
                    notches = if notches > 1.0 {
                        (notches / 2.0).ceil()
                    } else {
                        notches / 2.0
                    };
                    most = notches;
                }
                Added::Lost => {
                    end = ScrollEnd::Lost;
                    break;
                }
            }
            if stitcher.length() >= max_height {
                break;
            }
            if self.taken_over {
                end = ScrollEnd::Mouse;
                break;
            }
        }
        Ok((stitcher, scrolled, end))
    }
}

/// Scrolls and stitches; the pointer goes back to where the user had it unless they took it. `stopped` is Esc or "stop".
pub fn scroll_and_stitch(
    ports: &mut dyn ScrollPorts,
    request: &ScrollRequest,
    stopped: &dyn Fn() -> bool,
) -> Result<ScrollResult, String> {
    let origin = ports.cursor();
    let mut run = Loop {
        ports,
        request,
        stopped,
        placed: request.park,
        taken_over: false,
    };
    let scrolled = run.scroll();
    let (placed, taken_over) = (run.placed, run.taken_over);
    if let (Some(origin), false, Some(now)) = (origin, taken_over, ports.cursor())
        && distance(now, placed) <= 2.0
    {
        ports.move_cursor(origin);
    }
    let (stitcher, scrolled, end) = scrolled?;
    Ok(ScrollResult {
        frame: stitcher.result(request.max_height),
        scrolled,
        end,
    })
}
