//! What a request comes to: the cards the bar shows and the words it says, as the app's commands answer
//! (`src/main/commands`, `assistantService.submit`). The operating system is behind `Platform`.

mod answers;
mod calc;
mod close;
mod confirm;
mod control;
mod define;
mod info;
mod notes;
mod open;
mod platform;
mod scheduled;
mod screenshot;
mod steps;
mod stops;
mod store;
mod system;
mod timers;
mod weather;
mod web;

use confirm::Done;
pub use confirm::{Confirmations, Pending, confirm, counted_down};
pub use notes::{Note, NoteBook};
pub use platform::{
    Battery, ErrorKind, FetchError, MediaAction, MediaOutcome, Picture, Platform, PowerAction,
    SettingsPage, SystemError, SystemInfo, Volume,
};
pub use stops::{Stops, Ticket};
pub use timers::{Fired, TimerBook, TimerKind, TimerRecord};
pub use weather::WeatherCache;

use std::sync::{Mutex, MutexGuard, PoisonError};

use serde_json::{Map, Value, json};

use crate::commands::{self, Context, Intent, Turn, Zone};
use crate::text::js_trim;

/// The app's `CommandResult`, as far as the bar reads it.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Outcome {
    pub cards: Vec<Value>,
    pub speech: Option<String>,
    pub auto_close_ms: Option<u32>,
    pub pin: bool,
    pub close_now: bool,
    /// Remembered with the turn for a follow-up ("what about tomorrow?").
    pub context: Option<Value>,
}

impl Outcome {
    /// `SubmitResult`, for `assistant:submit`.
    pub fn into_submit_result(self, turn_id: &str) -> Value {
        let mut result = Map::new();
        result.insert("turnId".into(), json!(turn_id));
        result.insert("cards".into(), Value::Array(self.cards));
        if let Some(speech) = self.speech {
            result.insert("speech".into(), json!(speech));
        }
        result.insert("locale".into(), json!("en"));
        if let Some(ms) = self.auto_close_ms {
            result.insert("autoCloseMs".into(), json!(ms));
        }
        if self.pin {
            result.insert("pin".into(), json!(true));
        }
        if self.close_now {
            result.insert("closeNow".into(), json!(true));
        }
        Value::Object(result)
    }
}

/// What answering needs besides the request.
pub struct Run<'a> {
    pub context: &'a Context<'a>,
    /// The PC's time zone, e.g. "Asia/Kolkata".
    pub zone_name: &'a str,
    /// Whether Guardian's read-only mode is on: asked again right before a change, since it may be switched on while the
    /// request waits.
    pub read_only: &'a dyn Fn() -> bool,
    /// "Keep questions on this PC": no words go to a search engine unless a search is asked for.
    pub local_only: bool,
    /// Guardian's "Black out sensitive programs": pictures of the screen would have to be covered.
    pub cover_captures: bool,
    pub platform: &'a dyn Platform,
    /// Ids of cards, timers and notes. Timers and notes are saved, so theirs must not repeat after a restart.
    pub new_id: &'a dyn Fn() -> String,
    /// The general settings: units and the place of the weather.
    pub general: &'a Value,
    pub weather: &'a Mutex<WeatherCache>,
    pub timers: &'a Mutex<TimerBook>,
    pub notes: &'a Mutex<NoteBook>,
    /// Questions that wait for a yes.
    pub confirms: &'a Mutex<Confirmations>,
    /// Ended by Esc, "stop" or a newer request.
    pub ticket: &'a Ticket,
    /// The text of the last answer that had one, which "repeat that" and "copy that" mean.
    pub last_answer: Option<String>,
}

