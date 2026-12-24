//! What requests come to: the app's cards and words, with a platform that only notes what it is asked.

use std::cell::{Cell, RefCell};
use std::sync::{Arc, Mutex};

use beekeeper_core::actions::{
    Battery, Confirmations, ErrorKind, FetchError, Machine, MediaAction, MediaOutcome, NoteBook,
    Outcome, Pending, Picture, Platform, PowerAction, Run, SettingsPage, Stops, SystemError,
    SystemInfo, Ticket, TimerBook, Volume, WeatherCache, answer, confirm, counted_down, submit,
};
use beekeeper_core::apps::{AppKind, InstalledApp};
use beekeeper_core::commands::{Context, Intent, Turn, normalize::normalize};
use beekeeper_core::processes::RunningProcess;
use beekeeper_core::studio::{
    Captures, Dismiss, Session, Taken, hand_over, keep_long, new_capture,
};
use chrono::Utc;
use serde_json::{Value, json};

/// 2026-06-15 10:30 UTC, a Monday.
const NOW: i64 = 1_781_519_400_000;

#[derive(Default)]
struct Fake {
    log: RefCell<Vec<String>>,
    /// Esc, pressed while the apps are listed, the windows asked to close or the first program is ended.
    esc: Option<Stops>,
    /// The card's Cancel, pressed while the question "c" ends a program.
    cancel: Option<Arc<Mutex<Confirmations>>>,
    /// An app called "Browser" is installed too.
    browser_app: bool,
    /// Two apps with names of five words are installed too.
    long_named_apps: bool,
    /// The Store's apps could not be listed.
    unlisted: bool,
    /// Stops while a picture is saved, which then cannot be taken away.
    stuck: Option<Stops>,
    /// The clipboard refuses pictures.
    no_copy: bool,
}

impl Fake {
    fn note(&self, what: String) {
        self.log.borrow_mut().push(what);
    }

    fn press_esc(&self) {
        if let Some(stops) = &self.esc {
            stops.stop();
        }
    }
}

impl Platform for Fake {
    fn open_url(&self, url: &str) -> bool {
        self.note(format!("open {url}"));
        true
    }
    fn volume(&self) -> Result<Volume, SystemError> {
        Ok(Volume {
            percent: 40,
            muted: false,
        })
    }
    fn set_volume(&self, percent: u8) -> Result<Volume, SystemError> {
        self.note(format!("set {percent}"));
        Ok(Volume {
            percent,
            muted: false,
        })
    }
    fn adjust_volume(&self, delta: i16) -> Result<Volume, SystemError> {
        self.note(format!("adjust {delta}"));
        Ok(Volume {
            percent: 30,
            muted: false,
        })
    }
    fn set_muted(&self, muted: bool) -> Result<Volume, SystemError> {
        Ok(Volume { percent: 30, muted })
    }
    fn brightness(&self) -> Result<Option<u8>, SystemError> {
        Ok(None)
    }
    fn set_brightness(&self, _: u8) -> Result<u8, SystemError> {
        Err(SystemError::new(ErrorKind::Unsupported, "no"))
    }
    fn battery(&self) -> Result<Battery, SystemError> {
        Ok(Battery {
            has_battery: true,
            percent: Some(62),
            charging: false,
            on_ac: false,
            minutes_remaining: Some(135),
        })
    }
    fn system_info(&self) -> Result<SystemInfo, SystemError> {
        Ok(SystemInfo {
            os: "Windows 11 Pro (build 26100)".into(),
            cpu_name: "Test CPU".into(),
            cores: 8,
            cpu_percent: 12.4,
            memory_total: 16 << 30,
            memory_used: 13 << 29,
            drive: "C:".into(),
            disk_total: 2 << 40,
            disk_free: 512 << 30,
            uptime_seconds: 3 * 86_400 + 4 * 3600 + 59,
        })
    }
    fn set_dark_mode(&self, dark: Option<bool>) -> Result<bool, SystemError> {
        self.note(format!("dark {dark:?}"));
        Ok(dark.unwrap_or(true))
    }
    fn lock(&self) -> Result<(), SystemError> {
        self.note("lock".into());
        Ok(())
    }
    fn open_windows(&self) -> Result<Vec<RunningProcess>, SystemError> {
        let window = |pid: u32, name: &str, title: &str| RunningProcess {
            pid,
            name: name.to_string(),
            title: title.to_string(),
        };
        Ok(vec![
            window(10, "chrome", "New Tab - Google Chrome"),
            window(20, "WINWORD", "Report - Word"),
        ])
    }
    /// Word does not close: it asks to save.
    fn close_windows(&self, programs: &[RunningProcess]) -> Result<Vec<u32>, SystemError> {
        self.press_esc();
        for program in programs {
            self.note(format!("close {}", program.name));
        }
        Ok(programs
            .iter()
            .filter(|program| program.name == "WINWORD")
            .map(|program| program.pid)
            .collect())
    }
    fn end_process(&self, program: &RunningProcess) -> Result<(), SystemError> {
        self.note(format!("end {}", program.name));
        self.press_esc();
        if let Some(confirms) = &self.cancel {
            assert_eq!(confirms.lock().unwrap().cancel(Some("c")), 1);
        }
        Ok(())
    }
    fn get_json(&self, url: &str, _: u64) -> Result<Value, FetchError> {
        let Some(word) = url.strip_prefix("https://api.dictionaryapi.dev/api/v2/entries/en/")
        else {
            return Err(FetchError::Network);
        };
        self.note(format!("define {word}"));
        match word {
            "serendipity" => Ok(json!([{
                "word": "serendipity",
                "phonetics": [{}, { "text": "/ˌsɛɹ.ən.ˈdɪp.ɪ.ti/" }],
                "meanings": [{ "partOfSpeech": "noun", "synonyms": ["chance"],
                    "definitions": [{ "definition": " Finding good things by chance. " }] }],
                "sourceUrls": ["file:///x", "https://en.wiktionary.org/wiki/serendipity"]
            }])),
            "zzqxv" => Err(FetchError::Status(404)),
            _ => Err(FetchError::Timeout),
        }
    }
    fn empty_bin(&self) -> Result<(), SystemError> {
        self.note("empty bin".into());
        Ok(())
    }
    fn power(&self, action: PowerAction) -> Result<(), SystemError> {
        self.note(format!("power {action:?}"));
        Ok(())
    }
    fn open_settings_page(&self, page: SettingsPage) -> Result<(), SystemError> {
        self.note(format!("settings {page:?}"));
        Ok(())
    }
    fn control_media(&self, action: MediaAction) -> Result<MediaOutcome, SystemError> {
        self.note(format!("media {action:?}"));
        Ok(MediaOutcome::Done)
    }
    fn close_noted(&self) -> Result<String, SystemError> {
        self.note("close noted".into());
        Ok("notepad".to_string())
    }
    fn activate(&self, program: &RunningProcess) -> Result<(), SystemError> {
        self.note(format!("activate {}", program.name));
        Ok(())
    }
    fn capture_screen(&self) -> Result<Picture, SystemError> {
        self.note("capture".into());
        self.press_esc();
        Ok(Picture {
            png: vec![1],
            width: 1920,
            height: 1080,
            shows: None,
            asked: 0,
        })
    }
    fn save_picture(&self, stem: &str, _png: &[u8]) -> Result<String, SystemError> {
        self.note(format!("save {stem}"));
        if let Some(stops) = &self.stuck {
            stops.stop();
        }
        Ok(format!("/pictures/{stem}.png"))
    }
    fn overwrite_picture(&self, path: &str, _png: &[u8]) -> Result<(), SystemError> {
        self.note(format!("overwrite {path}"));
        Ok(())
    }
    fn remove_picture(&self, path: &str) -> Result<(), SystemError> {
        self.note(format!("remove {path}"));
        match self.stuck {
            Some(_) => Err(SystemError::new(ErrorKind::Failed, "In use.")),
            None => Ok(()),
        }
    }
    fn notify(&self, title: &str, body: &str) {
        self.note(format!("notify {title}: {body}"));
    }
    fn copy_text(&self, text: &str) -> bool {
        self.note(format!("copy text {text}"));
        true
    }
    fn copy_image(&self, _png: &[u8]) -> Result<(), SystemError> {
        self.note("copy".into());
        match self.no_copy {
            true => Err(SystemError::new(ErrorKind::Failed, "In use.")),
            false => Ok(()),
        }
    }
    fn trash_picture(&self, path: &str) -> Result<(), SystemError> {
        self.note(format!("trash {path}"));
        Ok(())
    }
    fn installed_apps(&self) -> Result<Vec<InstalledApp>, SystemError> {
        self.press_esc();
        let shortcut =
            |name: &str| InstalledApp::new(name, AppKind::Shortcut, format!("{name}.lnk"));
        let mut apps = [
            "Google Chrome",
            "Visual Studio 2022",
            "Visual Studio Installer",
        ]
        .map(shortcut)
        .to_vec();
        if self.browser_app {
            apps.push(shortcut("Browser"));
        }
        if self.long_named_apps {
            apps.push(shortcut("Review Suite Dashboard Enterprise Alpha"));
            apps.push(shortcut("Review Suite Dashboard Enterprise Beta"));
        }
        Ok(apps)
    }
    fn apps_unlisted(&self) -> Option<SystemError> {
        self.unlisted
            .then(|| SystemError::new(ErrorKind::Failed, "The Store apps could not be listed."))
    }
    fn launch_app(&self, app: &InstalledApp) -> Result<(), SystemError> {
        self.note(format!("launch {}", app.target));
        Ok(())
    }
}

