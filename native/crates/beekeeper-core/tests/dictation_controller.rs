//! The life of one dictation, with the app played by a script.

use std::cell::{Cell, RefCell};
use std::rc::{Rc, Weak};

use beekeeper_core::actions::Stops;
use beekeeper_core::dictation::controller::{
    Alarm, Cancel, Dictation, Phase, Ports, Source, Target, Timer, Typed,
};
use beekeeper_core::dictation::{messages, privileged};
use serde_json::{Value, json};

const EDITOR: Target = Target { id: 7, pid: 70 };
const CHAT: Target = Target { id: 8, pid: 80 };
const BAR: Target = Target { id: 1, pid: 10 };

#[derive(Default)]
struct App {
    log: RefCell<Vec<String>>,
    alarms: RefCell<Vec<(u64, Alarm)>>,
    settings: RefCell<Value>,
    front: Cell<Option<Target>>,
    heard: RefCell<String>,
    typed: Cell<Option<Typed>>,
    elevated: Cell<bool>,
    /// The `/proc/<pid>/status` of the window's program, as X11 reads it.
    program_status: RefCell<Option<&'static str>>,
    no_clipboard: Cell<bool>,
    no_pill: Cell<bool>,
    now: Cell<u64>,
    /// Pressed while the words are transcribed.
    esc_during_transcribe: Cell<bool>,
    /// What runs for the user, which Esc stops.
    stops: Stops,
    /// After this many characters the window closes and another program is given its handle.
    recycled_after: Cell<Option<usize>>,
    /// After this many characters the microphone is switched off in the settings.
    mic_off_after: Cell<Option<usize>>,
    me: RefCell<Weak<Dictation<App>>>,
}

impl App {
    fn note(&self, what: impl Into<String>) {
        self.log.borrow_mut().push(what.into());
    }
    fn took(&self) -> Vec<String> {
        std::mem::take(&mut self.log.borrow_mut())
    }
    fn has(&self, what: &str) -> bool {
        self.log.borrow().iter().any(|line| line.starts_with(what))
    }
}

impl Ports for App {
    fn settings(&self) -> Value {
        self.settings.borrow().clone()
    }
    fn foreground(&self) -> Option<Target> {
        self.front.get()
    }
    fn can_type(&self) -> bool {
        true
    }
    fn is_own(&self, target: &Target, _: Source) -> bool {
        *target == BAR
    }
    fn blocks_input(&self, _: &Target) -> bool {
        let ours = "Uid:\t1000\t1000\t1000\t1000\n";
        self.elevated.get()
            || self
                .program_status
                .borrow()
                .is_some_and(|status| privileged(ours, status, b"/usr/bin/xterm\0"))
    }
    fn release_own_focus(&self) {
        self.note("release focus");
    }
    fn sleep(&self, ms: u64) {
        self.now.set(self.now.get() + ms);
    }
    fn stop_assistant_listening(&self) {
        self.note("stop the bar listening");
    }
    fn pause_wake(&self, paused: bool) {
        self.note(format!("wake paused {paused}"));
    }
    fn mic_active(&self, active: bool) {
        self.note(format!("mic {active}"));
    }
    fn show_pill(&self, _: Option<&Target>) -> bool {
        self.note("show pill");
        !self.no_pill.get()
    }
    fn look(&self) -> Value {
        json!({ "theme": "dark", "accent": "#f00", "appearanceSeq": 2, "hotkey": "Ctrl+Alt+D" })
    }
    fn pill_start(&self, payload: Value) {
        self.note(format!("start {payload}"));
    }
    fn pill_stop(&self, submit: bool) {
        self.note(format!("stop {submit}"));
    }
    fn pill_status(&self, status: Value) {
        let phase = status["phase"].as_str().unwrap_or_default().to_string();
        let said = status["message"].as_str().or(status["text"].as_str());
        self.note(format!("status {phase} {}", said.unwrap_or_default()));
    }
    fn hide_pill(&self) {
        self.note("hide pill");
    }
    fn destroy_pill(&self) {
        self.note("destroy pill");
    }
    fn escape(&self, armed: bool) {
        self.note(format!("esc {armed}"));
    }
    fn stop_running(&self) {
        self.stops.stop();
    }
    fn transcribe(&self, _: &[f32], language: &str) -> Result<String, String> {
        self.note(format!("transcribe {language}"));
        if self.esc_during_transcribe.get()
            && let Some(me) = self.me.borrow().upgrade()
        {
            me.cancel(Cancel::User);
        }
        Ok(self.heard.borrow().clone())
    }
    fn type_text(
        &self,
        target: &Target,
        text: &str,
        paste: bool,
        go_on: &dyn Fn() -> bool,
    ) -> Typed {
        if !go_on() {
            return Typed::Stopped(0);
        }
        let how = if paste { "paste" } else { "type" };
        self.note(format!("{how} {} {text:?}", target.id));
        if let Some(after) = self.recycled_after.get() {
            self.front.set(Some(Target {
                pid: target.pid + 1,
                ..*target
            }));
            if !go_on() {
                return Typed::Stopped(after);
            }
        }
        if let Some(after) = self.mic_off_after.get() {
            self.settings.borrow_mut()["voice"]["microphoneAllowed"] = json!(false);
            if !go_on() {
                return Typed::Stopped(after);
            }
        }
        self.typed.get().unwrap_or(Typed::All)
    }
    fn copy(&self, text: &str) -> bool {
        self.note(format!("copy {text:?}"));
        !self.no_clipboard.get()
    }
    fn alarm(&self, ms: u64, alarm: Alarm) {
        self.alarms.borrow_mut().push((ms, alarm));
    }
    fn now(&self) -> u64 {
        self.now.get()
    }
}