impl Run<'_> {
    /// A card of `kind` with its id and time, plus the given fields (a null field is left out).
    fn card(&self, kind: &str, fields: Value) -> Value {
        let mut card = Map::new();
        card.insert("kind".into(), json!(kind));
        card.insert("id".into(), json!((self.new_id)()));
        card.insert("createdAt".into(), json!(self.context.now));
        if let Value::Object(fields) = fields {
            card.extend(fields.into_iter().filter(|(_, value)| !value.is_null()));
        }
        Value::Object(card)
    }

    fn status(&self, tone: &str, icon: &str, title: &str, detail: Option<&str>) -> Value {
        self.card(
            "status",
            json!({ "tone": tone, "icon": icon, "title": title, "detail": detail }),
        )
    }

    /// A card and its words, which go after `auto_close_ms`.
    fn reply(&self, card: Value, speech: impl Into<String>, auto_close_ms: u32) -> Outcome {
        Outcome {
            cards: vec![card],
            speech: Some(speech.into()),
            auto_close_ms: Some(auto_close_ms),
            ..Outcome::default()
        }
    }

    /// A question that the next request may answer (`context` says which).
    fn question(&self, icon: &str, title: &str, detail: &str, context: Value) -> Outcome {
        Outcome {
            cards: vec![self.status("neutral", icon, title, Some(detail))],
            speech: Some(title.into()),
            pin: true,
            context: Some(context),
            ..Outcome::default()
        }
    }

    /// What a command that failed unexpectedly comes to (`runner.ts`).
    fn crashed(&self) -> Outcome {
        Outcome {
            cards: vec![self.status(
                "error",
                "error",
                "Something went wrong",
                Some("I ran into a problem while handling that. Please try again."),
            )],
            speech: Some("Sorry, something went wrong. Please try again.".into()),
            ..Outcome::default()
        }
    }

    /// `failureResult`: a friendly card for an action that did not work; `action` completes "I couldn't ...".
    fn failure(&self, action: &str, error: &SystemError) -> Outcome {
        let expected = matches!(
            error.kind,
            ErrorKind::Unsupported | ErrorKind::NotFound | ErrorKind::InvalidArgument
        );
        let tone = if expected { "warning" } else { "error" };
        Outcome {
            cards: vec![self.status(
                tone,
                tone,
                &format!("I couldn't {action}"),
                Some(&error.message),
            )],
            speech: Some(format!("Sorry, I couldn't {action}.")),
            ..Outcome::default()
        }
    }

    fn browser_failure(&self) -> Outcome {
        Outcome {
            cards: vec![self.status(
                "error",
                "web",
                "I couldn't open your browser",
                Some("Check your default browser and try again."),
            )],
            speech: Some("Sorry, I couldn't open your browser.".into()),
            ..Outcome::default()
        }
    }

    /// A change that could not be written is kept and written again, but not called done.
    fn not_saved(&self, outcome: Outcome) -> Outcome {
        let mut cards: Vec<Value> = outcome
            .cards
            .into_iter()
            .filter(|card| card["tone"] != "success")
            .collect();
        cards.push(self.not_saved_card());
        Outcome {
            cards,
            speech: Some("I couldn't save that yet.".into()),
            pin: true,
            context: outcome.context,
            ..Outcome::default()
        }
    }

    fn not_saved_card(&self) -> Value {
        self.status("error", "error", "Not saved yet", Some("I'll keep trying."))
    }

    /// A question with a button that does it once (`Confirmations`).
    fn ask_first(
        &self,
        pending: Pending,
        action: &str,
        title: &str,
        detail: Option<&str>,
        confirm_label: &str,
        speech: String,
    ) -> Outcome {
        let confirm_id = (self.new_id)();
        let mut card = json!({
            "confirmId": confirm_id,
            "action": action,
            "title": title,
            "detail": detail,
            "confirmLabel": confirm_label,
            "danger": true,
        });
        if let Some(seconds) = pending.countdown_seconds() {
            card["countdownSeconds"] = json!(seconds);
        }
        let card = self.card("confirm", card);
        {
            let mut confirms = lock(self.confirms);
            // Esc, "stop" or a newer request may have ended this one while it ran: no question is left waiting then.
            // Asked under the lock, so that a stop after it finds the question and drops it.
            if self.ticket.ended() {
                return Outcome::default();
            }
            confirms.ask(confirm_id, self.context.now, pending);
        }
        Outcome {
            cards: vec![card],
            speech: Some(speech),
            pin: true,
            ..Outcome::default()
        }
    }

    /// Read-only mode may be switched on while a request waits: asked again right before a change.
    fn refused_now(&self) -> Option<Outcome> {
        // Esc, "stop" or a newer request ended this one: nothing more is done for it.
        if self.ticket.ended() {
            return Some(Outcome::default());
        }
        (self.read_only)().then(|| self.read_only_answer())
    }

    fn read_only_answer(&self) -> Outcome {
        Outcome {
            cards: vec![self.status(
                "warning",
                "lock",
                "Read-only mode is on",
                Some(
                    "I can look things up, but I won't change anything on this PC. You can turn read-only mode off in Settings > Guardian.",
                ),
            )],
            speech: Some("Read-only mode is on, so I can't do that.".into()),
            ..Outcome::default()
        }
    }
}