fn ask(
    fake: &Fake,
    text: &str,
    command: Option<(&'static str, Value)>,
    heard: bool,
    read_only: bool,
) -> Outcome {
    let context = Context {
        now: NOW,
        zone: &Utc,
        heard,
        turns: &[],
    };
    let intent = command.map(|(id, slots)| Intent {
        id,
        score: 1.0,
        slots,
        input: normalize(text),
    });
    let general = json!({ "units": "metric", "weatherLocation": { "mode": "auto", "city": "" } });
    let weather = Mutex::new(WeatherCache::default());
    let run = Run {
        context: &context,
        zone_name: "UTC",
        read_only: &move || read_only,
        local_only: false,
        cover_captures: false,
        platform: fake,
        new_id: &|| "1".to_string(),
        general: &general,
        weather: &weather,
        timers: &Mutex::default(),
        notes: &Mutex::default(),
        confirms: &Mutex::default(),
        ticket: &Stops::default().request(),
        last_answer: None,
    };
    answer(text, intent.as_ref(), &run)
}

fn said(outcome: &Outcome) -> &str {
    outcome.speech.as_deref().unwrap_or_default()
}

#[test]
fn the_time_in_a_named_place() {
    let fake = Fake::default();
    let tokyo = ask(
        &fake,
        "what time is it in tokyo",
        Some(("datetime", json!({ "focus": "time", "place": "tokyo" }))),
        false,
        false,
    );
    assert_eq!(tokyo.cards[0]["timeText"], "7:30 PM");
    assert_eq!(tokyo.cards[0]["zone"], "Asia/Tokyo");
    assert_eq!(tokyo.cards[0]["iso"], "2026-06-15T10:30:00.000Z");
    assert_eq!(said(&tokyo), "It's 7:30 PM in Tokyo.");

    let today = ask(
        &fake,
        "what's the date",
        Some(("datetime", json!({ "focus": "date" }))),
        false,
        false,
    );
    assert_eq!(said(&today), "Today is Monday, June 15, 2026.");

    let narnia = ask(
        &fake,
        "time in narnia",
        Some(("datetime", json!({ "focus": "time", "place": "narnia" }))),
        false,
        false,
    );
    assert_eq!(
        narnia.cards[0]["actions"][0]["url"],
        "https://www.bing.com/search?q=time%20in%20narnia"
    );
}

#[test]
fn volume_brightness_and_battery() {
    let fake = Fake::default();
    let down = ask(
        &fake,
        "volume down",
        Some((
            "volume",
            json!({ "action": "step", "direction": "down", "amount": 10 }),
        )),
        false,
        false,
    );
    assert_eq!(*fake.log.borrow(), ["adjust -10"]);
    assert_eq!(down.cards[0]["title"], "Volume 30%");
    assert_eq!(down.auto_close_ms, Some(2500));

    let dim = ask(
        &fake,
        "dim the screen",
        Some((
            "brightness",
            json!({ "action": "step", "direction": "down", "amount": 10 }),
        )),
        false,
        false,
    );
    assert_eq!(dim.cards[0]["title"], "Brightness can't be changed here");

    let battery = ask(
        &fake,
        "battery status",
        Some(("battery", json!({ "focus": "level" }))),
        false,
        false,
    );
    assert_eq!(
        said(&battery),
        "Your battery is at 62 percent, about 2 hours and 15 minutes left."
    );
}

#[test]
fn read_only_refuses_changes_and_answers_questions() {
    let fake = Fake::default();
    let set = ask(
        &fake,
        "set volume to 10",
        Some(("volume", json!({ "action": "set", "percent": 10 }))),
        false,
        true,
    );
    assert_eq!(set.cards[0]["title"], "Read-only mode is on");
    let search = ask(&fake, "something unknown", None, false, true);
    assert_eq!(search.cards[0]["title"], "Read-only mode is on");
    assert!(fake.log.borrow().is_empty());

    let read = ask(
        &fake,
        "what's the volume",
        Some(("volume", json!({ "action": "get" }))),
        false,
        true,
    );
    assert_eq!(read.cards[0]["title"], "Volume 40%");
}

/// What the app keeps between requests.
#[derive(Default)]
struct Kept {
    weather: Mutex<WeatherCache>,
    timers: Mutex<TimerBook>,
    notes: Mutex<NoteBook>,
    turns: Mutex<Vec<Turn>>,
    last_answer: Mutex<Option<(u64, String)>>,
    confirms: Arc<Mutex<Confirmations>>,
    stops: Stops,
    ids: Cell<u32>,
    /// When the next request is asked, after `NOW`.
    at: Cell<i64>,
    /// Writes that fail: all of them, or only the first.
    full_disk: bool,
    held_once: Cell<bool>,
    /// Read-only mode is switched on right after the next request is let through.
    switched_on: Option<Cell<bool>>,
}

/// The machine that answers a request or a button with what is kept.
fn with_machine<T>(
    fake: &Fake,
    kept: &Kept,
    ticket: &Ticket,
    read_only_now: &dyn Fn() -> bool,
    answer: impl FnOnce(&Machine) -> T,
) -> T {
    answer(&Machine {
        now: NOW + kept.at.get(),
        zone: &Utc,
        zone_name: "UTC",
        platform: fake,
        new_id: &|| {
            kept.ids.set(kept.ids.get() + 1);
            kept.ids.get().to_string()
        },
        weather: &kept.weather,
        timers: &kept.timers,
        notes: &kept.notes,
        turns: &kept.turns,
        last_answer: &kept.last_answer,
        save: &|| !kept.full_disk && !kept.held_once.replace(false),
        read_only_now,
        confirms: &kept.confirms,
        ticket,
    })
}

/// What `assistant:submit` does with the bar's input and the settings of the moment.
fn send_from(fake: &Fake, kept: &Kept, source: &str, text: &str, settings: &Value) -> Value {
    let switched_on = || kept.switched_on.as_ref().is_some_and(|on| on.replace(true));
    with_machine(fake, kept, &kept.stops.request(), &switched_on, |machine| {
        submit(
            &json!({ "text": text, "source": source }),
            settings,
            machine,
        )
    })
    .unwrap()
}

fn send(fake: &Fake, kept: &Kept, text: &str, settings: &Value) -> Value {
    send_from(fake, kept, "text", text, settings)
}

/// What `assistant:confirm` does.
fn yes(fake: &Fake, kept: &Kept, id: &str, read_only: bool) -> Value {
    with_machine(
        fake,
        kept,
        &kept.stops.confirmed(),
        &|| read_only,
        |machine| confirm(id, machine),
    )
}

/// What the app does when a countdown ends.
fn count_out(fake: &Fake, kept: &Kept, id: &str, read_only: bool) -> Value {
    with_machine(
        fake,
        kept,
        &kept.stops.confirmed(),
        &|| read_only,
        |machine| counted_down(id, machine),
    )
}

/// Asks for a shutdown and presses its button: the countdown's answer.
fn shut_down(fake: &Fake, kept: &Kept) -> (String, Value) {
    let asked = send(fake, kept, "shut down", &json!({}));
    let card = &asked["cards"][0];
    assert_eq!(card["title"], "Shut down this PC?", "{asked}");
    assert_eq!(card["countdownSeconds"], 10);
    let id = card["confirmId"].as_str().unwrap().to_string();
    let counting = yes(fake, kept, &id, false);
    assert_eq!(counting["status"], "countdown", "{counting}");
    (id, counting)
}

#[test]
fn a_word_is_looked_up_in_the_dictionary() {
    let fake = Fake::default();
    let kept = Kept::default();
    let found = send(&fake, &kept, "define serendipity", &json!({}));
    let card = &found["cards"][0];
    assert_eq!(card["kind"], "definition", "{found}");
    assert_eq!(
        card["sourceUrl"],
        "https://en.wiktionary.org/wiki/serendipity"
    );
    assert_eq!(
        card["copyText"],
        "serendipity /ˌsɛɹ.ən.ˈdɪp.ɪ.ti/\nnoun: Finding good things by chance."
    );
    assert_eq!(
        found["speech"],
        "serendipity, noun. Finding good things by chance."
    );
    let missing = send(&fake, &kept, "what does zzqxv mean", &json!({}));
    assert_eq!(missing["cards"][0]["title"], "I couldn't find \"zzqxv\"");
    let offline = send(&fake, &kept, "define resilient", &json!({}));
    assert_eq!(
        offline["cards"][0]["title"],
        "I couldn't reach the dictionary"
    );
    assert_eq!(
        *fake.log.borrow(),
        ["define serendipity", "define zzqxv", "define resilient"]
    );
}

#[test]
fn a_shutdown_waits_out_a_countdown_after_the_yes() {
    let fake = Fake::default();
    let kept = Kept::default();
    let (id, counting) = shut_down(&fake, &kept);
    let card = &counting["card"];
    let seconds = |name: &str| card[name].as_i64().unwrap() / 1000;
    assert_eq!(seconds("endsAt") - seconds("startedAt"), 10);
    // A second click gets the same answer, and nothing is done yet.
    assert_eq!(yes(&fake, &kept, &id, false), counting);
    assert!(fake.log.borrow().is_empty());
    assert_eq!(count_out(&fake, &kept, &id, false)["title"], "Done");
    assert_eq!(*fake.log.borrow(), ["power Shutdown"]);
}

#[test]
fn cancel_stop_or_read_only_mode_during_a_countdown_keeps_the_pc_on() {
    let fake = Fake::default();
    let kept = Kept::default();
    let (id, _) = shut_down(&fake, &kept);
    assert_eq!(kept.confirms.lock().unwrap().cancel(Some(&id)), 1);
    assert_eq!(count_out(&fake, &kept, &id, false)["title"], "Cancelled");
    assert_eq!(yes(&fake, &kept, &id, false)["status"], "unknown");

    let (id, _) = shut_down(&fake, &kept);
    send(&fake, &kept, "stop", &json!({}));
    assert_eq!(count_out(&fake, &kept, &id, false)["title"], "Cancelled");

    let (id, _) = shut_down(&fake, &kept);
    let held = count_out(&fake, &kept, &id, true);
    assert!(
        held["detail"].as_str().unwrap().contains("Read-only"),
        "{held}"
    );
    assert!(fake.log.borrow().is_empty());
}

#[test]
fn the_bin_is_emptied_only_after_a_yes_and_settings_pages_open() {
    let fake = Fake::default();
    let kept = Kept::default();
    let asked = send(&fake, &kept, "empty the recycle bin", &json!({}));
    let card = &asked["cards"][0];
    assert_eq!(card["title"], "Empty the Recycle Bin?");
    assert_eq!(card.get("countdownSeconds"), None);
    assert!(fake.log.borrow().is_empty());
    let id = card["confirmId"].as_str().unwrap();
    assert_eq!(yes(&fake, &kept, id, false)["status"], "executed");

    let opened = send(&fake, &kept, "open bluetooth settings", &json!({}));
    assert_eq!(opened["cards"][0]["title"], "Opening Bluetooth settings");
    let read_only = json!({ "guardian": { "readOnly": true } });
    send(&fake, &kept, "sound settings", &read_only);
    assert_eq!(*fake.log.borrow(), ["empty bin", "settings Bluetooth"]);
}

#[test]
fn a_file_named_from_the_root_of_a_drive_is_never_searched() {
    let fake = Fake::default();
    let result = send(
        &fake,
        &Kept::default(),
        r"read \Users\Alice\payroll.csv",
        &json!({}),
    );
    assert!(fake.log.borrow().is_empty(), "{result}");
}

#[test]
fn a_screenshot_is_saved_unless_the_request_is_stopped_or_read_only_mode_comes_on() {
    let fake = Fake::default();
    let shot = send(&fake, &Kept::default(), "take a screenshot", &json!({}));
    assert_eq!(shot["speech"], "Screenshot saved.");
    let stem = fake.log.borrow()[1].trim_start_matches("save ").to_string();
    assert!(stem.starts_with("Screenshot 2026-06-15 "), "{stem}");
    assert_eq!(shot["cards"][0]["path"], format!("/pictures/{stem}.png"));

    let fake = Fake::default();
    let part = send(
        &fake,
        &Kept::default(),
        "take a screenshot of this window",
        &json!({}),
    );
    assert_eq!(
        part["cards"][0]["title"],
        "I can only take the whole screen"
    );
    assert!(fake.log.borrow().is_empty());

    // Read-only mode comes on while the screen is taken: nothing is written.
    let (fake, kept) = (Fake::default(), Kept::default());
    let after_the_capture = || !fake.log.borrow().is_empty();
    let ticket = kept.stops.request();
    let request = json!({ "text": "take a screenshot", "source": "text" });
    let answer = with_machine(&fake, &kept, &ticket, &after_the_capture, |machine| {
        submit(&request, &json!({}), machine)
    })
    .unwrap();
    assert_eq!(answer["cards"][0]["title"], "Read-only mode is on");
    assert_eq!(*fake.log.borrow(), ["capture"]);

    // Esc while the screen is taken: nothing is written either.
    let kept = Kept::default();
    let fake = Fake {
        esc: Some(kept.stops.clone()),
        ..Fake::default()
    };
    let answer = send(&fake, &kept, "take a screenshot", &json!({}));
    assert_eq!(answer["cards"], json!([]));
    assert_eq!(*fake.log.borrow(), ["capture"]);
}

#[test]
fn no_screenshot_is_taken_while_sensitive_programs_are_to_be_covered() {
    let fake = Fake::default();
    let covered = json!({ "guardian": { "coverInCaptures": true } });
    let result = send(&fake, &Kept::default(), "take a screenshot", &covered);
    assert_eq!(result["cards"][0]["title"], "No screenshot was taken");
    assert!(fake.log.borrow().is_empty(), "{:?}", fake.log.borrow());
}

#[test]
fn a_screenshot_that_cannot_be_taken_away_is_told_outside_the_bar() {
    let kept = Kept::default();
    let fake = Fake {
        stuck: Some(kept.stops.clone()),
        ..Fake::default()
    };
    send(&fake, &kept, "take a screenshot", &json!({}));
    let log = fake.log.borrow();
    assert!(
        log.last()
            .is_some_and(|line| line.starts_with("notify A screenshot was left behind: /pictures/")),
        "{log:?}"
    );
}

#[test]
fn new_capture_saves_only_what_the_settings_say() {
    let never = || false;
    let log_of = |capture: Value| {
        let fake = Fake::default();
        let settings = json!({ "capture": capture });
        let taken = new_capture(&settings, &fake, "Shot", &never, &never).unwrap();
        let Taken::Picture(picture) = taken else {
            panic!("{taken:?}");
        };
        (picture.saved, fake.log.into_inner())
    };
    // "Save automatically" off: the picture stays in memory.
    let kept_in_memory = (None, vec!["capture".to_string()]);
    assert_eq!(log_of(json!({ "autoSave": false })), kept_in_memory);
    // Unless there is neither a preview nor a copy of it: it would be lost.
    let (saved, log) = log_of(json!({ "autoSave": false, "openStudio": false }));
    assert_eq!(saved.as_deref(), Some("/pictures/Shot.png"));
    assert_eq!(log, ["capture", "save Shot"]);
    assert_eq!(log_of(json!({})).1, ["capture", "save Shot"]);
}

#[test]
fn new_capture_writes_nothing_once_ended_or_read_only() {
    let never = || false;
    let fake = Fake::default();
    let after_the_capture = || !fake.log.borrow().is_empty();
    let ended = new_capture(&json!({}), &fake, "Shot", &never, &after_the_capture);
    assert!(matches!(ended, Ok(Taken::Ended)), "{ended:?}");
    assert_eq!(*fake.log.borrow(), ["capture"]);

    let fake = Fake::default();
    let after_the_capture = || !fake.log.borrow().is_empty();
    let refused = new_capture(&json!({}), &fake, "Shot", &after_the_capture, &never);
    assert!(refused.is_err(), "{refused:?}");
    assert_eq!(*fake.log.borrow(), ["capture"]);

    // Ended while it was written: the file is taken away again.
    let fake = Fake::default();
    let after_the_save = || fake.log.borrow().len() > 1;
    let ended = new_capture(&json!({}), &fake, "Shot", &never, &after_the_save);
    assert!(matches!(ended, Ok(Taken::Ended)), "{ended:?}");
    assert_eq!(
        *fake.log.borrow(),
        ["capture", "save Shot", "remove /pictures/Shot.png"]
    );
}

#[test]
fn system_info_says_what_was_asked() {
    let fake = Fake::default();
    let kept = Kept::default();
    let ask = |text: &str| send(&fake, &kept, text, &json!({}));
    let overview = ask("system info");
    assert_eq!(
        overview["speech"],
        "CPU 12 percent, memory 41 percent, 512 GB free on drive C:."
    );
    let card = &overview["cards"][0];
    assert_eq!(card["kind"], "sysinfo");
    assert_eq!(card["memory"]["usagePercent"], 40.6);
    assert_eq!(card["disk"]["usagePercent"], 75.0);
    assert_eq!(
        ask("how much ram do i have")["speech"],
        "You're using 6.5 GB of 16 GB of memory, about 41 percent."
    );
    assert_eq!(
        ask("how much disk space is free")["speech"],
        "You have 512 GB free on drive C:, out of 2 TB."
    );
    assert_eq!(
        ask("cpu usage")["speech"],
        "CPU usage is 12 percent on your 8-core Test CPU."
    );
    assert_eq!(
        ask("how long has my pc been on")["speech"],
        "Your PC has been on for 3 days and 4 hours."
    );
}

#[test]
fn a_search_and_a_step_are_both_done() {
    let fake = Fake::default();
    let kept = Kept::default();
    let both = send(
        &fake,
        &kept,
        "Search for cats and set a timer for 5 minutes",
        &json!({}),
    );
    assert_eq!(
        fake.log.borrow()[0],
        "open https://www.bing.com/search?q=cats"
    );
    assert_eq!(both["cards"].as_array().map(Vec::len), Some(2));
    assert_eq!(
        both["speech"],
        "Searching Bing for cats. Timer set for 5 minutes"
    );
    assert_eq!(kept.timers.lock().unwrap().list(NOW).len(), 1);
    // Nothing here emails, and no command takes the whole: the search is made, and the rest is said not to be done.
    let searched = send(
        &fake,
        &kept,
        "open google and search for dogs and email them to sam",
        &json!({}),
    );
    assert_eq!(
        fake.log.borrow()[1],
        "open https://www.google.com/search?q=dogs"
    );
    assert_eq!(
        searched["cards"][1]["detail"],
        "I did not do \"email them to sam\". Ask for it on its own."
    );
    // After a how-to, a step that deletes something kept here is neither done nor searched for.
    let kept_out = send(
        &fake,
        &kept,
        "search for how to sleep better and delete the reminder",
        &json!({}),
    );
    assert_eq!(
        fake.log.borrow()[2],
        "open https://www.bing.com/search?q=how%20to%20sleep%20better"
    );
    assert_eq!(
        kept_out["cards"][1]["detail"],
        "I did not do \"delete the reminder\". Ask for it on its own."
    );
}

#[test]
fn a_how_to_search_deletes_no_note_and_searches_only_the_question() {
    let fake = Fake::default();
    let kept = Kept::default();
    send(&fake, &kept, "take a note buy milk", &json!({}));
    let searched = send(
        &fake,
        &kept,
        "google how to create a note and delete a note",
        &json!({}),
    );
    assert_eq!(
        *fake.log.borrow(),
        ["open https://www.google.com/search?q=how%20to%20create%20a%20note"]
    );
    assert_eq!(searched["cards"][1]["title"], "I only searched");
    let listed = send(&fake, &kept, "show my notes", &json!({}));
    assert!(listed.to_string().contains("buy milk"), "{listed}");
}

#[test]
fn a_rung_alarm_and_short_answers_are_understood() {
    let fake = Fake::default();
    let kept = Kept::default();
    for stop in [
        "stop the alarm",
        "stop the alarm now",
        "hey, stop the alarm",
    ] {
        let quiet = send(&fake, &kept, stop, &json!({}));
        assert_eq!(quiet["cards"][0]["title"], "No alarm is ringing", "{stop}");
    }
    for (answer, minutes) in [("five", 5), ("hey, five", 5), ("ten minutes now", 10)] {
        send(&fake, &kept, "set a timer", &json!({}));
        let timer = send(&fake, &kept, answer, &json!({}));
        let speech = format!("Timer set for {minutes} minutes");
        assert_eq!(timer["speech"], speech, "{answer}");
    }
    for answer in ["tomorrow morning", "make it tomorrow morning"] {
        send(&fake, &kept, "remind me to call mom", &json!({}));
        let reminder = send(&fake, &kept, answer, &json!({}));
        let speech = reminder["speech"].as_str().unwrap();
        assert!(
            speech.contains("tomorrow at 9:00 AM"),
            "{answer}: {reminder}"
        );
    }
    assert!(fake.log.borrow().is_empty());
}

#[test]
fn dark_mode_is_set_and_toggled() {
    let fake = Fake::default();
    let kept = Kept::default();
    let light = send(&fake, &kept, "switch to light mode", &json!({}));
    assert_eq!(light["speech"], "Light mode on.");
    let toggled = send(&fake, &kept, "toggle dark mode", &json!({}));
    assert_eq!(toggled["cards"][0]["title"], "Dark mode on");
    let read_only = json!({ "guardian": { "readOnly": true } });
    send(&fake, &kept, "dark mode", &read_only);
    assert_eq!(*fake.log.borrow(), ["dark Some(false)", "dark None"]);
}

#[test]
fn the_last_answer_is_said_again_and_copied() {
    let fake = Fake::default();
    let kept = Kept::default();
    let title = |result: &Value| result["cards"][0]["title"].clone();
    let nothing = send(&fake, &kept, "copy that", &json!({}));
    assert_eq!(title(&nothing), "Nothing to copy yet");
    let nothing = send(&fake, &kept, "repeat that", &json!({}));
    assert_eq!(title(&nothing), "Nothing to repeat yet");

    send(&fake, &kept, "what is 6 times 7", &json!({}));
    // A card with no text of its own leaves the answer before it.
    send(&fake, &kept, "lock my pc", &json!({}));
    let copied = send(&fake, &kept, "copy that", &json!({}));
    assert_eq!(title(&copied), "Copied to clipboard");
    assert_eq!(
        fake.log.borrow().last().map(String::as_str),
        Some("copy text 42")
    );
    let again = send(&fake, &kept, "say that again", &json!({}));
    assert_eq!(again["speech"], "42");
}

#[test]
fn a_long_picture_is_neither_saved_nor_copied_once_read_only() {
    let fake = Fake::default();
    let picture = Picture {
        png: vec![1],
        width: 1,
        height: 2,
        shows: None,
        asked: 0,
    };
    let settings = json!({ "capture": { "autoCopy": true } });
    // Read-only mode came on while it scrolled.
    let kept = keep_long(&settings, &fake, "Long", &picture, &|| true);
    assert_eq!((kept.saved, kept.unsaved), (None, false));
    assert!(fake.log.borrow().is_empty(), "{:?}", fake.log.borrow());

    // Or while it was saved.
    let after_the_save = || !fake.log.borrow().is_empty();
    let kept = keep_long(&settings, &fake, "Long", &picture, &after_the_save);
    assert_eq!(kept.saved.as_deref(), Some("/pictures/Long.png"));
    assert_eq!(*fake.log.borrow(), ["save Long"]);

    fake.log.borrow_mut().clear();
    keep_long(&settings, &fake, "Long", &picture, &|| false);
    assert_eq!(*fake.log.borrow(), ["save Long", "copy"]);
}

#[test]
fn an_idle_preview_closes_after_the_set_time() {
    let mut dismiss = Dismiss::default();
    dismiss.arm(3, 1_000);
    assert_eq!(dismiss.wait(1_000), Some(3_000));
    assert!(!dismiss.fire(3_999));
    // What the user does starts the time again.
    dismiss.activity(false, 3_500);
    assert!(!dismiss.fire(4_000));
    assert!(dismiss.fire(6_500));
    assert!(!dismiss.fire(10_000));
    // Closed or replaced, or never: nothing is due.
    dismiss.arm(3, 0);
    dismiss.disarm();
    assert_eq!(dismiss.wait(0), None);
    dismiss.arm(0, 0);
    assert_eq!(dismiss.wait(0), None);
}

#[test]
fn a_preview_stays_while_it_is_worked_at_or_another_capture_runs() {
    let mut dismiss = Dismiss::default();
    dismiss.arm(1, 0);
    // A menu or an edit is open.
    dismiss.activity(true, 500);
    assert!(!dismiss.fire(60_000));
    dismiss.activity(false, 60_000);
    assert!(dismiss.fire(61_000));
    // A scroll capture or "New capture" runs.
    dismiss.arm(1, 0);
    dismiss.hold();
    dismiss.activity(false, 500);
    assert!(!dismiss.fire(60_000));
    dismiss.release(60_000);
    assert!(!dismiss.fire(60_999));
    assert!(dismiss.fire(61_000));
}

#[test]
fn a_long_picture_that_cannot_be_copied_is_said_so() {
    let fake = Fake {
        no_copy: true,
        ..Fake::default()
    };
    let picture = Picture {
        png: vec![1],
        width: 1,
        height: 2,
        shows: None,
        asked: 0,
    };
    let settings = json!({ "capture": { "autoCopy": true } });
    let kept = keep_long(&settings, &fake, "Long", &picture, &|| false);
    assert_eq!(kept.saved.as_deref(), Some("/pictures/Long.png"));
    assert_eq!(
        *fake.log.borrow(),
        [
            "save Long",
            "copy",
            "notify Screenshot not copied: Use Copy in the preview."
        ]
    );
}

#[test]
fn a_capture_ended_while_it_is_copied_is_not_opened() {
    let fake = Fake::default();
    let picture = Picture {
        png: vec![1],
        width: 1,
        height: 1,
        shows: None,
        asked: 0,
    };
    let settings = json!({ "capture": { "autoCopy": true } });
    // Esc, "stop", closing the Studio or a later capture while it is copied.
    let while_copied = || !fake.log.borrow().is_empty();
    assert!(!hand_over(
        &settings,
        &fake,
        &picture,
        &|| false,
        &while_copied
    ));
    assert_eq!(*fake.log.borrow(), ["copy"]);
    // Ended before: not even copied.
    fake.log.borrow_mut().clear();
    assert!(!hand_over(&settings, &fake, &picture, &|| false, &|| true));
    assert!(fake.log.borrow().is_empty(), "{:?}", fake.log.borrow());
    assert!(hand_over(&settings, &fake, &picture, &|| false, &|| false));
}

#[test]
fn a_later_capture_or_closing_the_studio_ends_a_capture() {
    let captures = Captures::default();
    // A screenshot is asked for by voice and taken, then "New capture": the voice one does not replace it.
    let seen = captures.latest();
    let newer = captures.ask();
    assert!(captures.follow(seen).is_none());
    assert!(!captures.ended(newer));
    // One taken after it takes its place.
    let voice = captures.follow(captures.latest()).unwrap();
    assert!(captures.ended(newer));
    // Closing an earlier preview ends "New capture", not the voice screenshot's preview.
    captures.close();
    assert!(!captures.ended(voice));
    let asked = captures.ask();
    assert!(captures.ended(voice));
    captures.close();
    assert!(captures.ended(asked));
}

#[test]
fn new_capture_during_a_scroll_capture_ends_it_and_takes_none() {
    let captures = Captures::default();
    assert!(!captures.finish_scroll());
    let scroll = captures.scroll();
    assert!(!captures.finishing(scroll));
    // The screenshot key: the scrolling ends with what it has, and nothing supersedes it.
    assert!(captures.finish_scroll());
    assert!(captures.finishing(scroll));
    assert!(!captures.ended(scroll));
    captures.scrolled(scroll);
    assert!(!captures.finish_scroll());
}

#[test]
fn capture_studio_never_writes_over_the_picture_as_taken_and_deletes_what_it_wrote() {
    let fake = Fake::default();
    let png = |n: u8| [b"\x89PNG\r\n\x1a\n".as_slice(), &[n]].concat();
    let picture = Picture {
        png: png(0),
        width: 1,
        height: 1,
        shows: None,
        asked: 0,
    };
    let saved = Some("/pictures/shot.png".to_string());
    let mut session = Session::new("s".to_string(), picture, saved, NOW);
    let as_taken = session.save(None, "Beekeeper", &fake);
    assert_eq!(as_taken["path"], "/pictures/shot.png");
    // An edit gets a file of its own, which later edits write over.
    let edited = session.save(Some(&png(1)), "Beekeeper", &fake);
    assert_eq!(edited["path"], "/pictures/Beekeeper.png");
    assert_eq!(session.save(Some(&png(2)), "Beekeeper", &fake)["ok"], true);
    assert_eq!(
        session.save(Some(b"GIF89a"), "Beekeeper", &fake)["ok"],
        false
    );
    assert_eq!(session.delete(&fake)["ok"], true);
    assert_eq!(session.delete(&fake)["ok"], false);
    assert_eq!(
        *fake.log.borrow(),
        [
            "save Beekeeper",
            "overwrite /pictures/Beekeeper.png",
            "trash /pictures/shot.png",
            "trash /pictures/Beekeeper.png",
        ]
    );
}

#[test]
fn a_file_at_a_root_is_never_searched_on_the_web() {
    for text in [
        r"read \a",
        r"open \x",
        "read /x",
        r"read \a:private",
        "read /$payroll",
        "open /+medical",
        "read /[payroll]",
        r"read \[payroll]",
        r"open \+medical",
        r"read \$payroll",
        "read /x/secret-payroll",
        "read /private-report.txt",
        "read /x:private-medical-records",
        r"read \x:private-medical-records",
        "read the file /[payroll]",
        "open file /$payroll",
        r#"read "/[payroll]""#,
        // c-sec 170127: words that describe the file, in a folder of the system, typed with its capitals.
        r"read the error log C:\ProgramData\Acme\deal-price-917.log",
        // c-adv 233842: names that look like a pattern's escapes are files when they are read.
        r"read the file at \u2026",
        r"read the file \t",
        r"open \d",
    ] {
        let fake = Fake::default();
        let result = send(&fake, &Kept::default(), text, &json!({}));
        assert!(fake.log.borrow().is_empty(), "{text}: {result}");
    }
    // A question about a pattern is still searched.
    let fake = Fake::default();
    send(&fake, &Kept::default(), r"explain \d+ in regex", &json!({}));
    assert_eq!(fake.log.borrow().len(), 1);
}

#[test]
fn keep_questions_on_this_pc_searches_nothing_that_was_not_asked_for() {
    let fake = Fake::default();
    let settings = json!({ "ai": { "localOnly": true } });
    let result = send(
        &fake,
        &Kept::default(),
        "explain the meaning of this confidential project codename",
        &settings,
    );
    assert_eq!(
        result["cards"][0]["title"],
        "Keep questions on this PC is on"
    );
    assert!(fake.log.borrow().is_empty());
}

#[test]
fn a_search_of_the_users_own_things_is_never_the_webs() {
    let fake = Fake::default();
    // The app reads them as its local search (not ported yet: refused), a file search and a search of the notes.
    for text in [
        "search my pc for payroll",
        "find payroll in my documents",
        "search my private medical notes",
        // macOS and Linux paths.
        "summarize /home/alice/work/payroll.pdf",
        "summarize /Users/alice/work/payroll.pdf",
    ] {
        let result = send(&fake, &Kept::default(), text, &json!({}));
        assert_ne!(result["cards"][0]["kind"], "search", "{text}");
    }
    assert!(fake.log.borrow().is_empty());
    // The refusal suggests nothing that would only be refused again.
    let refused = send(
        &fake,
        &Kept::default(),
        "find my tax report on this PC",
        &json!({}),
    );
    let detail = refused["cards"][0]["detail"].as_str().unwrap_or_default();
    assert!(!detail.contains("search everything"), "{detail}");
}

#[test]
fn an_app_is_opened_asked_about_or_not_found() {
    let fake = Fake::default();
    let kept = Kept::default();
    let settings = json!({});
    let opened = send(&fake, &kept, "open chrome", &settings);
    assert_eq!(opened["cards"][0]["title"], "Opening Google Chrome");
    // Two apps are as close: a question, and its button picks among what was offered.
    let asked = send(&fake, &kept, "open visual studio", &settings);
    assert_eq!(asked["cards"][0]["title"], "Which one did you mean?");
    let button = &asked["cards"][0]["actions"][1];
    assert_eq!(button["label"], "Open Visual Studio Installer");
    let picked = send(&fake, &kept, button["text"].as_str().unwrap(), &settings);
    assert_eq!(
        picked["cards"][0]["title"],
        "Opening Visual Studio Installer"
    );
    // No app of the name: a site of it, or a web search offered.
    send(&fake, &kept, "open youtube", &settings);
    let missing = send(&fake, &kept, "open zzqxv", &settings);
    assert_eq!(missing["cards"][0]["title"], "I couldn't find \"zzqxv\"");
    assert_eq!(
        *fake.log.borrow(),
        [
            "launch Google Chrome.lnk",
            "launch Visual Studio Installer.lnk",
            "open https://www.youtube.com/",
        ]
    );
}

#[test]
fn an_offered_apps_button_still_means_it_after_other_requests_and_is_never_searched() {
    let fake = Fake {
        long_named_apps: true,
        ..Fake::default()
    };
    let kept = Kept::default();
    let asked = send(&fake, &kept, "open review suite", &json!({}));
    let button = &asked["cards"][0]["actions"][0];
    let text = button["text"].as_str().unwrap().to_string();
    let name = button["label"].as_str().unwrap().replace("Open ", "");
    send(&fake, &kept, "what time is it", &json!({}));
    send_from(&fake, &kept, "chip", &text, &json!({}));
    assert_eq!(*fake.log.borrow(), [format!("launch {name}.lnk")]);
    // Long after its question, the button opens nothing and searches nothing.
    kept.at.set(11 * 60_000);
    let old = send_from(&fake, &kept, "chip", &text, &json!({}));
    assert_eq!(old["cards"][0]["title"], "I can't find that app any more");
    assert_eq!(fake.log.borrow().len(), 1);
}

#[test]
fn an_app_is_not_called_absent_while_some_could_not_be_listed() {
    let fake = Fake {
        unlisted: true,
        ..Fake::default()
    };
    let kept = Kept::default();
    let missing = send(&fake, &kept, "open zzqxv", &json!({}));
    assert_eq!(
        missing["cards"][0]["title"], "I couldn't look through your apps",
        "{missing}"
    );
    send(&fake, &kept, "open chrome", &json!({}));
    assert_eq!(*fake.log.borrow(), ["launch Google Chrome.lnk"]);
}

#[test]
fn an_offered_app_called_browser_is_opened_by_its_button() {
    let fake = Fake {
        browser_app: true,
        ..Fake::default()
    };
    let kept = Kept::default();
    let offered = send(&fake, &kept, "open brow", &json!({}));
    let text = offered["cards"][0]["actions"][0]["text"].as_str().unwrap();
    assert_eq!(text, "open browser", "{offered}");
    send(&fake, &kept, text, &json!({}));
    assert_eq!(*fake.log.borrow(), ["launch Browser.lnk"]);
}

#[test]
fn a_spoken_choice_does_not_forgive_a_misheard_verb() {
    let fake = Fake::default();
    let kept = Kept::default();
    let asked = send(&fake, &kept, "open visual studio", &json!({}));
    assert_eq!(asked["cards"][0]["title"], "Which one did you mean?");
    send_from(
        &fake,
        &kept,
        "voice",
        "lunch visual studio installer",
        &json!({}),
    );
    assert!(fake.log.borrow().is_empty());
    send(&fake, &kept, "open visual studio", &json!({}));
    send(&fake, &kept, "lunch visual studio installer", &json!({}));
    assert_eq!(*fake.log.borrow(), ["launch Visual Studio Installer.lnk"]);
}

#[test]
fn an_app_that_does_not_close_is_ended_only_after_a_yes() {
    let fake = Fake::default();
    let kept = Kept::default();
    let settings = json!({});
    let closed = send(&fake, &kept, "close chrome", &settings);
    assert_eq!(closed["cards"][0]["title"], "Closed Google Chrome");
    let ask = || {
        let asked = send(&fake, &kept, "close word", &settings);
        assert_eq!(asked["cards"][0]["kind"], "confirm");
        assert_eq!(asked["cards"][0]["title"], "Word didn't close");
        asked["cards"][0]["confirmId"].as_str().unwrap().to_string()
    };
    let id = ask();
    let refused = yes(&fake, &kept, &id, true);
    assert_eq!(refused["status"], "failed");
    assert!(
        refused["message"]
            .as_str()
            .unwrap()
            .contains("Read-only mode is on")
    );
    // The same question, answered twice, ends the app once.
    let id = ask();
    let executed = json!({ "status": "executed" });
    assert_eq!(yes(&fake, &kept, &id, false), executed);
    assert_eq!(yes(&fake, &kept, &id, false), executed);
    let id = ask();
    send(&fake, &kept, "stop", &settings);
    assert_eq!(
        yes(&fake, &kept, &id, false),
        json!({ "status": "unknown" })
    );
    let gone = send(&fake, &kept, "close zzqxv", &settings);
    assert_eq!(gone["cards"][0]["title"], "Zzqxv isn't running");
    assert_eq!(
        *fake.log.borrow(),
        [
            "close chrome",
            "close WINWORD",
            "close WINWORD",
            "end WINWORD",
            "close WINWORD",
        ]
    );
}

#[test]
fn esc_while_the_apps_are_listed_opens_nothing() {
    let kept = Kept::default();
    let fake = Fake {
        esc: Some(kept.stops.clone()),
        ..Fake::default()
    };
    let result = send(&fake, &kept, "open chrome", &json!({}));
    assert_eq!(result["cards"], json!([]));
    assert!(fake.log.borrow().is_empty());
}

/// A question whether to force close two programs, asked as "c".
fn ask_to_end_two(kept: &Kept) {
    let target = |pid| RunningProcess {
        pid,
        name: "WINWORD".to_string(),
        title: "Report - Word".to_string(),
    };
    kept.confirms.lock().unwrap().ask(
        "c".to_string(),
        NOW,
        Pending::ForceClose {
            name: "Word".to_string(),
            targets: vec![target(20), target(21)],
        },
    );
}

/// Only Esc, "stop" and its Cancel end a force close that was said yes to, as SECURITY.md says.
#[test]
fn a_newer_request_does_not_end_a_force_close_said_yes_to() {
    let kept = Kept::default();
    let fake = Fake::default();
    ask_to_end_two(&kept);
    // Another request comes before each program is ended.
    let a_request_comes = || {
        kept.stops.request();
        false
    };
    let answer = with_machine(
        &fake,
        &kept,
        &kept.stops.confirmed(),
        &a_request_comes,
        |machine| confirm("c", machine),
    );
    assert_eq!(answer["status"], "executed", "{answer}");
    assert_eq!(*fake.log.borrow(), ["end WINWORD", "end WINWORD"]);
}

#[test]
fn a_stop_during_a_force_close_ends_no_more_programs() {
    let kept = Kept::default();
    let fake = Fake {
        esc: Some(kept.stops.clone()),
        ..Fake::default()
    };
    ask_to_end_two(&kept);
    let answer = yes(&fake, &kept, "c", false);
    assert_eq!(answer["status"], "stopped");
    assert_eq!(*fake.log.borrow(), ["end WINWORD"]);
}

#[test]
fn cancel_ends_the_rest_of_a_force_close_that_runs() {
    let kept = Kept::default();
    let fake = Fake {
        cancel: Some(Arc::clone(&kept.confirms)),
        ..Fake::default()
    };
    ask_to_end_two(&kept);
    let answer = yes(&fake, &kept, "c", false);
    assert_eq!(answer["status"], "stopped", "{answer}");
    assert_eq!(*fake.log.borrow(), ["end WINWORD"]);
}

#[test]
fn a_close_that_was_stopped_leaves_no_question_behind() {
    let kept = Kept::default();
    let fake = Fake {
        esc: Some(kept.stops.clone()),
        ..Fake::default()
    };
    let result = send(&fake, &kept, "close word", &json!({}));
    assert_eq!(result["cards"], json!([]));
    assert_eq!(kept.confirms.lock().unwrap().cancel(None), 0);
}

#[test]
fn read_only_switched_on_during_a_force_close_ends_no_more_programs() {
    let kept = Kept::default();
    let fake = Fake::default();
    ask_to_end_two(&kept);
    let after_the_first = || !fake.log.borrow().is_empty();
    let ticket = kept.stops.confirmed();
    let answer = with_machine(&fake, &kept, &ticket, &after_the_first, |machine| {
        confirm("c", machine)
    });
    assert_eq!(answer["status"], "failed", "{answer}");
    assert_eq!(*fake.log.borrow(), ["end WINWORD"]);
}

#[test]
fn read_only_switched_on_while_a_yes_waits_for_a_book_changes_nothing() {
    let fake = Fake::default();
    let kept = Kept::default();
    let settings = json!({});
    send(&fake, &kept, "set a timer for 5 minutes", &settings);
    send(&fake, &kept, "take a note buy milk", &settings);
    let timers = send_from(&fake, &kept, "voice", "cancel all timers", &settings);
    let note = send_from(&fake, &kept, "voice", "delete my last note", &settings);
    // True only while a book is held: read-only mode came on while the yes waited for it.
    let held = || kept.timers.try_lock().is_err() || kept.notes.try_lock().is_err();
    for asked in [timers, note] {
        let id = asked["cards"][0]["confirmId"].as_str().unwrap();
        let ticket = kept.stops.confirmed();
        let answer = with_machine(&fake, &kept, &ticket, &held, |machine| confirm(id, machine));
        assert_eq!(answer["status"], "failed", "{answer}");
    }
    assert_eq!(kept.timers.lock().unwrap().list(NOW).len(), 1);
    assert_eq!(kept.notes.lock().unwrap().list(None, 9).1, 1);
}

#[test]
fn what_is_said_aloud_asks_before_it_deletes_a_note_or_cancels_every_timer() {
    let fake = Fake::default();
    let kept = Kept::default();
    let settings = json!({});
    let said = |text: &str| send_from(&fake, &kept, "voice", text, &settings);
    let id = |asked: &Value| {
        assert_eq!(asked["cards"][0]["kind"], "confirm", "{asked}");
        asked["cards"][0]["confirmId"].as_str().unwrap().to_string()
    };
    let timers = || kept.timers.lock().unwrap().list(NOW).len();
    said("set a timer for 5 minutes");
    said("set a timer for 10 minutes");
    let asked = said("cancel all timers");
    assert_eq!(asked["cards"][0]["title"], "Cancel all 2 timers?");
    assert_eq!(timers(), 2);
    // One set after the question stays.
    said("set a timer for 15 minutes");
    let done = yes(&fake, &kept, &id(&asked), false);
    assert_eq!(done["card"]["title"], "Cancelled 2 timers");
    assert_eq!(timers(), 1);

    said("take a note buy milk");
    let asked = said("delete my last note");
    assert_eq!(asked["cards"][0]["detail"], "buy milk");
    said("take a note call mom");
    let refused = yes(&fake, &kept, &id(&asked), false);
    assert_eq!(refused["status"], "failed");
    assert_eq!(kept.notes.lock().unwrap().list(None, 9).1, 2);
    let asked = said("delete my last note");
    let done = yes(&fake, &kept, &id(&asked), false);
    assert_eq!(done["card"]["detail"], "call mom");
    assert_eq!(kept.notes.lock().unwrap().list(None, 9).1, 1);

    // Typed, it is done at once.
    let typed = send(&fake, &kept, "cancel all timers", &settings);
    assert_eq!(typed["cards"][0]["title"], "Cancelled your timer");
}

#[test]
fn a_newer_request_ends_the_one_before_but_no_yes() {
    let stops = Stops::default();
    let first = stops.request();
    let yes = stops.confirmed();
    let second = stops.request();
    assert!(first.ended() && !second.ended() && !yes.ended());
    stops.stop();
    assert!(second.ended() && yes.ended());
}

#[test]
fn what_plays_is_controlled_and_windows_are_closed_and_gone_to() {
    let fake = Fake::default();
    let kept = Kept::default();
    let paused = send(&fake, &kept, "pause", &json!({}));
    assert_eq!(paused["cards"][0]["title"], "Paused");
    // Nothing is said over what plays.
    assert!(paused.get("speech").is_none());
    let closed = send(&fake, &kept, "close this window", &json!({}));
    assert_eq!(closed["cards"][0]["title"], "Closing notepad");
    let switched = send(&fake, &kept, "switch to chrome", &json!({}));
    assert_eq!(switched["cards"][0]["title"], "chrome");
    assert_eq!(switched["closeNow"], true);
    let missing = send(&fake, &kept, "switch to spotify", &json!({}));
    assert_eq!(missing["cards"][0]["title"], "spotify is not open");
    let read_only = json!({ "guardian": { "readOnly": true } });
    let refused = send(&fake, &kept, "next song", &read_only);
    assert_eq!(refused["cards"][0]["title"], "Read-only mode is on");
    assert_eq!(
        *fake.log.borrow(),
        ["media Pause", "close noted", "activate chrome"]
    );
}

#[test]
fn a_change_that_is_not_on_the_disk_is_not_called_done() {
    let fake = Fake::default();
    let kept = Kept {
        full_disk: true,
        ..Kept::default()
    };
    let titles = |result: &Value| {
        result["cards"]
            .as_array()
            .unwrap()
            .iter()
            .map(|card| card["title"].as_str().unwrap_or_default().to_string())
            .collect::<Vec<_>>()
    };
    let note = send(&fake, &kept, "take a note buy milk", &json!({}));
    assert_eq!(titles(&note), ["Not saved yet"]);
    assert_eq!(note["speech"], "I couldn't save that yet.");
    // The timer counts down, and is said not to be saved.
    let timer = send(&fake, &kept, "set a timer for 5 minutes", &json!({}));
    assert_eq!(timer["cards"][0]["kind"], "timer");
    assert_eq!(titles(&timer).last().unwrap(), "Not saved yet");
    // What changes nothing needs no disk.
    let time = send(&fake, &kept, "what time is it", &json!({}));
    assert_ne!(time["speech"], "I couldn't save that yet.");
    // A lock that clears is no failure.
    let held = Kept {
        held_once: Cell::new(true),
        ..Kept::default()
    };
    let note = send(&fake, &held, "take a note buy bread", &json!({}));
    assert_eq!(titles(&note), ["Note saved"]);
}

#[test]
fn a_late_answer_does_not_become_the_latest_question() {
    let fake = Fake::default();
    let kept = Kept::default();
    // The time was asked before "take a note" and answered after it, both in the same millisecond.
    let older = kept.stops.request();
    let newer = kept.stops.request();
    for (ticket, text) in [(&newer, "take a note"), (&older, "what time is it")] {
        with_machine(&fake, &kept, ticket, &|| false, |machine| {
            submit(
                &json!({ "text": text, "source": "text" }),
                &json!({}),
                machine,
            )
        })
        .unwrap();
    }
    let answered = send(&fake, &kept, "buy milk", &json!({}));
    assert_eq!(answered["cards"][0]["title"], "Note saved");
}

#[test]
fn read_only_switched_on_while_a_change_waits_stops_it() {
    let fake = Fake::default();
    let mut kept = Kept::default();
    let settings = json!({});
    send(&fake, &kept, "take a note buy milk", &settings);
    send(&fake, &kept, "set a timer for 10 minutes", &settings);
    send(&fake, &kept, "delete all my notes", &settings);
    for text in [
        "yes",
        "delete the last note",
        "take a note eggs",
        "cancel the timer",
        "open chrome",
        "close chrome",
        "set a timer for 5 minutes",
        "set an alarm for 7 am",
        "remind me in 10 minutes to call mom",
    ] {
        kept.switched_on = Some(Cell::new(false));
        let refused = send(&fake, &kept, text, &settings);
        assert_eq!(
            refused["cards"][0]["title"], "Read-only mode is on",
            "{text}"
        );
    }
    let notes = kept.notes.lock().unwrap().list(None, 10);
    assert_eq!((notes.0[0].text.as_str(), notes.1), ("buy milk", 1));
    assert_eq!(kept.timers.lock().unwrap().list(NOW).len(), 1);
}

#[test]
fn a_question_of_a_command_is_answered_by_the_next_request() {
    let fake = Fake::default();
    let kept = Kept::default();
    let settings = json!({});
    let asked = send(&fake, &kept, "set a timer", &settings);
    assert_eq!(asked["pin"], true);
    let set = send(&fake, &kept, "5 minutes", &settings);
    assert_eq!(set["cards"][0]["kind"], "timer");
    assert!(fake.log.borrow().is_empty());
}

#[test]
fn an_unread_request_is_searched_only_when_typed() {
    let fake = Fake::default();
    let heard = ask(&fake, "  the  weather was nice ", None, true, false);
    assert!(fake.log.borrow().is_empty());
    assert_eq!(heard.cards[0]["title"], "“the weather was nice”");
    assert_eq!(
        heard.cards[0]["actions"][0]["url"],
        "https://www.bing.com/search?q=the%20weather%20was%20nice"
    );
    assert_eq!(heard.speech, None);

    let typed = ask(&fake, "best pizza near me", None, false, false);
    assert_eq!(
        *fake.log.borrow(),
        ["open https://www.bing.com/search?q=best%20pizza%20near%20me"]
    );
    assert_eq!(typed.cards[0]["kind"], "search");
    assert_eq!(said(&typed), "Searching the web for best pizza near me");

    let empty = ask(&fake, "   ", None, false, false);
    assert_eq!(empty.cards[0]["title"], "I didn't catch that");
}
