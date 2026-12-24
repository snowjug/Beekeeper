//! The timer, alarm and reminder commands (`commands/productivity`: timer, alarm, reminder and scheduled).

use std::sync::{MutexGuard, PoisonError};

use chrono::{Datelike, Timelike};
use serde_json::{Value, json};

use super::store::number;
use super::web::head;
use super::{Done, Outcome, Pending, Run, TimerBook, TimerKind, TimerRecord, count};
use crate::commands::normalize::normalize;
use crate::commands::web::js::{self, patterns};
use crate::commands::without_greeting_and_now;

/// Longer waits belong to reminders.
const MAX_TIMER_MS: f64 = 86_400_000.0;
/// Alarms and reminders further out than this are refused.
const MAX_AHEAD_MS: f64 = 366.0 * 86_400_000.0;
const MAX_REMINDER_LENGTH: usize = 200;

fn book<'a>(run: &Run<'a>) -> MutexGuard<'a, TimerBook> {
    run.timers.lock().unwrap_or_else(PoisonError::into_inner)
}

fn icon(kind: TimerKind) -> &'static str {
    match kind {
        TimerKind::Timer => "timer",
        TimerKind::Alarm => "alarm",
        TimerKind::Reminder => "bell",
    }
}

/// The title, the words and the hint for "there is none".
fn none_of(kind: TimerKind) -> (&'static str, &'static str, &'static str) {
    match kind {
        TimerKind::Timer => (
            "No timers running",
            "You have no timers running.",
            "Say \"set a timer for 5 minutes\" to start one.",
        ),
        TimerKind::Alarm => (
            "No alarms set",
            "You don't have any alarms set.",
            "Say \"set an alarm for 7 am\" to add one.",
        ),
        TimerKind::Reminder => (
            "No reminders scheduled",
            "You don't have any reminders scheduled.",
            "Say \"remind me in 10 minutes to call mom\" to add one.",
        ),
    }
}

/// `formatDuration`: "5 minutes", "1 hour 30 minutes", "0 seconds".
fn format_duration(ms: f64) -> String {
    let total = (ms / 1000.0).round().max(0.0) as u64;
    if total == 0 {
        return "0 seconds".into();
    }
    [
        (total / 86_400, "day"),
        (total % 86_400 / 3600, "hour"),
        (total % 3600 / 60, "minute"),
        (total % 60, "second"),
    ]
    .into_iter()
    .filter(|&(value, _)| value > 0)
    .map(|(value, unit)| count(value, unit))
    .collect::<Vec<_>>()
    .join(" ")
}

/// `formatRemaining`: "4:32" or "1:02:10", rounded up.
fn format_remaining(ms: f64) -> String {
    let total = (ms / 1000.0).ceil().max(0.0) as u64;
    let (hours, minutes, seconds) = (total / 3600, total % 3600 / 60, total % 60);
    if hours > 0 {
        format!("{hours}:{minutes:02}:{seconds:02}")
    } else {
        format!("{minutes}:{seconds:02}")
    }
}

/// `formatClock`: "3:30 PM" today, else "tomorrow at 9:00 AM", "Friday at 9:00 AM" or "Nov 25 at 9:00 AM".
fn format_clock(at: f64, run: &Run) -> String {
    let date = run.context.zone.local(at as i64);
    let now = run.context.zone.local(run.context.now);
    let time = date.format("%-I:%M %p");
    match (date.date() - now.date()).num_days() {
        0 => time.to_string(),
        1 => format!("tomorrow at {time}"),
        -1 => format!("yesterday at {time}"),
        2..=6 => format!("{} at {time}", date.format("%A")),
        _ if date.year() == now.year() => format!("{} at {time}", date.format("%b %-d")),
        _ => format!("{} at {time}", date.format("%b %-d, %Y")),
    }
}

/// "at 3:30 PM", "tomorrow at 9:00 AM".
fn at_phrase(at: f64, run: &Run) -> String {
    let clock = format_clock(at, run);
    if clock.starts_with(|c: char| c.is_ascii_digit()) {
        format!("at {clock}")
    } else {
        clock
    }
}

