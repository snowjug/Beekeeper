//! Questions before what cannot be undone (`services/confirmation.ts`): the button runs the action once, within two
//! minutes, and never while read-only mode is on.

use std::sync::PoisonError;
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use super::{Machine, Run, Ticket, TimerKind, notes, scheduled};
use crate::commands::Context;
use crate::processes::{RunningProcess, may_end};

const TTL_MS: i64 = 120_000;
/// An answer is remembered this long, so that a second click gets the same one.
const KEPT_MS: i64 = 30_000;
const READ_ONLY: &str =
    "Read-only mode is on, so nothing was changed. You can turn it off in Settings > Guardian.";

/// What waits for a yes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Pending {
    /// End programs that did not close when asked.
    ForceClose {
        name: String,
        targets: Vec<RunningProcess>,
    },
    /// The note that was the newest when it was asked.
    DeleteNote { id: String },
    /// The timers, alarms or reminders that ran when it was asked: one set later stays.
    CancelTimers { kind: TimerKind, ids: Vec<String> },
}

impl Pending {
    /// "close that app", as the failure says it.
    fn phrase(&self) -> &'static str {
        match self {
            Pending::ForceClose { .. } => "close that app",
            Pending::DeleteNote { .. } => "delete the note",
            Pending::CancelTimers { .. } => "cancel them",
        }
    }

    fn stopped(&self) -> &'static str {
        match self {
            Pending::ForceClose { .. } => "Nothing more was closed.",
            _ => "Nothing was changed.",
        }
    }

    /// What it comes to, unless the ticket ends it first: it looks before each change.
    fn run(&self, run: &Run) -> Done {
        match self {
            Pending::ForceClose { name, targets } => force_close(name, targets, run),
            Pending::DeleteNote { id } => notes::delete_asked(id, run),
            Pending::CancelTimers { kind, ids } => scheduled::cancel_asked(*kind, ids, run),
        }
    }
}

fn force_close(name: &str, targets: &[RunningProcess], run: &Run) -> Done {
    let ended: Vec<&RunningProcess> = targets
        .iter()
        .filter(|target| may_end(&target.name))
        .collect();
    if ended.is_empty() {
        return Done::Failed(format!(
            "{name} is part of the system, so it can't be force closed."
        ));
    }
    let mut failed: Vec<&str> = Vec::new();
    for target in ended {
        if run.ticket.ended() {
            return Done::Stopped;
        }
        // Read-only mode may be switched on while programs are ended: no more are then.
        if (run.read_only)() {
            return Done::Failed("Read-only mode is on, so nothing more was closed.".to_string());
        }
        if run.platform.end_process(target).is_err() {
            failed.push(&target.name);
        }
    }
    if failed.is_empty() {
        Done::Executed(None)
    } else {
        Done::Failed(format!("The system would not end {}.", failed.join(", ")))
    }
}

pub(super) enum Done {
    /// The card that takes the question's place, instead of "Done".
    Executed(Option<Value>),
    Failed(String),
    Stopped,
}

impl Run<'_> {
    /// Asked again for a yes once what it changes is held, right before the change: it may have waited for it while the
    /// user pressed Esc or switched read-only mode on.
    pub(super) fn refused_yes(&self) -> Option<Done> {
        if self.ticket.ended() {
            return Some(Done::Stopped);
        }
        (self.read_only)().then(|| Done::Failed(READ_ONLY.to_string()))
    }
}

struct Entry {
    id: String,
    expires: i64,
    pending: Pending,
    /// The ticket it is being run with: no stop or new question drops it until it is answered.
    running: Option<Ticket>,
    /// The answer that the button got, and when.
    done: Option<(i64, Value)>,
}

/// What a yes finds.
enum Found {
    Unknown,
    Answered(Value),
    Running,
    Run(Pending),
}

#[derive(Default)]
pub struct Confirmations {
    entries: Vec<Entry>,
}

impl Confirmations {
    pub fn ask(&mut self, id: String, now: i64, pending: Pending) {
        self.drop_stale(now);
        self.entries.push(Entry {
            id,
            expires: now + TTL_MS,
            pending,
            running: None,
            done: None,
        });
    }

    fn drop_stale(&mut self, now: i64) {
        self.entries.retain(|entry| match &entry.done {
            Some((at, _)) => now - at < KEPT_MS,
            None => entry.running.is_some() || now < entry.expires,
        });
    }

    fn take(&mut self, id: &str, now: i64, ticket: &Ticket) -> Found {
        self.drop_stale(now);
        let Some(entry) = self.entries.iter_mut().find(|entry| entry.id == id) else {
            return Found::Unknown;
        };
        if let Some((_, answer)) = &entry.done {
            return Found::Answered(answer.clone());
        }
        if entry.running.is_some() {
            return Found::Running;
        }
        entry.running = Some(ticket.clone());
        Found::Run(entry.pending.clone())
    }

    fn answered(&mut self, id: &str, now: i64, answer: &Value) {
        if let Some(entry) = self.entries.iter_mut().find(|entry| entry.id == id) {
            entry.running = None;
            entry.done = Some((now, answer.clone()));
        }
    }

    /// Drops the question `id`, or all of them, and ends the run of one that is being run; how many that was.
    pub fn cancel(&mut self, id: Option<&str>) -> usize {
        let mut cancelled = 0;
        self.entries.retain(|entry| {
            if entry.done.is_some() || id.is_some_and(|id| entry.id != id) {
                return true;
            }
            cancelled += 1;
            // What a running one has not done yet, it does not do.
            entry.running.as_ref().is_some_and(|ticket| {
                ticket.cancel();
                true
            })
        });
        cancelled
    }
}

/// The yes: the action runs once, outside the lock so that a stop is heard while it runs, unless the question expired,
/// read-only mode is on by now or the user stopped it. A second yes gets the same answer. `assistant:confirm`'s answer.
/// The machine's ticket is `Stops::confirmed`'s.
pub fn confirm(id: &str, machine: &Machine) -> Value {
    let lock = || {
        machine
            .confirms
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    };
    let now = machine.now;
    let started = Instant::now();
    let pending = loop {
        let found = lock().take(id, now, machine.ticket);
        match found {
            Found::Unknown => return json!({ "status": "unknown" }),
            Found::Answered(answer) => return answer,
            Found::Run(pending) => break pending,
            Found::Running if started.elapsed() < Duration::from_secs(30) => {
                std::thread::sleep(Duration::from_millis(50));
            }
            Found::Running => return json!({ "status": "unknown" }),
        }
    };
    let context = Context {
        now,
        zone: machine.zone,
        heard: false,
        turns: &[],
    };
    let run = machine.run(&context, machine.read_only_now, &Value::Null);
    let before = machine.revisions();
    let done = if machine.ticket.ended() {
        Done::Stopped
    } else if (machine.read_only_now)() {
        Done::Failed(READ_ONLY.to_string())
    } else {
        pending.run(&run)
    };
    let answer = match done {
        Done::Executed(card) => {
            let card = if machine.keep(before) {
                card
            } else {
                Some(run.not_saved_card())
            };
            match card {
                Some(card) => json!({ "status": "executed", "card": card }),
                None => json!({ "status": "executed" }),
            }
        }
        Done::Failed(reason) => json!({
            "status": "failed",
            "message": format!("I couldn't {}. {reason}", pending.phrase()),
        }),
        Done::Stopped => json!({ "status": "stopped", "message": pending.stopped() }),
    };
    lock().answered(id, now, &answer);
    answer
}
