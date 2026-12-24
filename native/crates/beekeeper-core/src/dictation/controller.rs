//! The life of one dictation, as DictationController of the Electron app: the shortcut opens the pill and its
//! microphone, the words are typed into the app that had the keyboard. Whatever goes wrong, the pill goes, the
//! microphone is let go, the wake word goes on and Esc is given back.
//!
//! The state is never locked while something that may wait for the user interface is called, and alarms are asked of
//! the ports and handed back with `expired`.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use serde_json::{Value, json};

use super::text::post_process;
use super::{AudioFacts, abort_message, analyze_audio, messages, transcribe_error_message};
use crate::speech::WHISPER_SAMPLE_RATE;

/// Longest recording of one dictation.
const MAX_SECONDS: u32 = 60;
/// The pill must be ready within this, and each phase done within its own time.
const START_MS: u64 = 20_000;
const LISTEN_MS: u64 = 75_000;
const TRANSCRIBE_MS: u64 = 90_000;
const TYPE_MS: u64 = 30_000;
/// The pill hands its recording over within this after a stop.
const STOP_MS: u64 = 6000;
/// How long another app may take to get the focus back.
const SETTLE_MS: u64 = 1000;
const SETTLE_POLL_MS: u64 = 40;
const DONE_MS: u64 = 1200;
const MESSAGE_MS: u64 = 2600;
const CANCEL_MS: u64 = 250;
/// A dictation into the same window within this time goes on with the sentence.
const CONTINUE_MS: u64 = 30_000;

/// The window that the words go to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Target {
    pub id: u64,
    pub pid: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    Hotkey,
    Tray,
    Voice,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Cancel {
    /// The pill's button or a second press of the shortcut.
    User,
    /// Esc, the user's stop: what runs for them ends too.
    Escape,
    /// The microphone was switched off (GU-01): nothing more is heard or typed.
    MicOff,
}

/// How much of a text the typing wrote.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Typed {
    All,
    /// Stopped after this many characters.
    Stopped(usize),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Timer {
    Watchdog,
    Stop,
    Hide,
}

/// Given to `Ports::alarm`, and back to `Dictation::expired` when its time has come.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Alarm {
    pub timer: Timer,
    serial: u64,
}

/// What the controller needs of the app. `pill_*`, `pause_wake`, `mic_active` and `alarm` must not wait for the user
/// interface.
pub trait Ports {
    fn settings(&self) -> Value;
    /// The window that has the keyboard; none also where typing is not possible (`can_type`).
    fn foreground(&self) -> Option<Target>;
    fn can_type(&self) -> bool;
    /// Whether it is a window of Beekeeper (the bar, the pill): words never go there.
    fn is_own(&self, target: &Target, source: Source) -> bool;
    /// An elevated window that takes no input from here.
    fn blocks_input(&self, target: &Target) -> bool;
    /// Puts away Beekeeper's own focused window (the bar).
    fn release_own_focus(&self);
    fn sleep(&self, ms: u64);
    fn stop_assistant_listening(&self);
    fn pause_wake(&self, paused: bool);
    fn mic_active(&self, active: bool);
    /// Shows the pill near `target` without the keyboard; false when its page does not come up.
    fn show_pill(&self, target: Option<&Target>) -> bool;
    /// The `theme`, `accent`, `appearanceSeq` and `hotkey` that the pill is started with.
    fn look(&self) -> Value;
    fn pill_start(&self, payload: Value);
    fn pill_stop(&self, submit: bool);
    fn pill_status(&self, status: Value);
    fn hide_pill(&self);
    /// Closes the pill's window, and with it the microphone.
    fn destroy_pill(&self);
    /// Takes Esc for the dictation (or gives it back).
    fn escape(&self, armed: bool);
    /// Stops what runs for the user and drops what waits for a yes.
    fn stop_running(&self);
    fn transcribe(&self, samples: &[f32], language: &str) -> Result<String, String>;
    /// Types (or pastes) `text` into `target`, going on only while `go_on` says so.
    fn type_text(
        &self,
        target: &Target,
        text: &str,
        paste: bool,
        go_on: &dyn Fn() -> bool,
    ) -> Typed;
    /// Puts `text` on the clipboard; false when that fails.
    fn copy(&self, text: &str) -> bool;
    fn alarm(&self, ms: u64, alarm: Alarm);
    /// Milliseconds that only go forward.
    fn now(&self) -> u64;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Phase {
    Idle,
    Starting,
    Listening,
    Transcribing,
    Typing,
    /// The result is on the pill, which is about to hide.
    Finishing,
}

struct Session {
    id: u64,
    source: Source,
    target: Option<Target>,
    ended: bool,
    stop_requested: bool,
    pill_shown: bool,
    mic_on: bool,
    wake_paused: bool,
    /// Given up on: nothing more of it is typed or pasted, however late the typing comes back.
    abandoned: Arc<AtomicBool>,
    watchdog: Option<u64>,
    stop_timer: Option<u64>,
    hide_timer: Option<u64>,
}

/// The last text typed, which the next may go on.
struct Last {
    window: Target,
    at: u64,
    ends_with_break: bool,
}

struct State {
    phase: Phase,
    session: Option<Session>,
    last: Option<Last>,
    /// Numbers the sessions and the alarms.
    serial: u64,
}

impl State {
    fn next(&mut self) -> u64 {
        self.serial += 1;
        self.serial
    }