/// "stop the alarm" and "snooze", which no command claims (a stop must not delete the next alarm): an alarm that rang
/// chimed once, so nothing is left to do. Given when nothing else takes the words, so that they go to no search.
pub(super) fn rung_alarm(words: &str, run: &Run) -> Option<Outcome> {
    let text = without_greeting_and_now(&normalize(words).text);
    let snooze = js::captures(&QUIET, &text)?
        .get(1)
        .copied()
        .flatten()
        .is_some();
    let next = book(run)
        .list(run.context.now)
        .into_iter()
        .find(|record| record.kind == TimerKind::Alarm);
    let title = if snooze {
        "I can't snooze"
    } else {
        "No alarm is ringing"
    };
    let detail = match (snooze, next) {
        (true, _) => "Say \"set an alarm in 10 minutes\" instead.".to_string(),
        (false, None) => "Say \"set an alarm for 7 am\" to add one.".to_string(),
        (false, Some(next)) => format!(
            "Your next alarm is {}. Say \"cancel the alarm\" to turn it off.",
            at_phrase(next.ends_at, run)
        ),
    };
    let speech = if snooze {
        format!("{title}. {detail}")
    } else {
        format!("{title}.")
    };
    let card = run.status("neutral", "alarm", title, Some(&detail));
    Some(run.reply(card, speech, 5000))
}

patterns! {
    QUIET = r"^(?:(?:stop|silence|dismiss|shut off) (?:the |my |this |that )?alarm|(snooze(?: (?:the |my |this )?alarm)?))$";
}

fn time_left(record: &TimerRecord, run: &Run) -> f64 {
    record.ends_at - run.context.now as f64
}

fn timer_card(run: &Run, record: &TimerRecord, state: &str) -> Value {
    run.card(
        "timer",
        json!({
            "timerId": record.id,
            "timerType": record.kind.name(),
            "label": record.label,
            "durationMs": number(record.duration_ms),
            "startedAt": number(record.started_at),
            "endsAt": number(record.ends_at),
            "state": state,
        }),
    )
}

/// "Tea (2:30 left)" for a timer, "Call mom (at 4:32 PM)" for the rest.
fn in_short(record: &TimerRecord, run: &Run) -> String {
    let when = match record.kind {
        TimerKind::Timer => format!("{} left", format_remaining(time_left(record, run))),
        _ => at_phrase(record.ends_at, run),
    };
    format!("{} ({when})", record.label)
}

fn describe_one(record: &TimerRecord, run: &Run) -> String {
    match record.kind {
        TimerKind::Timer => {
            let left = format_duration(time_left(record, run));
            if record.label == "Timer" {
                format!("{left} left on your timer")
            } else {
                format!("{} has {left} left", record.label)
            }
        }
        TimerKind::Alarm => format!("Your alarm is set for {}", at_phrase(record.ends_at, run)),
        TimerKind::Reminder => format!(
            "Reminder {}: {}",
            at_phrase(record.ends_at, run),
            record.label
        ),
    }
}

fn describe_many(total: usize, first: &TimerRecord, run: &Run) -> String {
    let many = count(total as u64, first.kind.name());
    match first.kind {
        TimerKind::Timer => format!(
            "You have {many} running; the next has {} left.",
            format_duration(time_left(first, run))
        ),
        TimerKind::Alarm => format!(
            "You have {many} set; the next is {}.",
            at_phrase(first.ends_at, run)
        ),
        TimerKind::Reminder => format!(
            "You have {many}; the next is {}: {}.",
            at_phrase(first.ends_at, run),
            first.label
        ),
    }
}

fn of_kind(kind: TimerKind, book: &mut TimerBook, run: &Run) -> Vec<TimerRecord> {
    let mut records = book.list(run.context.now);
    records.retain(|record| record.kind == kind);
    records
}

/// A file that another program holds: nothing is shown or cancelled, and it is not said that there is nothing there.
fn in_use(run: &Run, kind: TimerKind, title: &str) -> Outcome {
    let card = run.status(
        "error",
        icon(kind),
        title,
        Some(
            "The file of your timers, alarms and reminders is in use by another program. Try again in a moment.",
        ),
    );
    let speech = format!("{title}: the file of your timers is in use by another program.");
    run.reply(card, speech, 4000)
}

