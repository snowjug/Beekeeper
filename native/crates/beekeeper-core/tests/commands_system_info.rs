//! What the generated cases cannot hold of the system and info commands: follow-ups after an earlier answer, and words
//! that only a command of another kind takes in the app.

use beekeeper_core::commands::{self, Context, Turn};
use chrono::Utc;
use serde_json::{Value, json};

/// Monday 15 June 2026, 10:30 UTC.
const NOW: i64 = 1_781_519_400_000;

fn read(text: &str, turns: &[Turn]) -> Option<(&'static str, Value)> {
    let context = Context {
        now: NOW,
        zone: &Utc,
        heard: false,
        turns,
    };
    commands::parse(text, &context).map(|intent| (intent.id, intent.slots))
}

fn weather(slots: Value) -> Option<(&'static str, Value)> {
    Some(("weather", slots))
}

/// The answer to "will it rain in paris tomorrow".
fn rain_in_paris() -> Turn {
    Turn {
        command_id: Some("weather".to_string()),
        slots: json!({ "day": 1, "question": "rain", "place": "paris" }),
        context: json!({ "place": "Paris, France", "focusDay": 1, "focusDate": "2026-06-16" }),
        ..Turn::default()
    }
}

#[test]
fn a_weather_follow_up_keeps_what_it_does_not_name() {
    let turns = [rain_in_paris()];
    assert_eq!(
        read("what about saturday", &turns),
        weather(json!({ "day": 5, "question": "rain", "place": "Paris, France" }))
    );
    // With no day named, the calendar day of the answer is kept, wherever midnight has put it.
    assert_eq!(
        read("and in london", &turns),
        weather(json!({ "day": 1, "date": "2026-06-16", "question": "rain", "place": "london" }))
    );
    assert_eq!(
        read("what about the new york tomorrow", &turns),
        weather(json!({ "day": 1, "question": "rain", "place": "new york" }))
    );
    // Neither a place nor a day.
    assert_eq!(read("what about my meeting", &turns), None);
}

#[test]
fn a_follow_up_needs_a_weather_answer_just_before() {
    assert_eq!(read("what about saturday", &[]), None);
    let timer = Turn {
        command_id: Some("timer".to_string()),
        ..Turn::default()
    };
    assert_eq!(read("what about saturday", &[rain_in_paris(), timer]), None);
}

#[test]
fn a_follow_up_ignores_what_the_answer_does_not_hold_rightly() {
    let odd = Turn {
        command_id: Some("weather".to_string()),
        slots: json!({ "question": "wind" }),
        context: json!({ "place": "", "focusDay": 7, "focusDate": "tomorrow" }),
        ..Turn::default()
    };
    assert_eq!(
        read("in rome", &[odd]),
        weather(json!({ "day": 0, "question": "general", "place": "rome" }))
    );
}

#[test]
fn words_of_a_command_of_another_kind_are_not_taken() {
    // The app searches this PC for it: the screen is not locked.
    assert_eq!(
        read("look my laptop", &[]),
        Some(("search-everything", json!({ "query": "" })))
    );
    assert_eq!(read("loc my laptop", &[]), Some(("lock", json!({}))));
    // A settings page rather than the level.
    assert_eq!(
        read("volume setting", &[]),
        Some(("settings-pages", json!({ "page": "sound" })))
    );
}
