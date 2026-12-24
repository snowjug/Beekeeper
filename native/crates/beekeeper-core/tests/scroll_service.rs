//! A whole scroll capture on a fake desktop: the window of the picture and no other, never one that is off limits, and
//! the user's keys stop it.

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use beekeeper_core::actions::Picture;
use beekeeper_core::scroll::engine::{Area, Point, ScrollEnd};
use beekeeper_core::scroll::service::{
    Outcome, Screen, ScrollSystem, Shown, Target, capture, picture_shown, under,
};
use beekeeper_core::scroll::stitch::Frame;
use beekeeper_core::scroll::target::ScreenWindow;
use serde_json::{Value, json};

const WIDTH: usize = 240;
const VIEW: usize = 300;
const ROWS: usize = 1200;

/// The screens side by side: the window is on the left one.
const LEFT: Area = Area {
    x: 0,
    y: 0,
    width: 1024,
    height: 768,
};
const RIGHT: Area = Area {
    x: 1024,
    y: 0,
    width: 1024,
    height: 768,
};

fn mix(value: u32) -> u8 {
    let mut mixed = (value ^ (value >> 16)).wrapping_mul(0x45d_9f3b);
    mixed = (mixed ^ (mixed >> 16)).wrapping_mul(0x45d_9f3b);
    ((mixed ^ (mixed >> 16)) >> 24) as u8
}

fn page_rows() -> Vec<u8> {
    let mut data = vec![255; ROWS * WIDTH * 4];
    for y in 0..ROWS {
        for x in 0..WIDTH {
            let grey = mix((y as u32) * 4096 + (x as u32 >> 3) + 1);
            data[(y * WIDTH + x) * 4..][..3].fill(grey);
        }
    }
    data
}

struct Desk {
    page: Vec<u8>,
    at: usize,
    cursor: Point,
    app: &'static str,
    /// A key is pressed from this turn of the wheel on.
    key_after: Option<usize>,
    turns: usize,
    activated: usize,
    /// The window does not come to the front at so many asks.
    refusals: usize,
    grabbed: usize,
    title: String,
    title_cut: bool,
    settings: Rc<RefCell<Value>>,
    /// The settings from this many turns on, and the pictures taken until then; 0 turns is the first activation.
    change: Option<(usize, Value)>,
    grabbed_until_change: usize,
    /// The screen that the pointer is on.
    pointer_on: Rc<Cell<Area>>,
    /// The windows were looked at; it was waited for after an activation.
    looked: Rc<Cell<bool>>,
    waited: Rc<Cell<bool>>,
    /// A key is pressed while it is waited for after an activation.
    key_in_wait: bool,
}

impl Desk {
    fn new() -> Self {
        Desk {
            page: page_rows(),
            at: 0,
            cursor: Point { x: 900, y: 900 },
            app: "notepad",
            key_after: None,
            turns: 0,
            activated: 0,
            refusals: 0,
            grabbed: 0,
            title: "Notes".to_string(),
            title_cut: false,
            settings: Rc::new(RefCell::new(json!({}))),
            change: None,
            grabbed_until_change: 0,
            pointer_on: Rc::new(Cell::new(LEFT)),
            looked: Rc::default(),
            waited: Rc::default(),
            key_in_wait: false,
        }
    }

    fn change_settings(&mut self) {
        if let Some((turns, settings)) = &self.change
            && *turns == self.turns
        {
            *self.settings.borrow_mut() = settings.clone();
            self.grabbed_until_change = self.grabbed;
        }
    }

    fn window(&self) -> ScreenWindow {
        ScreenWindow {
            id: 7,
            pid: 70,
            app: self.app.to_string(),
            title: self.title.clone(),
            title_cut: self.title_cut,
            bounds: Area {
                x: 10,
                y: 20,
                width: WIDTH as i32,
                height: VIEW as i32,
            },
            own: false,
            click_through: false,
            topmost: false,
            shell: false,
        }
    }
}

impl ScrollSystem for Desk {
    fn screen(&mut self) -> Result<Screen, String> {
        self.looked.set(true);
        Ok(Screen {
            monitor: self.pointer_on.get(),
            work: self.pointer_on.get(),
            windows: vec![self.window()],
            front: Some(7),
        })
    }

    fn activate(&mut self, _: u64) -> bool {
        self.activated += 1;
        self.change_settings();
        self.activated > self.refusals
    }

    fn grab(&mut self, area: Area) -> Result<Frame, String> {
        self.grabbed += 1;
        assert_eq!((area.width, area.height), (WIDTH as i32, VIEW as i32));
        Ok(Frame {
            width: WIDTH,
            height: VIEW,
            data: self.page[self.at * WIDTH * 4..(self.at + VIEW) * WIDTH * 4].to_vec(),
        })
    }

