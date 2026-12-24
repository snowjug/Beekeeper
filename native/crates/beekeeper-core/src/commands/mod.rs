//! The command engine: the port of `src/main/commands`. Every ported matcher reads the normalised request; the best
//! score wins, then the higher priority, then the lower command number, as in the app (numbers and priorities are
//! generated from the TypeScript). Slots are the app's JSON.
//!
//! The parity test (tests/commands.rs) holds the matchers to the TypeScript engine on thousands of sentences: a matcher
//! gives the app's slots for the sentences that the app reads as its command, and nothing for any other.

pub mod assistant;
pub mod datetime;
pub mod info;
pub mod normalize;
pub mod productivity;
pub mod system;
pub mod this_pc;
pub mod time;
pub mod tools;
pub mod web;
pub mod words;

use std::sync::LazyLock;

use chrono::{DateTime, NaiveDateTime, Offset, TimeDelta, TimeZone, Utc};
use serde::Deserialize;
use serde_json::Value;

pub use normalize::Input;
use web::js::{self, patterns};

/// The user's time zone: instants are read as its local time and back, as JavaScript's `Date` does.
pub trait Zone {
    fn local(&self, epoch_ms: i64) -> NaiveDateTime;
    fn epoch_ms(&self, local: NaiveDateTime) -> i64;
}

/// Any zone of chrono (`Utc` in the tests, `Local` in the app).
impl<Tz: TimeZone> Zone for Tz {
    fn local(&self, epoch_ms: i64) -> NaiveDateTime {
        DateTime::from_timestamp_millis(epoch_ms)
            .unwrap_or_default()
            .with_timezone(self)
            .naive_local()
    }

    fn epoch_ms(&self, local: NaiveDateTime) -> i64 {
        // As JavaScript: a time that happens twice is the first one, one that is skipped is after the gap. Worked out
        // from the offsets a day either side, as chrono's `Local` misreads the ends of a change.
        let offset = |utc: NaiveDateTime| self.offset_from_utc_datetime(&utc).fix();
        let before = offset(local - TimeDelta::days(1));
        let after = offset(local + TimeDelta::days(1));
        let utc = [before, after]
            .into_iter()
            .map(|by| local - by)
            .find(|&utc| utc + offset(utc) == local)
            .unwrap_or(local - before);
        utc.and_utc().timestamp_millis()
    }
}

/// An earlier request, which a follow-up may refer to.
#[derive(Debug, Clone, Default)]
pub struct Turn {
    pub command_id: Option<String>,
    pub slots: Value,
    pub context: Value,
    /// When it was made, in milliseconds since the epoch.
    pub at: i64,
    /// The number of the request among the requests: the turns are in that order.
    pub request: u64,
}

pub struct Context<'a> {
    /// Now, in milliseconds since the epoch.
    pub now: i64,
    pub zone: &'a dyn Zone,
    /// The words were heard: a near miss of a command never runs it (no typo tolerance).
    pub heard: bool,
    /// The requests so far, the most recent last.
    pub turns: &'a [Turn],
}

/// What a matcher made of a request.
#[derive(Debug, Clone, PartialEq)]
pub struct Found {
    /// 0 to 1: how sure it is.
    pub score: f64,
    pub slots: Value,
}

pub type Matcher = fn(&Input, &Context) -> Option<Found>;

/// The ported matchers, by command id.
pub fn matchers() -> impl Iterator<Item = (&'static str, Matcher)> {
    [
        web::MATCHERS,
        info::MATCHERS,
        productivity::MATCHERS,
        system::MATCHERS,
        assistant::MATCHERS,
        tools::MATCHERS,
    ]
    .into_iter()
    .flatten()
    .copied()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    id: String,
    number: u32,
    priority: i32,
    sends_words: bool,
}

static REGISTRY: LazyLock<Vec<Entry>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../generated/command-registry.json"))
        .expect("generated/command-registry.json is written by gen/generate.mjs")
});

#[derive(Debug, Clone)]
pub struct Intent {
    pub id: &'static str,
    pub score: f64,
    pub slots: Value,
    pub input: Input,
}

/// Matches scoring below this are ignored.
const MIN_SCORE: f64 = 0.5;

/// A score from which a command is sure of the words.
const SURE: f64 = 0.9;

/// Compiles the patterns that the matchers read with, which are made when first used, so that the first request is
/// answered as fast as the next one (most of a second on a fast PC).
pub fn warm_up() {
    let context = Context {
        now: 0,
        zone: &Utc,
        heard: false,
        turns: &[],
    };
    for text in [
        "what time is it",
        "set a timer for 5 minutes",
        "remind me to call mom tomorrow at 5",
        "open notepad",
        "turn the volume up",
        "search the web for bees",
        "take a note buy milk",
        "weather in london",
        "tell me something",
        "what is 2 plus 2",
        "convert 5 km to miles",
        "add \"x\" to the start of the names of my files in downloads",
    ] {
        parse(text, &context);
    }
}