fn app() -> Rc<Dictation<App>> {
    let app = App {
        settings: RefCell::new(json!({
            "dictation": { "enabled": true, "language": "inherit", "method": "type",
                "silenceSeconds": 2, "spokenPunctuation": true },
            "voice": { "microphoneAllowed": true, "language": "auto", "micDeviceId": "default",
                "earcons": true },
        })),
        ..App::default()
    };
    app.front.set(Some(EDITOR));
    *app.heard.borrow_mut() = "hello full stop".to_string();
    let dictation = Rc::new(Dictation::new(app));
    *dictation.ports().me.borrow_mut() = Rc::downgrade(&dictation);
    dictation
}

/// A second of speech.
fn speech() -> Vec<f32> {
    (0..16_000)
        .map(|n| if n % 2 == 0 { 0.1 } else { -0.1 })
        .collect()
}

/// The last alarm asked for of this timer.
fn last(dictation: &Dictation<App>, timer: Timer) -> (u64, Alarm) {
    *dictation
        .ports()
        .alarms
        .borrow()
        .iter()
        .rfind(|(_, alarm)| alarm.timer == timer)
        .expect("an alarm")
}

/// The shortcut, then the shortcut again, then what the pill recorded.
fn dictate(dictation: &Dictation<App>) -> Value {
    dictation.toggle(Source::Hotkey);
    assert_eq!(dictation.phase(), Phase::Listening);
    dictation.toggle(Source::Hotkey);
    dictation.submit(&speech())
}

#[test]
fn types_what_was_said_into_the_window_that_had_the_keyboard() {
    let dictation = app();
    dictation.toggle(Source::Hotkey);
    let log = dictation.ports().took();
    assert_eq!(
        &log[..5],
        [
            "esc false",
            "wake paused true",
            "stop the bar listening",
            "show pill",
            "esc true"
        ]
    );
    assert_eq!(log[5], "mic true");
    assert!(log[6].starts_with("start "), "{log:?}");
    let start: Value = serde_json::from_str(&log[6][6..]).expect("JSON");
    assert_eq!(start["silenceMs"], 2000);
    assert_eq!(start["language"], "auto");
    assert_eq!(start["maxSeconds"], 60);

    dictation.toggle(Source::Hotkey);
    assert_eq!(dictation.ports().took(), ["stop true"]);
    assert_eq!(
        dictation.submit(&speech()),
        json!({ "ok": true, "text": "Hello." })
    );
    let log = dictation.ports().took();
    for line in [
        "transcribe auto",
        "type 7 \"Hello.\"",
        "status done Hello.",
        "mic false",
        "wake paused false",
        "esc false",
    ] {
        assert!(log.iter().any(|l| l == line), "{line} in {log:?}");
    }
    let (ms, hide) = last(&dictation, Timer::Hide);
    assert_eq!(ms, 1200);
    dictation.expired(hide);
    assert_eq!(dictation.phase(), Phase::Idle);
    assert_eq!(dictation.ports().took(), ["hide pill"]);
}