    fn cursor(&mut self) -> Option<Point> {
        Some(self.cursor)
    }

    fn move_cursor(&mut self, point: Point) {
        self.cursor = point;
    }

    fn pressed(&mut self) -> bool {
        self.key_after.is_some_and(|after| self.turns >= after)
            || (self.key_in_wait && self.waited.get())
    }

    fn wheel(&mut self, notches: f64) -> bool {
        self.turns += 1;
        let by = (notches * 60.0).round() as i64;
        self.at = (self.at as i64 - by).clamp(0, (ROWS - VIEW) as i64) as usize;
        self.change_settings();
        true
    }

    fn sleep(&mut self, _: u64) {
        if self.activated > 0 {
            self.waited.set(true);
        }
    }
}

fn target() -> Target {
    Target {
        id: 7,
        pid: 70,
        app: "notepad".to_string(),
        work: LEFT,
    }
}

fn shot() -> Picture {
    Picture {
        png: Vec::new(),
        width: LEFT.width as u32,
        height: LEFT.height as u32,
        shows: None,
        asked: 0,
    }
}

#[test]
fn a_picture_notes_the_screen_and_window_it_shows() {
    let mut desk = Desk::new();
    let picture = picture_shown(Some(&mut desk), || Ok::<_, ()>(shot())).unwrap();
    let shown = Shown {
        screen: LEFT,
        target: Some(target()),
    };
    assert_eq!(picture.shows, Some(shown));

    // The pointer went to the other screen while the picture was taken: which one it shows cannot be told.
    let pointer = desk.pointer_on.clone();
    let picture = picture_shown(Some(&mut desk), || {
        pointer.set(RIGHT);
        Ok::<_, ()>(shot())
    })
    .unwrap();
    assert_eq!(picture.shows, None);
}

#[test]
fn a_scroll_stays_on_the_screen_of_the_picture() {
    let mut desk = Desk::new();
    let picture = picture_shown(Some(&mut desk), || Ok::<_, ()>(shot())).unwrap();
    let target = picture.shows.and_then(|shows| shows.target).unwrap();
    // While it is saved, and until "Scroll capture", the pointer goes to the other screen.
    desk.pointer_on.set(RIGHT);
    let outcome = capture(&mut desk, &target, &|| json!({}), 1.0, &|| false);
    let Outcome::Picture { frame, .. } = outcome else {
        panic!("{outcome:?}");
    };
    assert_eq!(frame.height, ROWS);
}

#[test]
fn the_window_of_the_picture_is_scrolled_whole() {
    let mut desk = Desk::new();
    let screen = desk.screen().unwrap();
    assert_eq!(under(&screen), Some(target()));
    let outcome = capture(&mut desk, &target(), &|| json!({}), 1.0, &|| false);
    let Outcome::Picture { frame, .. } = outcome else {
        panic!("{outcome:?}");
    };
    assert_eq!(frame.height, ROWS);
    assert!(frame.data == desk.page);
    assert_eq!((desk.activated, desk.cursor), (1, Point { x: 900, y: 900 }));
}

#[test]
fn another_window_or_a_secret_is_not_scrolled() {
    let gone = Target { id: 8, ..target() };
    let mut desk = Desk::new();
    let outcome = capture(&mut desk, &gone, &|| json!({}), 1.0, &|| false);
    assert!(matches!(outcome, Outcome::Nothing), "{outcome:?}");

    let mut desk = Desk::new();
    desk.app = "KeePass";
    let secret = Target {
        app: "KeePass".to_string(),
        ..target()
    };
    let outcome = capture(&mut desk, &secret, &|| json!({}), 1.0, &|| false);
    assert!(matches!(outcome, Outcome::NotAllowed), "{outcome:?}");
    assert_eq!((desk.activated, desk.turns), (0, 0));

    let mut desk = Desk::new();
    let covered = json!({ "guardian": { "coverInCaptures": true } });
    let outcome = capture(&mut desk, &target(), &|| covered.clone(), 1.0, &|| false);
    assert!(matches!(outcome, Outcome::NotAllowed), "{outcome:?}");
}

