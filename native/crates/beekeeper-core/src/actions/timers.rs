//! The timers, alarms and reminders (`services/timers.ts`) without its clock and its file: the app wakes at
//! `next_due`, takes what `fire_due` gives and writes what `unsaved` gives.

use std::cmp::Ordering;

use serde_json::{Value, json};

use super::store::{self, Revisions, number};
use super::web::head;
use crate::text::js_trim;

/// How long fired records stay, so that a finished timer card can still be shown.
const DONE_RETENTION_MS: i64 = 60 * 60 * 1000;
const MAX_LABEL_LENGTH: usize = 200;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TimerKind {
    Timer,
    Alarm,
    Reminder,
}

impl TimerKind {
    /// The app's `type` of a record.
    pub fn name(self) -> &'static str {
        match self {
            Self::Timer => "timer",
            Self::Alarm => "alarm",
            Self::Reminder => "reminder",
        }
    }

    fn default_label(self) -> &'static str {
        match self {
            Self::Timer => "Timer",
            Self::Alarm => "Alarm",
            Self::Reminder => "Reminder",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct TimerRecord {
    pub id: String,
    pub kind: TimerKind,
    pub label: String,
    pub duration_ms: f64,
    /// Milliseconds since the epoch, as `ends_at` and `fired_at`.
    pub started_at: f64,
    pub ends_at: f64,
    /// It has fired (the app's state "done"); otherwise it is running.
    pub done: bool,
    pub fired_at: Option<f64>,
}

impl TimerRecord {
    /// The app's `TimerRecord`, as the pages read it (`assistant:timers`, `assistant:timerFired`).
    pub fn to_json(&self) -> Value {
        json!({
            "id": self.id,
            "type": self.kind.name(),
            "label": self.label,
            "durationMs": number(self.duration_ms),
            "startedAt": number(self.started_at),
            "endsAt": number(self.ends_at),
            "state": if self.done { "done" } else { "running" },
        })
    }

    /// `toStoredTimer`: None for a damaged entry.
    fn read(entry: &Value) -> Option<Self> {
        let text = |name: &str| entry[name].as_str();
        let time = |name: &str| entry[name].as_f64();
        Some(Self {
            id: text("id").filter(|id| !id.is_empty())?.to_string(),
            kind: [TimerKind::Timer, TimerKind::Alarm, TimerKind::Reminder]
                .into_iter()
                .find(|kind| text("type") == Some(kind.name()))?,
            label: text("label")?.to_string(),
            duration_ms: time("durationMs")?,
            started_at: time("startedAt")?,
            ends_at: time("endsAt")?,
            done: match text("state")? {
                "running" => false,
                "done" => true,
                _ => return None,
            },
            fired_at: time("firedAt"),
        })
    }
}

/// A record that has just fired.
#[derive(Debug, Clone, PartialEq)]
pub struct Fired {
    pub record: TimerRecord,
    /// It came due while nothing watched it: the app was not running, or the PC slept.
    pub missed: bool,
}

/// The soonest first.
fn by_due(a: &TimerRecord, b: &TimerRecord) -> Ordering {
    a.ends_at
        .total_cmp(&b.ends_at)
        .then(a.started_at.total_cmp(&b.started_at))
}

#[derive(Debug, Default)]
pub struct TimerBook {
    records: Vec<TimerRecord>,
    /// What was due by then was missed.
    watching_since: i64,
    revisions: Revisions,
    unreadable: bool,
}

impl TimerBook {
    /// The book of the app's `timers.json`, watched from `now`. An error: the text is not such a file (the app puts it
    /// aside and starts with an empty book).
    pub fn load(text: &str, now: i64) -> Result<Self, String> {
        let records = store::read(text, "records")?;
        Ok(Self {
            records: records.iter().filter_map(TimerRecord::read).collect(),
            watching_since: now,
            ..Self::default()
        })
    }

    /// For a file that is there and cannot be read (another program has it): nothing is changed or written, and the
    /// commands say why.
    pub fn unreadable() -> Self {
        Self {
            unreadable: true,
            ..Self::default()
        }
    }

    pub fn readable(&self) -> bool {
        !self.unreadable
    }

    /// The text of the file.
    pub fn dump(&self) -> String {
        let records = self.records.iter().map(|record| {
            let mut entry = record.to_json();
            if let Some(fired_at) = record.fired_at {
                entry["firedAt"] = number(fired_at);
            }
            entry
        });
        store::write("records", records.collect())
    }

    /// Goes up at every change.
    pub fn revision(&self) -> u64 {
        self.revisions.current()
    }

    /// The file to write and its revision, when something changed since `saved`.
    pub fn unsaved(&self) -> Option<(u64, String)> {
        self.revisions
            .pending()
            .map(|revision| (revision, self.dump()))
    }

    /// That revision is on the disk now.
    pub fn saved(&mut self, revision: u64) {
        self.revisions.saved(revision);
    }

    /// The app's `start()`, for the launch and for when the PC wakes or is unlocked: what came due meanwhile fires as
    /// missed.
    pub fn start(&mut self, now: i64) -> Vec<Fired> {
        self.watching_since = now;
        self.fire_due(now)
    }

    /// When to call `fire_due` next: the earliest end of a running record.
    pub fn next_due(&self) -> Option<i64> {
        self.records
            .iter()
            .filter(|record| !record.done)
            .map(|record| record.ends_at.ceil() as i64)
            .min()
    }

    /// Fires the running records that are due at `now`, the soonest first.
    pub fn fire_due(&mut self, now: i64) -> Vec<Fired> {
        self.prune(now);
        let mut fired = Vec::new();
        for record in &mut self.records {
            if !record.done && record.ends_at <= now as f64 {
                record.done = true;
                record.fired_at = Some(now as f64);
                fired.push(Fired {
                    missed: record.ends_at <= self.watching_since as f64,
                    record: record.clone(),
                });
            }
        }
        if !fired.is_empty() {
            self.revisions.changed();
        }
        fired.sort_by(|a, b| by_due(&a.record, &b.record));
        fired
    }

    /// The running records, the soonest first.
    pub fn list(&mut self, now: i64) -> Vec<TimerRecord> {
        self.prune(now);
        let mut running: Vec<TimerRecord> = self
            .records
            .iter()
            .filter(|record| !record.done)
            .cloned()
            .collect();
        running.sort_by(by_due);
        running
    }

    /// A countdown of `duration_ms`. None for a length that is not positive, or an unreadable book.
    pub fn start_timer(
        &mut self,
        id: String,
        duration_ms: f64,
        label: Option<&str>,
        now: i64,
    ) -> Option<TimerRecord> {
        if !(duration_ms.is_finite() && duration_ms > 0.0) {
            return None;
        }
        let ends_at = now as f64 + duration_ms;
        self.add(
            id,
            TimerKind::Timer,
            label.unwrap_or_default(),
            now,
            ends_at,
        )
    }

    /// An alarm or a reminder at `at`. None for an unreadable book.
    pub fn schedule(
        &mut self,
        id: String,
        kind: TimerKind,
        at: f64,
        label: &str,
        now: i64,
    ) -> Option<TimerRecord> {
        if !at.is_finite() {
            return None;
        }
        self.add(id, kind, label, now, at)
    }

    /// Removes a running record; false when there is none.
    pub fn cancel(&mut self, id: &str) -> bool {
        if !self
            .records
            .iter()
            .any(|record| record.id == id && !record.done)
        {
            return false;
        }
        self.records.retain(|record| record.id != id);
        self.revisions.changed();
        true
    }

    fn add(
        &mut self,
        id: String,
        kind: TimerKind,
        label: &str,
        now: i64,
        ends_at: f64,
    ) -> Option<TimerRecord> {
        if self.unreadable {
            return None;
        }
        let label = head(js_trim(label), MAX_LABEL_LENGTH);
        let record = TimerRecord {
            id,
            kind,
            label: if label.is_empty() {
                kind.default_label()
            } else {
                label
            }
            .to_string(),
            duration_ms: (ends_at - now as f64).max(0.0),
            started_at: now as f64,
            ends_at,
            done: false,
            fired_at: None,
        };
        self.records.push(record.clone());
        self.revisions.changed();
        Some(record)
    }

    /// Drops the records that fired more than an hour ago.
    fn prune(&mut self, now: i64) {
        let cutoff = (now - DONE_RETENTION_MS) as f64;
        let before = self.records.len();
        self.records
            .retain(|record| !(record.done && record.fired_at.unwrap_or(record.ends_at) < cutoff));
        if self.records.len() != before {
            self.revisions.changed();
        }
    }
}
