//! Questions before what cannot be undone (`services/confirmation.ts`): the button runs the action once, within two
//! minutes, and never while read-only mode is on.

use std::sync::PoisonError;
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use super::{Machine, PowerAction, Run, SystemError, Ticket, TimerKind, notes, scheduled};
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
    /// Delete what is in the Recycle Bin.
    EmptyBin,
    /// Shut down, restart or sleep, after a countdown.
    Power(PowerAction),
}

/// Seconds between the yes and a shutdown, restart or sleep, in which Cancel, Esc or "stop" still end it.
const COUNTDOWN_SECONDS: i64 = 10;

/// What a power action is called, asked and said.
pub(super) struct PowerWords {
    pub action: &'static str,
    pub question: &'static str,
    pub label: &'static str,
    pub speech: &'static str,
    verb: &'static str,
    counting: &'static str,
    phrase: &'static str,
}

impl PowerWords {
    pub fn detail(&self) -> String {
        format!(
            "Your PC {} {COUNTDOWN_SECONDS} seconds after you confirm. You can cancel during the countdown.",
            self.verb
        )
    }
}

impl PowerAction {
    pub(super) fn words(self) -> PowerWords {
        let [action, question, label, speech, verb, counting, phrase] = match self {
            Self::Shutdown => [
                "shutdown",
                "Shut down this PC?",
                "Shut down",
                "Shut down your PC?",
                "shuts down",
                "Shutting down",
                "shut down the PC",
            ],
            Self::Restart => [
                "restart",
                "Restart this PC?",
                "Restart",
                "Restart your PC?",
                "restarts",
                "Restarting",
                "restart the PC",
            ],
            Self::Sleep => [
                "sleep",
                "Put this PC to sleep?",
                "Sleep",
                "Put your PC to sleep?",
                "goes to sleep",
                "Going to sleep",
                "put the PC to sleep",
            ],
        };
        PowerWords {
            action,
            question,
            label,
            speech,
            verb,
            counting,
            phrase,
        }
    }
}

impl Pending {
    pub(super) fn countdown_seconds(&self) -> Option<i64> {
        matches!(self, Pending::Power(_)).then_some(COUNTDOWN_SECONDS)
    }

    /// "close that app", as the failure says it.
    fn phrase(&self) -> &'static str {
        match self {
            Pending::ForceClose { .. } => "close that app",
            Pending::DeleteNote { .. } => "delete the note",
            Pending::CancelTimers { .. } => "cancel them",
            Pending::EmptyBin => "empty the Recycle Bin",
            Pending::Power(action) => action.words().phrase,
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
            Pending::EmptyBin => changed(run.platform.empty_bin()),
            Pending::Power(action) => changed(run.platform.power(*action)),
        }
    }
}

fn changed(result: Result<(), SystemError>) -> Done {
    match result {
        Ok(()) => Done::Executed(None),
        Err(error) => Done::Failed(error.message),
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
    /// The countdown card, while the countdown runs.
    counting: Option<Value>,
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
            counting: None,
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
        if let Some(card) = &entry.counting {
            return Found::Answered(json!({ "status": "countdown", "card": card }));
        }
        if entry.running.is_some() {
            return Found::Running;
        }
        entry.running = Some(ticket.clone());
        Found::Run(entry.pending.clone())
    }

    /// The countdown of `id` begins; its card is what a second yes gets.
    fn count(&mut self, id: &str, card: &Value) {
        if let Some(entry) = self.entries.iter_mut().find(|entry| entry.id == id) {
            entry.counting = Some(card.clone());
        }
    }

    /// What the countdown of `id` was for, once it is over; none when it was cancelled.
    fn counted(&mut self, id: &str) -> Option<Pending> {
        let entry = self.entries.iter_mut().find(|entry| entry.id == id)?;
        entry.counting.take().map(|_| entry.pending.clone())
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
            // What a running one has not done yet, it does not do. A countdown ends with it.
            entry.running.as_ref().is_some_and(|ticket| {
                ticket.cancel();
                entry.counting.is_none()
            })
        });
        cancelled
    }
}

/// The yes: the action runs once, outside the lock so that a stop is heard while it runs, unless the question expired,
/// read-only mode is on by now or the user stopped it. A second yes gets the same answer. `assistant:confirm`'s answer.
/// The machine's ticket is `Stops::confirmed`'s. A power action is answered with its countdown: `counted_down` does it.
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
    if let Pending::Power(action) = pending
        && !machine.ticket.ended()
        && !(machine.read_only_now)()
    {
        let words = action.words();
        let context = right_now(machine);
        let card = machine
            .run(&context, machine.read_only_now, &Value::Null)
            .card(
                "countdown",
                json!({ "confirmId": id, "action": words.action, "title": words.counting,
                    "detail": words.detail(), "startedAt": now,
                    "endsAt": now + COUNTDOWN_SECONDS * 1000 }),
            );
        lock().count(id, &card);
        return json!({ "status": "countdown", "card": card });
    }
    carry_out(id, &pending, machine)
}

/// The countdown of `id` is over: what was agreed to is done, unless it was cancelled meanwhile. The card that takes the
/// countdown's place.
pub fn counted_down(id: &str, machine: &Machine) -> Value {
    let context = right_now(machine);
    let run = machine.run(&context, machine.read_only_now, &Value::Null);
    let pending = machine
        .confirms
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .counted(id);
    let Some(pending) = pending else {
        return run.status("neutral", "stop", "Cancelled", None);
    };
    let answer = carry_out(id, &pending, machine);
    let message = answer["message"].as_str();
    match answer["status"].as_str() {
        Some("executed") if answer["card"].is_object() => answer["card"].clone(),
        Some("executed") => run.status("success", "check", "Done", None),
        Some("failed") => run.status("error", "error", "That did not work", message),
        _ => run.status("neutral", "stop", "Stopped", message),
    }
}

/// What a button's action is run with: no words of a request.
fn right_now<'a>(machine: &Machine<'a>) -> Context<'a> {
    Context {
        now: machine.now,
        zone: machine.zone,
        heard: false,
        turns: &[],
    }
}

/// Does what was agreed to and keeps the answer.
fn carry_out(id: &str, pending: &Pending, machine: &Machine) -> Value {
    let context = right_now(machine);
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
    machine
        .confirms
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .answered(id, machine.now, &answer);
    answer
}