/// The machine that answers: the clock, the PC's zone, the platform and what is kept between requests.
pub struct Machine<'a> {
    pub now: i64,
    pub zone: &'a dyn Zone,
    /// e.g. "Asia/Kolkata".
    pub zone_name: &'a str,
    pub platform: &'a dyn Platform,
    pub new_id: &'a dyn Fn() -> String,
    pub weather: &'a Mutex<WeatherCache>,
    pub timers: &'a Mutex<TimerBook>,
    pub notes: &'a Mutex<NoteBook>,
    /// The latest requests, the newest last, which a follow-up answers.
    pub turns: &'a Mutex<Vec<Turn>>,
    /// The text of the last answer that had one, with the number of its request.
    pub last_answer: &'a Mutex<Option<(u64, String)>>,
    /// Writes what changed of the timers and notes; false when some of it is not on the disk.
    pub save: &'a dyn Fn() -> bool,
    /// Read-only mode as the settings are now: it may be switched on while a request waits.
    pub read_only_now: &'a dyn Fn() -> bool,
    pub confirms: &'a Mutex<Confirmations>,
    /// The request's ticket (`Stops::request`).
    pub ticket: &'a Ticket,
}

/// As many requests as the app keeps for follow-ups.
const MAX_TURNS: usize = 5;

impl Machine<'_> {
    /// What answers with, for this request or button.
    fn run<'r>(
        &'r self,
        context: &'r Context<'r>,
        read_only: &'r dyn Fn() -> bool,
        settings: &'r Value,
    ) -> Run<'r> {
        Run {
            context,
            zone_name: self.zone_name,
            read_only,
            local_only: settings["ai"]["localOnly"] == true,
            cover_captures: settings["guardian"]["coverInCaptures"] == true,
            platform: self.platform,
            new_id: self.new_id,
            general: &settings["general"],
            weather: self.weather,
            timers: self.timers,
            notes: self.notes,
            confirms: self.confirms,
            ticket: self.ticket,
            last_answer: lock(self.last_answer)
                .as_ref()
                .map(|(_, text)| text.clone()),
        }
    }

    fn revisions(&self) -> (u64, u64) {
        (lock(self.timers).revision(), lock(self.notes).revision())
    }

    /// A change made since `before` is on the disk before it is said to be done; a lock that just cleared is tried once
    /// more. False when it is not there.
    fn keep(&self, before: (u64, u64)) -> bool {
        self.revisions() == before || (self.save)() || (self.save)()
    }
}

/// `assistant:submit`: the bar's request, answered as the settings of the moment say.
pub fn submit(input: &Value, settings: &Value, machine: &Machine) -> Result<Value, String> {
    let text = input["text"].as_str().map(js_trim).unwrap_or_default();
    let source = input["source"].as_str().unwrap_or_default();
    if text.is_empty()
        || text.encode_utf16().count() > 2000
        || !["text", "voice", "chip", "circle"].contains(&source)
    {
        return Err("Invalid input for assistant:submit".to_string());
    }
    let turns = lock(machine.turns).clone();
    let context = Context {
        now: machine.now,
        zone: machine.zone,
        heard: source == "voice",
        turns: &turns,
    };
    let mut intent = commands::parse(text, &context);
    let read_only_at_start = settings["guardian"]["readOnly"] == true;
    let read_only = || read_only_at_start || (machine.read_only_now)();
    let run = machine.run(&context, &read_only, settings);
    // "search for cats and close Discord" does both.
    let two = steps::search_and_step(text, intent.as_ref(), &context)
        .filter(|compound| compound.is_meant(&run));
    let before = machine.revisions();
    // A button of a question that is gone ("open" and an app's key) is never searched for.
    let expired = source == "chip" && intent.is_none() && text.starts_with("open ");
    let mut outcome = match &two {
        Some(compound) => steps::search_then_step(text, compound, &run),
        None if expired => open::expired_choice(&run),
        None => answer(text, intent.as_ref(), &run),
    };
    // The turn is the step's: it may have asked a question, and what it did (a note) may be for this PC alone.
    if let Some(compound) = two {
        intent = Some(compound.step);
    }
    if !machine.keep(before) {
        outcome = run.not_saved(outcome);
    }
    // What "repeat that" and "copy that" mean from now on: an answer that holds something private leaves nothing.
    let private = outcome.cards.iter().any(|card| card["sensitive"] == true);
    let said = answer_text(&outcome.cards);
    if private || said.is_some() {
        let request = machine.ticket.number();
        let mut last = lock(machine.last_answer);
        // A slow answer that ends after a later request's does not become the last.
        if last.as_ref().is_none_or(|(earlier, _)| *earlier <= request) {
            *last = Some((request, said.filter(|_| !private).unwrap_or_default()));
        }
    }
    let turn = Turn {
        command_id: intent.as_ref().map(|intent| intent.id.to_string()),
        slots: intent.map_or(Value::Null, |intent| intent.slots),
        context: outcome.context.clone().unwrap_or_default(),
        at: machine.now,
        request: machine.ticket.number(),
    };
    let mut kept = lock(machine.turns);
    // In the order they were asked: a slow answer that ends after a later one does not become the latest.
    let place = kept.partition_point(|earlier| earlier.request <= turn.request);
    kept.insert(place, turn);
    let extra = kept.len().saturating_sub(MAX_TURNS);
    kept.drain(..extra);
    drop(kept);
    Ok(outcome.into_submit_result(&(machine.new_id)()))
}