/// One card per running record, the soonest first.
fn list(kind: TimerKind, run: &Run) -> Outcome {
    let mut guard = book(run);
    if !guard.readable() {
        let title = format!("Your {}s cannot be shown", kind.name());
        return in_use(run, kind, &title);
    }
    let records = of_kind(kind, &mut guard, run);
    drop(guard);
    let Some(first) = records.first() else {
        let (title, speech, hint) = none_of(kind);
        let card = run.status("neutral", icon(kind), title, Some(hint));
        return run.reply(card, speech, 3500);
    };
    let speech = if records.len() == 1 {
        describe_one(first, run)
    } else {
        describe_many(records.len(), first, run)
    };
    Outcome {
        cards: records
            .iter()
            .map(|record| timer_card(run, record, "running"))
            .collect(),
        speech: Some(speech),
        pin: true,
        ..Outcome::default()
    }
}

fn means(record: &TimerRecord, target: &Value, run: &Run) -> bool {
    match target["kind"].as_str() {
        Some("label") => {
            let label = record.label.to_lowercase();
            let words = target["words"].as_array().into_iter().flatten();
            words
                .filter_map(Value::as_str)
                .all(|word| label.contains(word))
        }
        Some("duration") => target["ms"]
            .as_f64()
            .is_some_and(|ms| (record.duration_ms - ms).abs() <= 1000.0),
        Some("clock") => {
            let due = run.context.zone.local(record.ends_at as i64);
            target["minuteOfDay"].as_u64() == Some(u64::from(due.hour() * 60 + due.minute()))
        }
        _ => true,
    }
}

/// The records that a target means: the newest of those that fit it, unless it means all.
fn select<'r>(running: &'r [TimerRecord], target: &Value, run: &Run) -> Vec<&'r TimerRecord> {
    if target["kind"] == "all" {
        return running.iter().collect();
    }
    running
        .iter()
        .filter(|record| means(record, target, run))
        .min_by(|a, b| {
            b.started_at
                .total_cmp(&a.started_at)
                .then(b.ends_at.total_cmp(&a.ends_at))
        })
        .into_iter()
        .collect()
}

/// Said aloud, cancelling them all asks first.
fn cancel(kind: TimerKind, target: &Value, ask: bool, run: &Run) -> Outcome {
    let name = kind.name();
    let mut book = book(run);
    if !book.readable() {
        return in_use(run, kind, "Nothing was cancelled");
    }
    let running = of_kind(kind, &mut book, run);
    if running.is_empty() {
        let title = none_of(kind).0;
        let card = run.status(
            "neutral",
            icon(kind),
            title,
            Some("There is nothing to cancel."),
        );
        return run.reply(card, format!("You don't have any {name}s to cancel."), 2500);
    }
    if ask && target["kind"] == "all" {
        drop(book);
        return ask_to_cancel_all(kind, &running, run);
    }
    let selected = select(&running, target, run);
    let Some(&first) = selected.first() else {
        let have: Vec<String> = running.iter().map(|record| in_short(record, run)).collect();
        let title = format!("I couldn't find that {name}");
        let detail = format!("You have: {}.", have.join(", "));
        let card = run.status("warning", icon(kind), &title, Some(&detail));
        return run.reply(card, format!("{title}."), 4000);
    };
    if let Some(refused) = run.refused_now() {
        return refused;
    }
    for record in &selected {
        book.cancel(&record.id);
    }
    if target["kind"] != "all" {
        let cancelled = format!("{} cancelled", capitalize(name));
        return run.reply(timer_card(run, first, "cancelled"), cancelled, 2500);
    }
    let (card, speech) = cancelled_all(kind, selected.len(), run);
    run.reply(card, speech, 2500)
}

fn cancelled_all(kind: TimerKind, cancelled: usize, run: &Run) -> (Value, String) {
    let name = kind.name();
    let (title, speech) = if cancelled == 1 {
        (
            format!("Cancelled your {name}"),
            format!("{} cancelled", capitalize(name)),
        )
    } else {
        let all = count(cancelled as u64, name);
        (format!("Cancelled {all}"), format!("All {all} cancelled"))
    };
    (run.status("success", "check", &title, None), speech)
}

/// A button does it: it cancels those that run now, and none that is set after the question.
fn ask_to_cancel_all(kind: TimerKind, running: &[TimerRecord], run: &Run) -> Outcome {
    if let Some(refused) = run.refused_now() {
        return refused;
    }
    let name = kind.name();
    let (which, label) = if running.len() == 1 {
        (format!("your {name}"), "Yes, cancel it")
    } else {
        (format!("all {} {name}s", running.len()), "Yes, cancel all")
    };
    let question = format!("Cancel {which}?");
    let ids = running.iter().map(|record| record.id.clone()).collect();
    run.ask_first(
        Pending::CancelTimers { kind, ids },
        "timers-cancel",
        &question,
        None,
        label,
        question.clone(),
    )
}

