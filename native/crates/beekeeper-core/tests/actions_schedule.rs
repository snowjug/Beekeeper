//! Timers, alarms, reminders and notes: requests as the engine reads them, answered as the app answers them, and the
//! files and the firing behind them.

use std::cell::{Cell, RefCell};
use std::sync::Mutex;

use beekeeper_core::actions::{
    Battery, Confirmations, NoteBook, Outcome, Platform, Run, Stops, SystemError, TimerBook,
    Volume, answer,
};
use beekeeper_core::commands::{self, Context, Turn};
use chrono::Utc;
use serde_json::{Value, json};

/// 2026-06-15 10:30 UTC, a Monday.
const NOW: i64 = 1_781_519_400_000;
const HOUR: i64 = 3_600_000;

/// None of these commands asks anything of the operating system.
struct Untouched;

impl Platform for Untouched {
    fn open_url(&self, _: &str) -> bool {
        unreachable!()
    }
    fn volume(&self) -> Result<Volume, SystemError> {
        unreachable!()
    }
    fn set_volume(&self, _: u8) -> Result<Volume, SystemError> {
        unreachable!()
    }
    fn adjust_volume(&self, _: i16) -> Result<Volume, SystemError> {
        unreachable!()
    }
    fn set_muted(&self, _: bool) -> Result<Volume, SystemError> {
        unreachable!()
    }
    fn brightness(&self) -> Result<Option<u8>, SystemError> {
        unreachable!()
    }
    fn set_brightness(&self, _: u8) -> Result<u8, SystemError> {
        unreachable!()
    }
    fn battery(&self) -> Result<Battery, SystemError> {
        unreachable!()
    }
    fn lock(&self) -> Result<(), SystemError> {
        unreachable!()
    }
}

/// What the app keeps between requests.
#[derive(Default)]
struct Desk {
    timers: Mutex<TimerBook>,
    notes: Mutex<NoteBook>,
    turns: RefCell<Vec<Turn>>,
    ids: Cell<u32>,
}

impl Desk {
    fn say(&self, now: i64, text: &str) -> Outcome {
        let turns = self.turns.borrow().clone();
        let context = Context {
            now,
            zone: &Utc,
            heard: false,
            turns: &turns,
        };
        let intent = commands::parse(text, &context);
        let run = Run {
            context: &context,
            zone_name: "UTC",
            read_only: &|| false,
            local_only: false,
            cover_captures: false,
            platform: &Untouched,
            new_id: &|| {
                self.ids.set(self.ids.get() + 1);
                self.ids.get().to_string()
            },
            general: &Value::Null,
            weather: &Mutex::default(),
            timers: &self.timers,
            notes: &self.notes,
            confirms: &Mutex::<Confirmations>::default(),
            ticket: &Stops::default().request(),
            last_answer: None,
        };
        let outcome = answer(text, intent.as_ref(), &run);
        self.turns.borrow_mut().push(Turn {
            command_id: intent.as_ref().map(|intent| intent.id.to_string()),
            slots: intent.map_or(Value::Null, |intent| intent.slots),
            context: outcome.context.clone().unwrap_or_default(),
            at: now,
            ..Turn::default()
        });
        outcome
    }
}

fn said(outcome: &Outcome) -> &str {
    outcome.speech.as_deref().unwrap_or_default()
}

#[test]
fn timers_are_started_listed_and_cancelled() {
    let desk = Desk::default();
    let set = desk.say(NOW, "set a timer for 5 minutes");
    assert_eq!(
        set.cards,
        [json!({
            "kind": "timer", "id": "2", "createdAt": NOW, "timerId": "1", "timerType": "timer",
            "label": "Timer", "durationMs": 300_000, "startedAt": NOW, "endsAt": NOW + 300_000,
            "state": "running",
        })]
    );
    assert_eq!(said(&set), "Timer set for 5 minutes");
    assert!(set.pin);
    let tea = desk.say(NOW, "set a 10 minute tea timer");
    assert_eq!(said(&tea), "Timer set for 10 minutes called Tea");

    let left = desk.say(NOW + 61_000, "how much time is left on my timer");
    assert_eq!(left.cards.len(), 2);
    assert_eq!(
        said(&left),
        "You have 2 timers running; the next has 3 minutes 59 seconds left."
    );
    let unknown = desk.say(NOW, "cancel the 30 second timer");
    assert_eq!(
        unknown.cards[0]["detail"],
        "You have: Timer (5:00 left), Tea (10:00 left)."
    );

    let cancelled = desk.say(NOW, "cancel the tea timer");
    assert_eq!(cancelled.cards[0]["label"], "Tea");
    assert_eq!(cancelled.cards[0]["state"], "cancelled");
    assert_eq!(said(&cancelled), "Timer cancelled");
    assert_eq!(
        said(&desk.say(NOW, "how long is left")),
        "5 minutes left on your timer"
    );
    let all = desk.say(NOW, "cancel all timers");
    assert_eq!(all.cards[0]["title"], "Cancelled your timer");
    let none = desk.say(NOW, "cancel my timer");
    assert_eq!(said(&none), "You don't have any timers to cancel.");
}

