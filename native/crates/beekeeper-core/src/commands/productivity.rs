//! Timers, alarms, reminders and notes (`src/main/commands/productivity`).

mod alarm;
mod notes;
mod reminder;
mod routines;
mod scheduled;
mod shared;
mod steps;
mod timer;

use super::Matcher;

pub const MATCHERS: &[(&str, Matcher)] = &[
    ("timer", timer::match_timer),
    ("reminder", reminder::match_reminder),
    ("alarm", alarm::match_alarm),
    ("notes", notes::match_notes),
    // A guard: the app reads "show my meeting notes" as this tools command, which outscores the notes.
    ("routines", routines::match_routines),
];