#[test]
fn goes_on_with_the_sentence_in_the_same_window() {
    let dictation = app();
    assert_eq!(dictate(&dictation)["ok"], true);
    dictation.ports().took();
    assert_eq!(dictate(&dictation)["ok"], true);
    assert!(dictation.ports().has("type 7 \" Hello.\""));

    dictation.ports().took();
    dictation.ports().front.set(Some(CHAT));
    assert_eq!(dictate(&dictation)["ok"], true);
    assert!(dictation.ports().has("type 8 \"Hello.\""));

    // Much later, a new sentence begins.
    dictation.ports().took();
    dictation
        .ports()
        .now
        .set(dictation.ports().now.get() + 30_001);
    assert_eq!(dictate(&dictation)["ok"], true);
    assert!(dictation.ports().has("type 8 \"Hello.\""));
}

#[test]
fn copies_what_it_may_not_type() {
    // The keyboard moved to another window while it listened.
    let dictation = app();
    dictation.toggle(Source::Hotkey);
    dictation.ports().front.set(Some(CHAT));
    let result = dictation.submit(&speech());
    assert_eq!(result["message"], messages::COPIED);
    assert!(dictation.ports().has("copy \"Hello.\""));
    assert!(!dictation.ports().has("type "));

    // An elevated window takes no input.
    let dictation = app();
    dictation.ports().elevated.set(true);
    assert_eq!(dictate(&dictation)["message"], messages::COPIED);

    // Nor does a window of another user's program on X11: nothing is typed into it.
    let dictation = app();
    *dictation.ports().program_status.borrow_mut() = Some("Uid:\t0\t0\t0\t0\n");
    assert_eq!(dictate(&dictation)["message"], messages::COPIED);
    assert!(dictation.ports().has("copy \"Hello.\""));
    assert!(!dictation.ports().has("type "));

    // Typing stopped part of the way: the rest is copied.
    let dictation = app();
    dictation.ports().typed.set(Some(Typed::Stopped(3)));
    assert_eq!(dictate(&dictation)["message"], messages::COPIED);
    assert!(dictation.ports().has("copy \"lo.\""));

    // Nor can it be copied: the pill does not claim it.
    let dictation = app();
    dictation.ports().elevated.set(true);
    dictation.ports().no_clipboard.set(true);
    assert_eq!(
        dictate(&dictation),
        json!({ "ok": false, "message": messages::LOST })
    );
    assert!(
        dictation
            .ports()
            .has(&format!("status error {}", messages::LOST))
    );
}

#[test]
fn a_microphone_switched_off_while_typing_copies_nothing() {
    let dictation = app();
    dictation.ports().mic_off_after.set(Some(3));
    assert_eq!(
        dictate(&dictation),
        json!({ "ok": false, "message": "Cancelled." })
    );
    assert!(!dictation.ports().has("copy "));
    assert!(dictation.ports().has("status cancelled"));
}

#[test]
fn never_types_into_another_program_that_got_the_windows_handle() {
    // Before the words are typed.
    let dictation = app();
    dictation.toggle(Source::Hotkey);
    dictation
        .ports()
        .front
        .set(Some(Target { pid: 71, ..EDITOR }));
    let result = dictation.submit(&speech());
    assert_eq!(result["message"], messages::COPIED);
    assert!(dictation.ports().has("copy \"Hello.\""));
    assert!(!dictation.ports().has("type "));

    // Between two batches: the rest is copied.
    let dictation = app();
    dictation.ports().recycled_after.set(Some(3));
    assert_eq!(dictate(&dictation)["message"], messages::COPIED);
    assert!(dictation.ports().has("copy \"lo.\""));
}

