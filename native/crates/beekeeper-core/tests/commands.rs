//! The ported matchers against the TypeScript engine on the generated cases: a sentence that the app reads as a ported
//! command gives the same slots, and every other sentence gives nothing (never a different command).
//!
//! BK_ONLY="timer,alarm" checks only the sentences that either side reads as one of those commands.

use std::collections::HashSet;

use beekeeper_core::actions;
use beekeeper_core::commands::{self, Context, Turn, Zone, matchers};
use chrono::{FixedOffset, MappedLocalTime, NaiveDate, NaiveDateTime, NaiveTime, TimeZone, Utc};
use serde_json::{Value, json};

/// Numbers are equal by value (the app writes 1 where Rust may write 1.0).
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(a), Value::Number(b)) => a.as_f64() == b.as_f64(),
        (Value::Array(a), Value::Array(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(a, b)| same(a, b))
        }
        (Value::Object(a), Value::Object(b)) => {
            a.len() == b.len() && a.iter().all(|(k, v)| b.get(k).is_some_and(|w| same(v, w)))
        }
        _ => a == b,
    }
}

#[test]
fn requests_are_read_as_the_app_reads_them() {
    let file: Value =
        serde_json::from_str(include_str!("../generated/command-cases.json")).unwrap();
    let now = file["now"].as_i64().unwrap();
    let ported: HashSet<&str> = matchers().map(|(id, _)| id).collect();
    let only: Option<Vec<String>> = std::env::var("BK_ONLY")
        .ok()
        .map(|list| list.split(',').map(str::to_string).collect());
    let mut checked = 0;
    let mut covered = HashSet::new();
    let mut wrong = Vec::new();
    for case in file["cases"].as_array().unwrap() {
        let text = case[0].as_str().unwrap();
        let typed = &case[1];
        let heard = case.get(2).unwrap_or(typed);
        for (is_heard, app) in [(false, typed), (true, heard)] {
            let context = Context {
                now,
                zone: &Utc,
                heard: is_heard,
                turns: &[],
            };
            // [command, slots, whether read-only mode refuses it]
            let ours = commands::parse(text, &context).map_or(Value::Null, |intent| {
                let changes = actions::changes(intent.id, &intent.slots);
                json!([intent.id, intent.slots, changes])
            });
            let app_id = app.get(0).and_then(Value::as_str);
            if let Some(only) = &only {
                let named = |id: Option<&str>| id.is_some_and(|id| only.iter().any(|o| o == id));
                if !named(app_id) && !named(ours.get(0).and_then(Value::as_str)) {
                    continue;
                }
            }
            checked += 1;
            let expected = match app_id {
                Some(id) if ported.contains(id) => {
                    covered.insert(id);
                    app.clone()
                }
                _ => Value::Null,
            };
            if !same(&ours, &expected) {
                wrong.push(format!(
                    "{text:?}{}: app {app} / rust {ours}",
                    if is_heard { " (heard)" } else { "" }
                ));
            }
        }
    }
    assert!(checked > 0);
    // Every ported command is read by some case: a matcher that reads nothing would pass the rest.
    let missing: Vec<&&str> = ported.iter().filter(|id| !covered.contains(*id)).collect();
    assert!(
        only.is_some() || missing.is_empty(),
        "no case for {missing:?}"
    );
    let shown = wrong
        .iter()
        .take(40)
        .cloned()
        .collect::<Vec<_>>()
        .join("\n");
    assert!(
        wrong.is_empty(),
        "{} of {checked} wrong:\n{shown}",
        wrong.len()
    );
}

