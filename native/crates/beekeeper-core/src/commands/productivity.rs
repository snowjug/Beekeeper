//! Timers, alarms, reminders, notes and "copy that" (`src/main/commands/productivity`).

mod alarm;
mod copy_that;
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
    ("copy-that", copy_that::copy_that),
    // A guard: the app reads "show my meeting notes" as this tools command, which outscores the notes.
    ("routines", routines::match_routines),
];