#[test]
fn a_missing_length_is_asked_for_and_the_answer_starts_the_timer() {
    let desk = Desk::default();
    let asked = desk.say(NOW, "set a timer");
    assert_eq!(asked.cards[0]["title"], "How long should the timer run?");
    assert_eq!(asked.context, Some(json!({ "awaiting": "timer-duration" })));
    assert!(asked.pin);
    let set = desk.say(NOW + 5000, "5 minutes");
    assert_eq!(said(&set), "Timer set for 5 minutes");
    let long = desk.say(NOW, "set a timer for 25 hours");
    assert_eq!(long.cards[0]["title"], "That's too long for a timer");
}

#[test]
fn alarms_are_set_in_the_users_time_and_cancelled_by_their_time() {
    let desk = Desk::default();
    let set = desk.say(NOW, "set an alarm for 7 am");
    assert_eq!(set.cards[0]["title"], "Alarm set for tomorrow at 7:00 AM");
    assert_eq!(set.cards[0]["detail"], "In 20 hours 30 minutes");
    assert_eq!(set.auto_close_ms, Some(3500));
    let daily = desk.say(NOW, "wake me up at 6:30 every day");
    assert_eq!(daily.cards[0]["detail"], "In 20 hours. Once only.");
    let past = desk.say(NOW, "set an alarm for today at 9 am");
    assert_eq!(past.cards[0]["title"], "That time has already passed");

    let shown = desk.say(NOW, "show my alarms");
    assert_eq!(
        said(&shown),
        "You have 2 alarms set; the next is tomorrow at 6:30 AM."
    );
    let gone = desk.say(NOW, "cancel the 7 am alarm");
    assert_eq!(gone.cards[0]["endsAt"], NOW + 20 * HOUR + HOUR / 2);
    assert_eq!(
        said(&desk.say(NOW, "show my alarms")),
        "Your alarm is set for tomorrow at 6:30 AM"
    );
}

#[test]
fn reminders_ask_for_what_is_missing() {
    let desk = Desk::default();
    let set = desk.say(NOW, "remind me at 3:30 pm to call mom");
    assert_eq!(said(&set), "I'll remind you at 3:30 PM to call mom");
    assert_eq!(set.cards[0]["detail"], "In 5 hours");

    let when = desk.say(NOW, "remind me tomorrow to water the plants");
    assert_eq!(
        when.context,
        Some(json!({ "awaiting": "reminder-time", "text": "water the plants", "day": "tomorrow" }))
    );
    assert_eq!(
        said(&desk.say(NOW, "at 9am")),
        "I'll remind you tomorrow at 9:00 AM to water the plants"
    );

    let what = desk.say(NOW, "remind me in 5 minutes");
    assert_eq!(
        what.context,
        Some(json!({ "awaiting": "reminder-text", "at": NOW + 300_000 }))
    );
    assert_eq!(
        said(&desk.say(NOW, "stretch")),
        "I'll remind you at 10:35 AM to stretch"
    );
    assert_eq!(
        said(&desk.say(NOW, "remind me about the meeting in 10 minutes")),
        "I'll remind you at 10:40 AM about the meeting"
    );

    let shown = desk.say(NOW, "show my reminders");
    assert_eq!(
        said(&shown),
        "You have 4 reminders; the next is at 10:35 AM: Stretch."
    );
    assert_eq!(shown.cards[1]["label"], "The meeting");
}

#[test]
fn notes_are_added_listed_searched_and_deleted() {
    let desk = Desk::default();
    let saved = desk.say(NOW, "take a note buy milk");
    assert_eq!(saved.cards[0]["title"], "Note saved");
    assert_eq!(saved.cards[0]["copyText"], "buy milk");
    desk.say(NOW, "take a note call John");

    let shown = desk.say(NOW, "show my notes");
    assert_eq!(shown.cards[0]["kind"], "notes");
    assert_eq!(shown.cards[0]["total"], 2);
    assert_eq!(shown.cards[0]["copyText"], "- call John\n- buy milk");
    assert_eq!(said(&shown), "You have 2 notes; the latest says: call John");
    let found = desk.say(NOW, "search notes for milk");
    assert_eq!(found.cards[0]["title"], "Notes about \"milk\"");
    assert_eq!(said(&found), "I found 1 note about milk.");

    let deleted = desk.say(NOW, "delete last note");
    assert_eq!(deleted.cards[0]["detail"], "call John");
    assert_eq!(
        deleted.cards[0]["actions"],
        json!([{ "type": "command", "label": "Undo", "text": "take a note call John" }])
    );
    let sure = desk.say(NOW, "clear all my notes");
    assert_eq!(sure.cards[0]["title"], "Delete your note?");
    assert_eq!(sure.context, Some(json!({ "awaiting": "notes-clear" })));
    assert_eq!(said(&desk.say(NOW, "yes")), "Deleted your note");
    let empty = desk.say(NOW, "show my notes");
    assert_eq!(empty.cards[0]["title"], "No notes yet");

    let asked = desk.say(NOW, "take a note");
    assert_eq!(said(&asked), "What should the note say?");
    let body = desk.say(NOW, "water the plants");
    assert_eq!(body.cards[0]["detail"], "water the plants");
}