#[test]
fn says_why_it_does_not_listen() {
    for (path, message) in [
        ("/dictation/enabled", messages::DISABLED),
        ("/voice/microphoneAllowed", messages::MIC_OFF),
    ] {
        let dictation = app();
        *dictation
            .ports()
            .settings
            .borrow_mut()
            .pointer_mut(path)
            .expect("a setting") = json!(false);
        dictation.toggle(Source::Hotkey);
        assert!(
            dictation.ports().has(&format!("status error {message}")),
            "{path}"
        );
        assert!(!dictation.ports().has("mic true"), "{path}");
    }

    // Only Beekeeper's bar has the keyboard, and nothing else takes it.
    let dictation = app();
    dictation.ports().front.set(Some(BAR));
    dictation.toggle(Source::Hotkey);
    assert!(dictation.ports().has("release focus"));
    assert!(
        dictation
            .ports()
            .has(&format!("status error {}", messages::NO_TARGET))
    );

    let dictation = app();
    dictation.ports().no_pill.set(true);
    dictation.toggle(Source::Hotkey);
    assert!(dictation.ports().has("destroy pill"));
    assert_eq!(dictation.phase(), Phase::Idle);
}

#[test]
fn esc_also_stops_what_runs_for_the_user_and_the_pills_button_does_not() {
    let dictation = app();
    let ticket = dictation.ports().stops.confirmed();
    dictation.toggle(Source::Hotkey);
    dictation.cancel(Cancel::User);
    assert!(!ticket.ended());
    dictation.toggle(Source::Hotkey);
    dictation.cancel(Cancel::Escape);
    assert!(ticket.ended());
}

#[test]
fn esc_ends_it_before_anything_is_typed() {
    let dictation = app();
    dictation.toggle(Source::Hotkey);
    dictation.cancel(Cancel::User);
    assert!(dictation.ports().has("status cancelled"));
    assert!(dictation.ports().has("esc false"));
    assert_eq!(
        dictation.submit(&speech())["message"],
        "Dictation is not active."
    );

    // While the words are transcribed.
    let dictation = app();
    dictation.ports().esc_during_transcribe.set(true);
    assert_eq!(dictate(&dictation)["message"], "Cancelled.");
    assert!(!dictation.ports().has("type ") && !dictation.ports().has("copy "));

    // The pill's own giving up is told on it.
    let dictation = app();
    dictation.toggle(Source::Hotkey);
    dictation.abort("mic-busy");
    assert!(
        dictation
            .ports()
            .has(&format!("status error {}", messages::MIC_BUSY))
    );
}

#[test]
fn a_stuck_phase_is_reset_and_a_late_alarm_does_nothing() {
    let dictation = app();
    dictation.toggle(Source::Hotkey);
    let (ms, start) = dictation.ports().alarms.borrow()[0];
    assert_eq!(ms, 20_000);
    dictation.expired(start);
    assert_eq!(
        dictation.phase(),
        Phase::Listening,
        "the listening has its own time"
    );

    let (ms, listening) = last(&dictation, Timer::Watchdog);
    assert_eq!(ms, 75_000);
    dictation.ports().took();
    dictation.expired(listening);
    assert_eq!(dictation.phase(), Phase::Idle);
    let log = dictation.ports().took();
    assert_eq!(
        log,
        [
            "mic false",
            "wake paused false",
            "esc false",
            "destroy pill"
        ]
    );

    // A stop that the pill does not answer.
    dictation.toggle(Source::Hotkey);
    dictation.toggle(Source::Hotkey);
    let (_, stop) = last(&dictation, Timer::Stop);
    dictation.expired(stop);
    assert!(
        dictation
            .ports()
            .has(&format!("status error {}", messages::UNRESPONSIVE))
    );
}