    /// The session `id` while it is not over.
    fn live(&mut self, id: u64) -> Option<&mut Session> {
        self.session.as_mut().filter(|s| s.id == id && !s.ended)
    }
}

pub struct Dictation<P: Ports> {
    ports: P,
    state: Mutex<State>,
}

/// The `DictationSubmitResult` of the pill's page.
fn answer(ok: bool, text: Option<&str>, message: Option<&str>) -> Value {
    let mut answer = json!({ "ok": ok });
    if let Some(text) = text {
        answer["text"] = text.into();
    }
    if let Some(message) = message {
        answer["message"] = message.into();
    }
    answer
}

fn cancelled() -> Value {
    answer(false, None, Some("Cancelled."))
}

impl<P: Ports> Dictation<P> {
    pub fn new(ports: P) -> Self {
        Self {
            ports,
            state: Mutex::new(State {
                phase: Phase::Idle,
                session: None,
                last: None,
                serial: 0,
            }),
        }
    }

    pub fn ports(&self) -> &P {
        &self.ports
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn phase(&self) -> Phase {
        self.lock().phase
    }

    /// The shortcut, the tray item or "start dictation": starts, or finishes what is being listened to.
    pub fn toggle(&self, source: Source) {
        let phase = self.phase();
        match phase {
            Phase::Idle | Phase::Finishing => self.begin(source),
            Phase::Listening => self.request_stop(),
            Phase::Starting | Phase::Transcribing => self.cancel(Cancel::User),
            Phase::Typing => {}
        }
    }

    fn arm(&self, state: &mut State, id: u64, timer: Timer, ms: u64) {
        let serial = state.next();
        let Some(session) = state.session.as_mut().filter(|s| s.id == id) else {
            return;
        };
        let slot = match timer {
            Timer::Watchdog => &mut session.watchdog,
            Timer::Stop => &mut session.stop_timer,
            Timer::Hide => &mut session.hide_timer,
        };
        *slot = Some(serial);
        self.ports.alarm(ms, Alarm { timer, serial });
    }

    /// Marks the session over and gives back what it held, but not Esc, which `give_back_escape` does once unlocked.
    fn end(&self, state: &mut State, id: u64) {
        let Some(session) = state.session.as_mut().filter(|s| s.id == id) else {
            return;
        };
        session.ended = true;
        session.watchdog = None;
        session.stop_timer = None;
        if std::mem::take(&mut session.mic_on) {
            self.ports.mic_active(false);
        }
        if std::mem::take(&mut session.wake_paused) {
            self.ports.pause_wake(false);
        }
        state.phase = Phase::Finishing;
    }

    fn give_back_escape(&self) {
        self.ports.escape(false);
    }

    /// Whether the session still goes on.
    fn goes_on(&self, id: u64) -> bool {
        self.lock().live(id).is_some()
    }

    fn begin(&self, source: Source) {
        let id = {
            let mut state = self.lock();
            if !matches!(state.phase, Phase::Idle | Phase::Finishing) {
                return;
            }
            if let Some(previous) = state.session.as_ref().map(|s| s.id) {
                self.end(&mut state, previous);
            }
            let id = state.next();
            state.session = Some(Session {
                id,
                source,
                target: None,
                ended: false,
                stop_requested: false,
                pill_shown: false,
                mic_on: false,
                wake_paused: false,
                abandoned: Arc::new(AtomicBool::new(false)),
                watchdog: None,
                stop_timer: None,
                hide_timer: None,
            });
            state.phase = Phase::Starting;
            self.arm(&mut state, id, Timer::Watchdog, START_MS);
            id
        };
        self.give_back_escape();

        let settings = self.ports.settings();
        if settings["dictation"]["enabled"] == false {
            return self.fail(id, messages::DISABLED);
        }
        if settings["voice"]["microphoneAllowed"] == false {
            return self.fail(id, messages::MIC_OFF);
        }
        let target = if self.ports.can_type() {
            let Some(target) = self.find_target(id, source) else {
                return self.fail(id, messages::NO_TARGET);
            };
            Some(target)
        } else {
            None
        };
        {
            let mut state = self.lock();
            let Some(session) = state.live(id) else {
                return;
            };
            session.target = target;
            session.wake_paused = true;
            self.ports.pause_wake(true);
        }
        self.ports.stop_assistant_listening();
        let shown = self.ports.show_pill(target.as_ref());
        {
            let mut state = self.lock();
            let Some(session) = state.live(id) else {
                return;
            };
            session.pill_shown = shown;
        }
        if !shown {
            return self.fail(id, messages::UNRESPONSIVE);
        }
        let look = self.ports.look();
        self.ports.escape(true);
        {
            let mut state = self.lock();
            let Some(session) = state.live(id) else {
                drop(state);
                return self.give_back_escape();
            };
            session.mic_on = true;
            self.ports.mic_active(true);
            state.phase = Phase::Listening;
            self.arm(&mut state, id, Timer::Watchdog, LISTEN_MS);
            self.ports.pill_start(json!({
                "language": language(&settings),
                "micDeviceId": settings["voice"]["micDeviceId"],
                "silenceMs": (settings["dictation"]["silenceSeconds"].as_f64().unwrap_or(2.0) * 1000.0).round() as u64,
                "maxSeconds": MAX_SECONDS,
                "earcons": settings["voice"]["earcons"],
                "theme": look["theme"],
                "accent": look["accent"],
                "appearanceSeq": look["appearanceSeq"],
                "hotkey": look["hotkey"],
            }));
        }
    }

    /// The window with the keyboard, once Beekeeper's own have stepped aside.
    fn find_target(&self, id: u64, source: Source) -> Option<Target> {
        let usable = |target: Option<Target>| target.filter(|t| !self.ports.is_own(t, source));
        if let Some(target) = usable(self.ports.foreground()) {
            return Some(target);
        }
        self.ports.release_own_focus();
        for _ in 0..SETTLE_MS / SETTLE_POLL_MS {
            self.ports.sleep(SETTLE_POLL_MS);
            if !self.goes_on(id) {
                return None;
            }
            if let Some(target) = usable(self.ports.foreground()) {
                return Some(target);
            }
        }
        None
    }

    fn request_stop(&self) {
        let mut state = self.lock();
        if state.phase != Phase::Listening {
            return;
        }
        let Some(session) = state
            .session
            .as_mut()
            .filter(|s| !s.ended && !s.stop_requested)
        else {
            return;
        };
        session.stop_requested = true;
        let id = session.id;
        self.ports.pill_stop(true);
        // The pill normally answers within a few hundred milliseconds.
        self.arm(&mut state, id, Timer::Stop, STOP_MS);
    }

    /// What the pill recorded (`dictation:submit`): heard, cleaned up and typed.
    pub fn submit(&self, samples: &[f32]) -> Value {
        let inactive = answer(false, None, Some("Dictation is not active."));
        let id = {
            let mut state = self.lock();
            if state.phase != Phase::Listening {
                return inactive;
            }
            let Some(session) = state.session.as_mut().filter(|s| !s.ended) else {
                return inactive;
            };
            session.stop_timer = None;
            let id = session.id;
            if std::mem::take(&mut session.mic_on) {
                self.ports.mic_active(false);
            }
            state.phase = Phase::Transcribing;
            self.arm(&mut state, id, Timer::Watchdog, TRANSCRIBE_MS);
            self.ports.pill_status(json!({ "phase": "transcribing" }));
            id
        };
        let settings = self.ports.settings();
        let facts: AudioFacts = analyze_audio(samples, WHISPER_SAMPLE_RATE);
        let heard = self.ports.transcribe(samples, language(&settings));
        if !self.goes_on(id) {
            return cancelled();
        }
        let heard = match heard {
            Ok(heard) => heard,
            Err(error) => {
                let message = transcribe_error_message(&error);
                self.fail(id, message);
                return answer(false, None, Some(message));
            }
        };
        // Switched off while it was transcribed: nothing of it is written (GU-01).
        if self.ports.settings()["voice"]["microphoneAllowed"] == false {
            self.cancel(Cancel::MicOff);
            return cancelled();
        }
        let punctuation = settings["dictation"]["spokenPunctuation"] != false;
        let text = post_process(&heard, punctuation, Some(facts));
        if text.is_empty() {
            self.fail(id, messages::NOTHING_HEARD);
            return answer(false, None, Some(messages::NOTHING_HEARD));
        }
        self.deliver(id, &text, &settings)
    }

    fn deliver(&self, id: u64, text: &str, settings: &Value) -> Value {
        {
            let mut state = self.lock();
            if state.live(id).is_none() {
                return cancelled();
            }
            state.phase = Phase::Typing;
            self.arm(&mut state, id, Timer::Watchdog, TYPE_MS);
            self.ports
                .pill_status(json!({ "phase": "typing", "text": text }));
        }
        let rest = self.inject(id, text, settings);
        if !self.goes_on(id) {
            return cancelled();
        }
        let Some(rest) = rest else {
            self.finish_with(id, json!({ "phase": "done", "text": text }), DONE_MS);
            return answer(true, Some(text), None);
        };
        // Switched off while it was typed: what was not typed goes to no clipboard either (GU-01).
        if self.ports.settings()["voice"]["microphoneAllowed"] == false {
            self.cancel(Cancel::MicOff);
            return cancelled();
        }
        let copied = self.ports.copy(&rest);
        if !copied {
            // Neither typed nor copied: the text is lost, and the pill must not claim otherwise.
            self.finish_with(
                id,
                json!({ "phase": "error", "message": messages::LOST }),
                MESSAGE_MS,
            );
            return answer(false, None, Some(messages::LOST));
        }
        self.finish_with(
            id,
            json!({ "phase": "done", "text": text, "message": messages::COPIED }),
            MESSAGE_MS,
        );
        answer(true, Some(text), Some(messages::COPIED))
    }

    /// Types into the window that had the keyboard, never anywhere else; what did not get there.
    fn inject(&self, id: u64, text: &str, settings: &Value) -> Option<String> {
        let (target, abandoned, payload, source) = {
            let mut state = self.lock();
            let last = state
                .last
                .as_ref()
                .map(|l| (l.window, l.at, l.ends_with_break));
            let session = state.live(id)?;
            let Some(target) = session.target else {
                return Some(text.to_string());
            };
            let goes_on = last.is_some_and(|(window, at, ends_with_break)| {
                window == target
                    && !ends_with_break
                    && self.ports.now().saturating_sub(at) <= CONTINUE_MS
            }) && text
                .chars()
                .next()
                .is_some_and(|c| c.is_alphanumeric() || "\"'([".contains(c));
            let payload = if goes_on {
                format!(" {text}")
            } else {
                text.to_string()
            };
            (
                target,
                Arc::clone(&session.abandoned),
                payload,
                session.source,
            )
        };
        // A window's handle can be given to another program's window: the program must be the same too.
        let front = || self.ports.foreground() == Some(target);
        if !front() || self.ports.is_own(&target, source) || self.ports.blocks_input(&target) {
            return Some(text.to_string());
        }
        // Not into another window, nothing once the microphone is off, nothing of one that was given up on.
        let go_on = || {
            !abandoned.load(Ordering::SeqCst)
                && self.ports.settings()["voice"]["microphoneAllowed"] != false
                && front()
        };
        let paste = settings["dictation"]["method"] == "paste";
        match self.ports.type_text(&target, &payload, paste, &go_on) {
            Typed::All => {
                self.lock().last = Some(Last {
                    window: target,
                    at: self.ports.now(),
                    ends_with_break: payload.ends_with(char::is_whitespace),
                });
                None
            }
            Typed::Stopped(0) => Some(text.to_string()),
            Typed::Stopped(typed) => Some(payload.chars().skip(typed).collect()),
        }
    }

    /// Ends the session with `status` on the pill for `ms`.
    fn finish_with(&self, id: u64, status: Value, ms: u64) {
        {
            let mut state = self.lock();
            if state.live(id).is_none() {
                return;
            }
            self.end(&mut state, id);
            self.ports.pill_status(status);
            self.arm(&mut state, id, Timer::Hide, ms);
        }
        self.give_back_escape();
    }

    /// Shows `message` on the pill and ends the session.
    fn fail(&self, id: u64, message: &str) {
        let (shown, target) = {
            let mut state = self.lock();
            let Some(session) = state.live(id) else {
                return;
            };
            let shown = (session.pill_shown, session.target);
            self.end(&mut state, id);
            shown
        };
        self.give_back_escape();
        if !shown && !self.ports.show_pill(target.as_ref()) {
            self.ports.destroy_pill();
            let mut state = self.lock();
            if state.session.as_ref().is_some_and(|s| s.id == id) {
                state.session = None;
                state.phase = Phase::Idle;
            }
            return;
        }
        let mut state = self.lock();
        let Some(session) = state.session.as_mut().filter(|s| s.id == id) else {
            return;
        };
        session.pill_shown = true;
        self.ports.pill_stop(false);
        self.ports
            .pill_status(json!({ "phase": "error", "message": message }));
        self.arm(&mut state, id, Timer::Hide, MESSAGE_MS);
    }

    /// The pill gave up before it had audio (`dictation:abort`).
    pub fn abort(&self, reason: &str) {
        let Some(message) = abort_message(reason) else {
            return;
        };
        let id = {
            let state = self.lock();
            if !matches!(state.phase, Phase::Starting | Phase::Listening) {
                return;
            }
            state.session.as_ref().map(|s| s.id)
        };
        if let Some(id) = id {
            self.fail(id, message);
        }
    }

    pub fn cancel(&self, why: Cancel) {
        if why == Cancel::Escape {
            self.ports.stop_running();
        }
        {
            let mut state = self.lock();
            if matches!(state.phase, Phase::Idle | Phase::Finishing)
                // What is being typed is not taken back by Esc; the microphone switched off stops it where it is.
                || (state.phase == Phase::Typing && why != Cancel::MicOff)
            {
                return;
            }
            let Some(session) = state.session.as_mut().filter(|s| !s.ended) else {
                return;
            };
            session.abandoned.store(true, Ordering::SeqCst);
            let id = session.id;
            self.end(&mut state, id);
            self.ports.pill_stop(false);
            self.ports.pill_status(json!({ "phase": "cancelled" }));
            self.arm(&mut state, id, Timer::Hide, CANCEL_MS);
        }
        self.give_back_escape();
    }

    /// An alarm that was asked for has come; one that was replaced or cancelled since does nothing.
    pub fn expired(&self, alarm: Alarm) {
        let mut state = self.lock();
        let Some(session) = state.session.as_mut() else {
            return;
        };
        let slot = match alarm.timer {
            Timer::Watchdog => &mut session.watchdog,
            Timer::Stop => &mut session.stop_timer,
            Timer::Hide => &mut session.hide_timer,
        };
        if *slot != Some(alarm.serial) {
            return;
        }
        *slot = None;
        let id = session.id;
        match alarm.timer {
            Timer::Hide => {
                self.ports.hide_pill();
                state.session = None;
                state.phase = Phase::Idle;
            }
            Timer::Stop => {
                if state.phase == Phase::Listening {
                    drop(state);
                    self.fail(id, messages::UNRESPONSIVE);
                }
            }
            Timer::Watchdog => {
                // Stuck: nothing more of it is typed, and closing the window is the sure way to release the microphone.
                session.abandoned.store(true, Ordering::SeqCst);
                self.end(&mut state, id);
                state.session = None;
                state.phase = Phase::Idle;
                drop(state);
                self.give_back_escape();
                self.ports.destroy_pill();
            }
        }
    }
}

/// The language that Whisper is asked for: "inherit" follows the voice's.
fn language(settings: &Value) -> &str {
    match settings["dictation"]["language"].as_str() {
        Some("inherit") | None => settings["voice"]["language"].as_str().unwrap_or("auto"),
        Some(language) => language,
    }
}