/// The cases have no earlier turns: an answer to a question that a command asked, within two minutes of it.
#[test]
fn a_follow_up_answers_the_question_that_was_asked() {
    // Monday 15 June 2026, 10:30 UTC.
    let now = 1_781_519_400_000;
    let read = |text: &str, command: &str, asked: Value, ago: i64| {
        let turns = [Turn {
            command_id: Some(command.to_string()),
            context: asked,
            at: now - ago,
            ..Turn::default()
        }];
        let context = Context {
            now,
            zone: &Utc,
            heard: true,
            turns: &turns,
        };
        commands::parse(text, &context)
            .map_or(Value::Null, |intent| json!([intent.id, intent.slots]))
    };
    let pasta = json!({ "awaiting": "timer-duration", "label": "Pasta" });
    assert_eq!(
        read("for 12 minutes", "timer", pasta.clone(), 120_000),
        json!(["timer", { "action": "start", "durationMs": 720000, "label": "Pasta" }])
    );
    assert_eq!(
        read("for 12 minutes", "timer", pasta.clone(), 120_001),
        Value::Null
    );
    assert_eq!(read("for 12 minutes", "alarm", pasta, 0), Value::Null);
    let alarm = json!({ "awaiting": "alarm-time", "day": "tomorrow" });
    assert_eq!(
        read("8", "alarm", alarm, 0),
        json!(["alarm", { "at": 1781596800000_i64 }])
    );
    assert_eq!(
        read(
            "Call Mom",
            "reminder",
            json!({ "awaiting": "reminder-text", "at": null }),
            0
        ),
        json!(["reminder", { "problem": "missing-time", "text": "Call Mom" }])
    );
    assert_eq!(
        read(
            "at 5pm",
            "reminder",
            json!({ "awaiting": "reminder-time", "text": "Call Mom" }),
            0
        ),
        json!(["reminder", { "text": "Call Mom", "at": 1781542800000_i64 }])
    );
    assert_eq!(
        read(
            "Buy Oat Milk",
            "notes",
            json!({ "awaiting": "note-text" }),
            0
        ),
        json!(["notes", { "action": "add", "text": "Buy Oat Milk" }])
    );
    assert_eq!(
        read("yes", "notes", json!({ "awaiting": "notes-clear" }), 0),
        json!(["notes", { "action": "clear", "confirmed": true }])
    );

    // The page listens after a question, for as long as it waits.
    let asked = |context: Value, at: i64| Turn {
        context,
        at,
        ..Turn::default()
    };
    let awaits = |turns: &[Turn]| commands::awaits_answer(turns, now);
    assert!(awaits(&[asked(
        json!({ "awaiting": "note-text" }),
        now - 120_000
    )]));
    assert!(!awaits(&[asked(
        json!({ "awaiting": "note-text" }),
        now - 120_001
    )]));
    assert!(!awaits(&[
        asked(json!({ "awaiting": "note-text" }), now),
        asked(json!({ "city": "Pune" }), now)
    ]));
    assert!(!awaits(&[]));
}

/// A button of "which one did you mean" is that choice, whatever its words: a long key, or one another command reads.
#[test]
fn an_offered_app_is_picked_by_its_button() {
    let now = 1_781_519_400_000;
    let turns = [Turn {
        command_id: Some("open-app".to_string()),
        context: json!({ "chooseFrom": { "query": "idl", "keys": ["idle python 3 12 64 bit", "settings"] } }),
        at: now - 1000,
        ..Turn::default()
    }];
    let context = Context {
        now,
        zone: &Utc,
        heard: false,
        turns: &turns,
    };
    for key in ["idle python 3 12 64 bit", "settings"] {
        let intent = commands::parse(&format!("open {key}"), &context).unwrap();
        assert_eq!(
            (intent.id, &intent.slots["pick"]),
            ("open-app", &json!(key))
        );
    }
}

/// A bare "undo" or item number is about the change or the list of the answer right before (the cases have no turns).
#[test]
fn a_bare_undo_or_item_number_is_about_the_last_answer() {
    // Monday 15 June 2026, 10:30 UTC.
    let now = 1_781_519_400_000;
    let read = |text: &str, command: &str, ago: i64| {
        let turns = [Turn {
            command_id: Some(command.to_string()),
            at: now - ago,
            ..Turn::default()
        }];
        let context = Context {
            now,
            zone: &Utc,
            heard: true,
            turns: &turns,
        };
        commands::parse(text, &context)
            .map_or(Value::Null, |intent| json!([intent.id, intent.slots]))
    };
    let half_hour = 30 * 60_000;
    assert_eq!(
        read("undo that", "organize-files", half_hour),
        json!(["undo-file-changes", { "kind": "organize" }])
    );
    assert_eq!(
        read("undo that", "organize-files", half_hour + 1),
        Value::Null
    );
    assert_eq!(
        read("undo", "find-duplicates", 0),
        json!(["undo-file-changes", { "copies": true }])
    );
    assert_eq!(
        read("undo", "arrange-windows", half_hour),
        json!(["arrange-windows", { "action": "undo" }])
    );
    let item =
        json!(["paste-into", { "app": "notepad", "source": { "kind": "item", "number": 2 } }]);
    let ten_minutes = 10 * 60_000;
    assert_eq!(
        read(
            "paste item 2 into notepad",
            "clipboard-history",
            ten_minutes
        ),
        item
    );
    assert_eq!(
        read(
            "translate item 2 to hindi",
            "clipboard-history",
            ten_minutes + 1
        ),
        Value::Null
    );
}