#[test]
fn a_never_rule_holds_for_titles_that_hide_or_cut_its_words() {
    let never = json!({ "guardian": { "appRules": [
        { "app": "Notepad", "title": "Confidential", "access": "never" },
    ] } });
    let titles = [
        ("Confi\u{200b}dential plans".to_string(), false),
        ("\u{ff23}\u{ff4f}nfidential".to_string(), false),
        // Only the beginning could be read: the words may be further on.
        (format!("{} plans", "A".repeat(600)), true),
    ];
    for (title, title_cut) in titles {
        let mut desk = Desk::new();
        desk.title = title.clone();
        desk.title_cut = title_cut;
        let outcome = capture(&mut desk, &target(), &|| never.clone(), 1.0, &|| false);
        assert!(
            matches!(outcome, Outcome::NotAllowed),
            "{title:?}: {outcome:?}"
        );
        assert_eq!(
            (desk.activated, desk.turns, desk.grabbed),
            (0, 0, 0),
            "{title:?}"
        );
    }
    // Another title is scrolled.
    let mut desk = Desk::new();
    desk.title = "Shopping list".to_string();
    let outcome = capture(&mut desk, &target(), &|| never.clone(), 1.0, &|| false);
    assert!(matches!(outcome, Outcome::Picture { .. }), "{outcome:?}");
}

#[test]
fn guardian_as_set_while_it_scrolls_ends_it() {
    let never = json!({ "guardian": { "appRules": [{ "app": "Notepad", "access": "never" }] } });
    let covered = json!({ "guardian": { "coverInCaptures": true } });
    for changed in [never.clone(), covered] {
        let mut desk = Desk::new();
        desk.change = Some((2, changed.clone()));
        let settings = desk.settings.clone();
        let live = || settings.borrow().clone();
        let outcome = capture(&mut desk, &target(), &live, 1.0, &|| false);
        let Outcome::Picture { frame, end } = outcome else {
            panic!("{changed}: {outcome:?}");
        };
        // What was taken before the change is kept; nothing is turned or taken after it.
        assert_eq!(end, ScrollEnd::Covered, "{changed}");
        assert!(frame.height < ROWS, "{changed}");
        assert_eq!(
            (desk.turns, desk.grabbed),
            (2, desk.grabbed_until_change),
            "{changed}"
        );

        // Before the first picture.
        let mut desk = Desk::new();
        desk.change = Some((0, changed.clone()));
        let settings = desk.settings.clone();
        let live = || settings.borrow().clone();
        let outcome = capture(&mut desk, &target(), &live, 1.0, &|| false);
        assert!(
            matches!(outcome, Outcome::NotAllowed),
            "{changed}: {outcome:?}"
        );
        assert_eq!((desk.turns, desk.grabbed), (0, 0), "{changed}");
    }

    // Before it is asked to the front again.
    let mut desk = Desk::new();
    desk.refusals = 1;
    desk.change = Some((0, never));
    let settings = desk.settings.clone();
    let live = || settings.borrow().clone();
    let outcome = capture(&mut desk, &target(), &live, 1.0, &|| false);
    assert!(matches!(outcome, Outcome::NotAllowed), "{outcome:?}");
    assert_eq!(desk.activated, 1);
}

#[test]
fn nothing_is_brought_to_the_front_after_a_stop_or_a_key() {
    // A stop while it waits to ask again.
    let mut desk = Desk::new();
    desk.refusals = 2;
    let waited = desk.waited.clone();
    let outcome = capture(&mut desk, &target(), &|| json!({}), 1.0, &|| waited.get());
    assert!(matches!(outcome, Outcome::Stopped), "{outcome:?}");
    assert_eq!(desk.activated, 1);

    // A key while it waits to ask again.
    let mut desk = Desk::new();
    desk.refusals = 2;
    desk.key_in_wait = true;
    let outcome = capture(&mut desk, &target(), &|| json!({}), 1.0, &|| false);
    assert!(matches!(outcome, Outcome::Stopped), "{outcome:?}");
    assert_eq!(desk.activated, 1);

    // A stop while the windows are looked at.
    let mut desk = Desk::new();
    let looked = desk.looked.clone();
    let outcome = capture(&mut desk, &target(), &|| json!({}), 1.0, &|| looked.get());
    assert!(matches!(outcome, Outcome::Stopped), "{outcome:?}");
    assert_eq!(desk.activated, 0);
}

#[test]
fn a_key_or_stop_ends_it() {
    let mut desk = Desk::new();
    desk.key_after = Some(2);
    let outcome = capture(&mut desk, &target(), &|| json!({}), 1.0, &|| false);
    let Outcome::Picture { frame, .. } = outcome else {
        panic!("{outcome:?}");
    };
    assert!(frame.height < ROWS);
    assert_eq!(desk.turns, 2);

    let mut desk = Desk::new();
    let outcome = capture(&mut desk, &target(), &|| json!({}), 1.0, &|| true);
    assert!(matches!(outcome, Outcome::Stopped), "{outcome:?}");
    assert_eq!(desk.turns, 0);
}