/// The yes to that question: one that ended in the meantime is no longer there to cancel.
pub(super) fn cancel_asked(kind: TimerKind, ids: &[String], run: &Run) -> Done {
    let mut book = book(run);
    if !book.readable() {
        return Done::Executed(in_use(run, kind, "Nothing was cancelled").cards.pop());
    }
    if let Some(refused) = run.refused_yes() {
        return refused;
    }
    let cancelled = ids.iter().filter(|id| book.cancel(id)).count();
    Done::Executed(Some(if cancelled == 0 {
        let title = format!("That {} just finished", kind.name());
        run.status("neutral", icon(kind), &title, None)
    } else {
        cancelled_all(kind, cancelled, run).0
    }))
}

/// "show my alarms" and "cancel the alarm", which all three commands answer alike.
fn manage(kind: TimerKind, slots: &Value, run: &Run) -> Option<Outcome> {
    match slots["action"].as_str() {
        Some("list") => Some(list(kind, run)),
        Some("cancel") => Some(cancel(kind, &slots["target"], slots["ask"] == true, run)),
        _ => None,
    }
}

/// A time that cannot be set.
fn warn(run: &Run, icon: &str, title: &str, detail: &str, speech: &str) -> Outcome {
    let card = run.status("warning", icon, title, Some(detail));
    run.reply(card, speech, 5000)
}

pub(super) fn timer(slots: &Value, run: &Run) -> Outcome {
    manage(TimerKind::Timer, slots, run).unwrap_or_else(|| start_timer(slots, run))
}

fn start_timer(slots: &Value, run: &Run) -> Outcome {
    let label = slots["label"].as_str();
    let Some(duration_ms) = slots["durationMs"].as_f64() else {
        let mut context = json!({ "awaiting": "timer-duration" });
        if let Some(label) = label {
            context["label"] = json!(label);
        }
        return run.question(
            "timer",
            "How long should the timer run?",
            "For example: \"set a timer for 5 minutes\".",
            context,
        );
    };
    if duration_ms <= 0.0 {
        let card = run.status(
            "warning",
            "timer",
            "A timer needs some time",
            Some("Try a duration such as \"5 minutes\" or \"30 seconds\"."),
        );
        return run.reply(card, "A timer needs to run for at least a moment.", 4000);
    }
    if duration_ms > MAX_TIMER_MS {
        let card = run.status(
            "warning",
            "timer",
            "That's too long for a timer",
            Some("For longer waits, set a reminder."),
        );
        return run.reply(card, "Timers can run for up to 24 hours.", 5000);
    }
    let mut book = book(run);
    if let Some(refused) = run.refused_now() {
        return refused;
    }
    let record = book.start_timer((run.new_id)(), duration_ms, label, run.context.now);
    let Some(record) = record else {
        return run.crashed();
    };
    drop(book);
    let called = label.map_or_else(String::new, |label| format!(" called {label}"));
    Outcome {
        cards: vec![timer_card(run, &record, "running")],
        speech: Some(format!(
            "Timer set for {}{called}",
            format_duration(duration_ms)
        )),
        pin: true,
        ..Outcome::default()
    }
}

pub(super) fn alarm(slots: &Value, run: &Run) -> Outcome {
    if let Some(outcome) = manage(TimerKind::Alarm, slots, run) {
        return outcome;
    }
    if slots.get("problem").is_some() {
        let mut context = json!({ "awaiting": "alarm-time" });
        if let Some(day) = slots.get("day") {
            context["day"] = day.clone();
        }
        return run.question(
            "alarm",
            "What time should I set the alarm for?",
            "For example: \"set an alarm for 7 am\" or \"wake me up at 6:30\".",
            context,
        );
    }
    set_alarm(slots, run)
}