/// Typos are counted as JavaScript counts them, in UTF-16 units: " 🚀" is three, too many for "print screen".
#[test]
fn an_emoji_is_two_characters_to_the_typo_budget() {
    let context = Context {
        now: 0,
        zone: &Utc,
        heard: false,
        turns: &[],
    };
    let read = |text: &str| commands::parse(text, &context).map(|intent| intent.id);
    assert_eq!(read("print scren"), Some("screenshot"));
    assert_eq!(read("print screen 🚀"), None);
}

/// "6.15" after "at" is a time, as "6:15" is; on its own it may be any number.
#[test]
fn a_dot_makes_a_time_after_a_word_that_says_one() {
    // Monday 15 June 2026, 10:30 UTC.
    let context = Context {
        now: 1_781_519_400_000,
        zone: &Utc,
        heard: false,
        turns: &[],
    };
    let read = |text: &str| commands::parse(text, &context).map(|i| (i.id, i.slots["at"].clone()));
    // An alarm reads an unmarked hour as the morning (06:15 tomorrow), a reminder as the next one (18:15).
    assert_eq!(
        read("wake me up at 6.15"),
        Some(("alarm", json!(1781590500000_i64)))
    );
    assert_eq!(
        read("remind me at 6.15 to call mom"),
        Some(("reminder", json!(1781547300000_i64)))
    );
    assert_eq!(read("wake me up 6.15"), None);
}

/// Central European time in 2026, without chrono's own mapping of local times.
#[derive(Clone, Copy)]
struct Berlin2026;

impl TimeZone for Berlin2026 {
    type Offset = FixedOffset;
    fn from_offset(_: &FixedOffset) -> Self {
        Berlin2026
    }
    fn offset_from_local_date(&self, _: &NaiveDate) -> MappedLocalTime<FixedOffset> {
        MappedLocalTime::None
    }
    fn offset_from_local_datetime(&self, _: &NaiveDateTime) -> MappedLocalTime<FixedOffset> {
        MappedLocalTime::None
    }
    fn offset_from_utc_date(&self, utc: &NaiveDate) -> FixedOffset {
        self.offset_from_utc_datetime(&utc.and_time(NaiveTime::MIN))
    }
    fn offset_from_utc_datetime(&self, utc: &NaiveDateTime) -> FixedOffset {
        let summer = (time(3, 29, 1, 0)..time(10, 25, 1, 0)).contains(utc);
        FixedOffset::east_opt(if summer { 7200 } else { 3600 }).unwrap()
    }
}

fn time(month: u32, day: u32, hour: u32, minute: u32) -> NaiveDateTime {
    NaiveDate::from_ymd_opt(2026, month, day)
        .and_then(|date| date.and_hms_opt(hour, minute, 0))
        .unwrap()
}

#[test]
fn local_times_are_read_as_javascript_reads_them_at_a_clock_change() {
    let utc =
        |month, day, hour, minute| time(month, day, hour, minute).and_utc().timestamp_millis();
    // Repeated: the first one. The end of the repeated hour is not repeated. Skipped: after the gap.
    assert_eq!(Berlin2026.epoch_ms(time(10, 25, 2, 30)), utc(10, 25, 0, 30));
    assert_eq!(Berlin2026.epoch_ms(time(10, 25, 3, 0)), utc(10, 25, 2, 0));
    assert_eq!(Berlin2026.epoch_ms(time(3, 29, 2, 30)), utc(3, 29, 1, 30));
}