/// How long a question of a command waits for its answer.
const ANSWER_WINDOW_MS: i64 = 2 * 60 * 1000;

/// Whether the last request asked a question whose answer is welcome (`awaitsAnswer`).
pub fn awaits_answer(turns: &[Turn], now: i64) -> bool {
    turns.last().is_some_and(|turn| {
        turn.context["awaiting"].is_string() && now - turn.at <= ANSWER_WINDOW_MS
    })
}

/// The command whose question waits for words, if one does.
fn asking<'a>(context: &'a Context) -> Option<&'a str> {
    let turn = context.turns.last()?;
    turn.context.get("awaiting")?;
    turn.command_id.as_deref()
}

/// The command of a request, or None (the fallback's).
pub fn parse(text: &str, context: &Context) -> Option<Intent> {
    let input = normalize::normalize(text);
    // Words that are only politeness ("okay", "thank you") are no command, but they may be the words that a command asked
    // for: it alone is given them.
    let answering = (input.text.is_empty() && !input.raw.trim().is_empty())
        .then(|| asking(context))
        .flatten();
    if input.text.is_empty() && answering.is_none() {
        return None;
    }
    // A search of the user's own things on this PC is never taken by a command that sends words out of it.
    let local = this_pc::keeps_said(&input.raw);
    let read = |input: &Input| {
        words::exactly(context.heard, || {
            if let Some(found) = web::apps::offered_choice(input, context) {
                return Some(("open-app", found));
            }
            let mut best: Option<(&'static str, Found, i32, u32)> = None;
            for (id, matcher) in matchers() {
                if answering.is_some_and(|asked| asked != id) {
                    continue;
                }
                let Some(entry) = REGISTRY.iter().find(|entry| entry.id == id) else {
                    continue;
                };
                if local && entry.sends_words {
                    continue;
                }
                let Some(mut found) = matcher(input, context) else {
                    continue;
                };
                if found.score.is_nan() || found.score < MIN_SCORE {
                    continue;
                }
                found.score = found.score.min(1.0);
                let beats = best.as_ref().is_none_or(|(_, other, priority, number)| {
                    if (found.score - other.score).abs() > 1e-9 {
                        found.score > other.score
                    } else if entry.priority != *priority {
                        entry.priority > *priority
                    } else {
                        entry.number < *number
                    }
                });
                if beats {
                    best = Some((id, found, entry.priority, entry.number));
                }
            }
            best.map(|(id, found, _, _)| (id, found))
        })
    };
    let mut best = read(&input);
    let mut used = None;
    let sure = |found: &Option<(&str, Found)>| found.as_ref().is_some_and(|f| f.1.score >= SURE);
    if !sure(&best) {
        // An answer to a question is never sure ("five"): when nothing reads the words as they are, the asking command's
        // answer is taken.
        let waiting = best.is_none().then(|| asking(context)).flatten();
        // Without the greeting first, and without "now" only if that is not enough: a note said after a greeting keeps
        // its "now".
        let greeted = js::replace_first(&GREETING, &input.text, "");
        for bare in [greeted.clone(), js::replace_first(&NOW_AFTER, &greeted, "")] {
            if bare == input.text || bare.is_empty() {
                continue;
            }
            let plain = Input {
                raw: input.raw.clone(),
                tokens: bare.split(' ').map(str::to_string).collect(),
                text: bare,
            };
            let again = read(&plain);
            if sure(&again) || again.as_ref().is_some_and(|(id, _)| waiting == Some(*id)) {
                (best, used) = (again, Some(plain));
                break;
            }
        }
    }
    best.map(|(id, found)| Intent {
        id,
        score: found.score,
        slots: found.slots,
        input: used.unwrap_or(input),
    })
}

/// `text` without a greeting before it and a "now" after it.
pub(crate) fn without_greeting_and_now(text: &str) -> String {
    js::replace_first(&NOW_AFTER, &js::replace_first(&GREETING, text, ""), "")
}

patterns! {
    // Greetings before a request ("hey there, open chrome"), and "now" after it ("take a screenshot now"): read without
    // them when no command is sure with them.
    GREETING = r"^(?:(?:hey|hi|hello|yo|alright|all right)(?: there)?[\s,]+)+";
    NOW_AFTER = r"\s+now$";
}