/// A lock that a panic elsewhere cannot make unusable.
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// What "copy that" means after these cards (`answerTextOf`): a card's text to copy, or an answer's words.
fn answer_text(cards: &[Value]) -> Option<String> {
    cards.iter().find_map(|card| {
        let text = |name: &str| card[name].as_str().filter(|text| !text.is_empty());
        text("copyText")
            .or_else(|| {
                text("markdown").filter(|markdown| {
                    !js_trim(markdown).is_empty()
                        && matches!(card["kind"].as_str(), Some("text" | "answer"))
                })
            })
            .map(str::to_string)
    })
}

/// "1 note", "2 notes".
fn count(value: u64, noun: &str) -> String {
    format!("{value} {noun}{}", if value == 1 { "" } else { "s" })
}

/// Whether read-only mode refuses a command (`readOnlyRefusal` with the app's `kindOfCommand` table and the risks of the
/// action catalog): everything but looking something up, stopping and the ways out of a mode.
pub fn changes(id: &str, slots: &Value) -> bool {
    let action = slots.get("action").and_then(Value::as_str);
    match id {
        "weather"
        | "define"
        | "calculate"
        | "convert"
        | "datetime"
        | "briefing"
        | "battery"
        | "system-info"
        | "search-files"
        | "suggest-organization"
        | "find-duplicates"
        | "summarize-document"
        | "clipboard-writing"
        | "search-everything"
        | "circle-to-search"
        | "stop"
        | "settings-and-help"
        | "repeat"
        | "task-status" => false,
        "timer" | "alarm" | "reminder" | "notes" => action != Some("list"),
        "volume" | "brightness" => action != Some("get"),
        "workspace" => !matches!(action, Some("list" | "show" | "delete")),
        "focus" => match action {
            Some("start") => slots["doNotDisturb"] != true,
            other => !matches!(other, Some("end" | "status")),
        },
        "clipboard-history" => !matches!(action, Some("list" | "delete" | "clear")),
        "routines" => match action {
            Some("start") => slots["durationMs"].is_number(),
            other => !matches!(other, Some("show" | "wrap" | "end")),
        },
        _ => true,
    }
}

/// Answers a request: the command it names, or what becomes of a request that no command read.
pub fn answer(text: &str, intent: Option<&Intent>, run: &Run) -> Outcome {
    let Some(intent) = intent else {
        return web::fallback(text, run);
    };
    let slots = &intent.slots;
    if (run.read_only)() && changes(intent.id, slots) {
        return run.read_only_answer();
    }
    match intent.id {
        "datetime" => info::datetime(slots, run),
        "battery" => info::battery(slots, run),
        "system-info" => info::system_info(slots, run),
        "define" => define::define(slots, run),
        "calculate" => calc::calculate(slots, run),
        "convert" => calc::convert(slots, run),
        "weather" => weather::weather(slots, run),
        "volume" => system::volume(slots, run),
        "brightness" => system::brightness(slots, run),
        "lock" => system::lock(run),
        "dark-mode" => system::dark_mode(slots, run),
        "power" => system::power(slots, run),
        "recycle-bin" => system::recycle_bin(run),
        "settings-pages" => system::settings_page(slots, run),
        "dictate" => system::dictate(run),
        "repeat" => answers::repeat(run),
        "copy-that" => answers::copy_that(run),
        "stop" => {
            run.ticket.stop_all();
            lock(run.confirms).cancel(None);
            system::stop()
        }
        "web-search" => web::search(slots, run),
        "open-app" => open::open_app(slots, run),
        "close-app" => close::close_app(slots, run),
        "media" => control::media(slots, run),
        "screenshot" => screenshot::screenshot(slots, run),
        "window-control" => control::window_control(slots, run),
        "youtube" => web::youtube(slots, run),
        "open-website" => web::open_website(slots, run),
        "timer" => scheduled::timer(slots, run),
        "alarm" => scheduled::alarm(slots, run),
        "reminder" => scheduled::reminder(slots, run),
        "notes" => notes::notes(slots, run),
        // Read by the engine but not run here yet: never taken for something else.
        _ => Outcome {
            cards: vec![run.status("neutral", "info", "Not in this version yet", None)],
            ..Outcome::default()
        },
    }
}