fn set_alarm(slots: &Value, run: &Run) -> Outcome {
    let now = run.context.now as f64;
    let at = slots["at"].as_f64().unwrap_or_default();
    if at <= now {
        return warn(
            run,
            "alarm",
            "That time has already passed",
            "Try a later time, or say \"tomorrow at 7 am\".",
            "That time has passed; what time instead?",
        );
    }
    if at - now > MAX_AHEAD_MS {
        let limit = "I can set alarms up to a year ahead.";
        return warn(run, "alarm", "That's too far away", limit, limit);
    }
    let mut book = book(run);
    if let Some(refused) = run.refused_now() {
        return refused;
    }
    let record = book.schedule(
        (run.new_id)(),
        TimerKind::Alarm,
        at,
        "Alarm",
        run.context.now,
    );
    let Some(record) = record else {
        return run.crashed();
    };
    drop(book);
    let title = format!("Alarm set for {}", format_clock(record.ends_at, run));
    let mut detail = format!("In {}", format_duration(time_left(&record, run)));
    if slots["repeating"] == true {
        detail.push_str(". Once only.");
    }
    let card = run.status("success", "alarm", &title, Some(&detail));
    run.reply(card, title, 3500)
}

pub(super) fn reminder(slots: &Value, run: &Run) -> Outcome {
    if let Some(outcome) = manage(TimerKind::Reminder, slots, run) {
        return outcome;
    }
    if slots.get("problem").is_some() {
        return ask_reminder(slots, run);
    }
    set_reminder(slots, run)
}

fn ask_reminder(slots: &Value, run: &Run) -> Outcome {
    let (title, detail, mut context) = if slots["problem"] == "missing-text" {
        (
            "What should I remind you about?",
            "For example: \"remind me in 10 minutes to call mom\".",
            json!({ "awaiting": "reminder-text", "at": slots["at"] }),
        )
    } else {
        (
            "When should I remind you?",
            "Try \"in 10 minutes\", \"at 3:30 pm\" or \"tomorrow at 9am\".",
            json!({ "awaiting": "reminder-time", "text": slots["text"] }),
        )
    };
    if let Some(day) = slots.get("day") {
        context["day"] = day.clone();
    }
    run.question("bell", title, detail, context)
}

fn capitalize(text: &str) -> String {
    let mut chars = text.chars();
    match chars.next() {
        // As `charAt(0)`, which gives half of a character outside the basic plane: it stays as it is.
        Some(first) if first.len_utf16() == 1 => first.to_uppercase().chain(chars).collect(),
        _ => text.to_string(),
    }
}

/// "Call mom" is said "call mom", but "NASA launch" and "I need milk" stay as they are.
fn lower_first(text: &str) -> String {
    match text.as_bytes() {
        [first, second, ..] if first.is_ascii_uppercase() && second.is_ascii_lowercase() => {
            format!("{}{}", first.to_ascii_lowercase() as char, &text[1..])
        }
        _ => text.to_string(),
    }
}

/// What follows a leading "about " or "that ".
fn topic(text: &str) -> Option<&str> {
    ["about", "that"].iter().find_map(|word| {
        let rest = text.strip_prefix(word)?;
        rest.starts_with(char::is_whitespace)
            .then(|| rest.trim_start())
    })
}

fn set_reminder(slots: &Value, run: &Run) -> Outcome {
    let now = run.context.now as f64;
    let at = slots["at"].as_f64().unwrap_or_default();
    if at <= now {
        return warn(
            run,
            "bell",
            "That time has already passed",
            "Try a later time, or say \"tomorrow at 9am\" or \"in 10 minutes\".",
            "That time has passed; when instead?",
        );
    }
    if at - now > MAX_AHEAD_MS {
        let limit = "I can set reminders up to a year ahead.";
        return warn(run, "bell", "That's too far away", limit, limit);
    }
    let text = slots["text"].as_str().unwrap_or_default();
    let label = capitalize(topic(text).unwrap_or(text));
    let mut book = book(run);
    if let Some(refused) = run.refused_now() {
        return refused;
    }
    let record = book.schedule(
        (run.new_id)(),
        TimerKind::Reminder,
        at,
        head(&label, MAX_REMINDER_LENGTH),
        run.context.now,
    );
    let Some(record) = record else {
        return run.crashed();
    };
    drop(book);
    // "to call mom" for a task, "about the meeting" for a topic.
    let what = match topic(text) {
        Some(_) => text.to_string(),
        None => format!("to {}", lower_first(text)),
    };
    let sentence = format!("I'll remind you {} {what}", at_phrase(record.ends_at, run));
    let mut detail = format!("In {}", format_duration(time_left(&record, run)));
    if slots["repeating"] == true {
        detail.push_str(". Once only.");
    }
    let card = run.status("success", "bell", &sentence, Some(&detail));
    run.reply(card, sentence, 3000)
}
