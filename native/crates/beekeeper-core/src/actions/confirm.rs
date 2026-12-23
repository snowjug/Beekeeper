//! Questions before what cannot be undone (`services/confirmation.ts`): the button runs the action once, within two
//! minutes, and never while read-only mode is on.

use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use super::{Platform, SystemError, Ticket};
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
}

impl Pending {
    /// "close that app", as the failure says it.
    fn phrase(&self) -> &'static str {
        match self {
            Pending::ForceClose { .. } => "close that app",
        }
    }

    /// What it comes to, unless the ticket ends it first: it looks before each program.
    fn run(&self, platform: &dyn Platform, ticket: &Ticket) -> Done {
        match self {
            Pending::ForceClose { name, targets } => {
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
                    if ticket.ended() {
                        return Done::Stopped;
                    }
                    let result: Result<(), SystemError> = platform.end_process(target);
                    if result.is_err() {
                        failed.push(&target.name);
                    }
                }
                if failed.is_empty() {
                    Done::Executed
                } else {
                    Done::Failed(format!("The system would not end {}.", failed.join(", ")))
                }
            }
        }
    }
}

enum Done {
    Executed,
    Failed(String),
    Stopped,
}

struct Entry {
    id: String,
    expires: i64,
    pending: Pending,
    /// It is being run: no stop or new question drops it until it is answered.
    running: bool,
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
            running: false,
            done: None,
        });
    }

    fn drop_stale(&mut self, now: i64) {
        self.entries.retain(|entry| match &entry.done {
            Some((at, _)) => now - at < KEPT_MS,
            None => entry.running || now < entry.expires,
        });
    }

    fn take(&mut self, id: &str, now: i64) -> Found {
        self.drop_stale(now);
        let Some(entry) = self.entries.iter_mut().find(|entry| entry.id == id) else {
            return Found::Unknown;
        };
        if let Some((_, answer)) = &entry.done {
            return Found::Answered(answer.clone());
        }
        if entry.running {
            return Found::Running;
        }
        entry.running = true;
        Found::Run(entry.pending.clone())
    }

    fn answered(&mut self, id: &str, now: i64, answer: &Value) {
        if let Some(entry) = self.entries.iter_mut().find(|entry| entry.id == id) {
            entry.running = false;
            entry.done = Some((now, answer.clone()));
        }
    }

    /// Drops the question `id`, or all of them; how many that was. One that is being run is ended by its ticket.
    pub fn cancel(&mut self, id: Option<&str>) -> usize {
        let before = self.entries.len();
        self.entries.retain(|entry| {
            entry.done.is_some() || entry.running || id.is_some_and(|id| entry.id != id)
        });
        before - self.entries.len()
    }
}

/// The yes: the action runs once, outside the lock so that a stop is heard while it runs, unless the question expired,
/// read-only mode is on by now or the user stopped it. A second yes gets the same answer. `assistant:confirm`'s answer.
pub fn confirm(
    confirms: &Mutex<Confirmations>,
    id: &str,
    now: i64,
    read_only: &dyn Fn() -> bool,
    ticket: &Ticket,
    platform: &dyn Platform,
) -> Value {
    let lock = || confirms.lock().unwrap_or_else(PoisonError::into_inner);
    let started = Instant::now();
    let pending = loop {
        let found = lock().take(id, now);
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
    let done = if ticket.ended() {
        Done::Stopped
    } else if read_only() {
        Done::Failed(READ_ONLY.to_string())
    } else {
        pending.run(platform, ticket)
    };
    let answer = match done {
        Done::Executed => json!({ "status": "executed" }),
        Done::Failed(reason) => json!({
            "status": "failed",
            "message": format!("I couldn't {}. {reason}", pending.phrase()),
        }),
        Done::Stopped => json!({ "status": "stopped", "message": "Nothing more was closed." }),
    };
    lock().answered(id, now, &answer);
    answer
}