#[test]
fn due_records_fire_and_those_due_while_unwatched_are_missed() {
    let file = json!({ "version": 1, "records": [
        { "id": "late", "type": "reminder", "label": "Call mom", "durationMs": 60_000,
          "startedAt": NOW - 2 * HOUR, "endsAt": NOW - HOUR, "state": "running" },
        { "id": "soon", "type": "timer", "label": "Tea", "durationMs": 300_000,
          "startedAt": NOW, "endsAt": NOW + 300_000, "state": "running" },
        { "id": "old", "type": "alarm", "label": "Alarm", "durationMs": 1,
          "startedAt": 0, "endsAt": 1, "state": "done", "firedAt": NOW - 2 * HOUR },
        { "id": "damaged", "type": "egg", "label": "?", "durationMs": 1,
          "startedAt": 0, "endsAt": 1, "state": "running" },
    ]});
    let mut book = TimerBook::load(&file.to_string(), NOW).unwrap();
    assert_eq!(book.unsaved(), None);
    assert_eq!(book.next_due(), Some(NOW - HOUR));

    let fired = book.fire_due(NOW);
    assert_eq!(fired.len(), 1);
    assert_eq!(fired[0].record.id, "late");
    assert!(fired[0].missed && fired[0].record.done);
    assert_eq!(book.next_due(), Some(NOW + 300_000));
    assert!(book.fire_due(NOW + 299_999).is_empty());
    assert!(!book.fire_due(NOW + 300_000)[0].missed);
    assert_eq!(book.next_due(), None);

    let (revision, text) = book.unsaved().unwrap();
    let written: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(written["records"].as_array().unwrap().len(), 2);
    assert_eq!(written["records"][0]["state"], "done");
    assert_eq!(written["records"][0]["firedAt"], NOW);
    book.saved(revision);
    assert_eq!(book.unsaved(), None);
    // An hour after they fired, the finished ones go.
    assert!(book.list(NOW + 2 * HOUR).is_empty());
    assert!(
        book.unsaved()
            .is_some_and(|(_, text)| !text.contains("late"))
    );

    // What came due while the PC slept is missed.
    book.start_timer("nap".into(), 1000.0, None, NOW);
    assert!(book.start(NOW + HOUR)[0].missed);
}

#[test]
fn files_are_read_as_the_app_reads_them() {
    let notes = json!({ "version": 1, "notes": [
        { "id": "a", "text": "milk", "createdAt": 5 },
        { "id": "b", "text": "   ", "createdAt": 5 },
        { "id": "c", "text": "no time" },
    ]});
    let book = NoteBook::load(&notes.to_string()).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&book.dump()).unwrap(),
        json!({ "version": 1, "notes": [{ "id": "a", "text": "milk", "createdAt": 5 }] })
    );
    assert!(NoteBook::load(r#"{"version":2,"notes":[]}"#).is_err());
    assert!(TimerBook::load("not json", NOW).is_err());

    // A label that the app cut in the middle of an emoji is still a record.
    let cut = r#"{"version":1,"records":[{"id":"a","type":"timer","label":"Tea \ud83c","durationMs":1,"startedAt":1,"endsAt":2,"state":"running"}]}"#;
    let mut timers = TimerBook::load(cut, 0).unwrap();
    assert_eq!(timers.list(0)[0].label, "Tea \u{FFFD}");
}

#[test]
fn a_file_that_cannot_be_read_is_said_and_left_alone() {
    let desk = Desk {
        timers: Mutex::new(TimerBook::unreadable()),
        notes: Mutex::new(NoteBook::unreadable()),
        ..Desk::default()
    };
    let cancel = desk.say(NOW, "cancel my timer");
    assert_eq!(cancel.cards[0]["title"], "Nothing was cancelled");
    let start = desk.say(NOW, "set a timer for 5 minutes");
    assert_eq!(start.cards[0]["title"], "Something went wrong");
    let note = desk.say(NOW, "take a note buy milk");
    assert_eq!(said(&note), "That note was not saved.");
    let clear = desk.say(NOW, "clear all my notes");
    assert_eq!(clear.cards[0]["title"], "Your notes were not deleted");
    // Nothing is shown as empty: it is only that it cannot be read.
    for (request, title) in [
        ("show my notes", "Your notes cannot be shown"),
        ("show my timers", "Your timers cannot be shown"),
        ("show my alarms", "Your alarms cannot be shown"),
        ("show my reminders", "Your reminders cannot be shown"),
    ] {
        let listed = desk.say(NOW, request);
        assert_eq!(listed.cards[0]["title"], title, "{request}");
        assert_eq!(listed.cards[0]["tone"], "error", "{request}");
    }
    assert_eq!(desk.timers.lock().unwrap().unsaved(), None);
    assert_eq!(desk.notes.lock().unwrap().unsaved(), None);
}
