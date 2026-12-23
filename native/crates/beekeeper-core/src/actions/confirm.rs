//! Questions before what cannot be undone (`services/confirmation.ts`): the button runs the action once, within two
//! minutes, and never while read-only mode is on.

use serde_json::{Value, json};

use super::{Platform, SystemError};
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

    fn run(&self, platform: &dyn Platform) -> Result<(), String> {
        match self {
            Pending::ForceClose { name, targets } => {
                let ended: Vec<&RunningProcess> = targets
                    .iter()
                    .filter(|target| may_end(&target.name))
                    .collect();
                if ended.is_empty() {
                    return Err(format!(
                        "{name} is part of the system, so it can't be force closed."
                    ));
                }
                let failed: Vec<&str> = ended
                    .into_iter()
                    .filter_map(|target| {
                        let result: Result<(), SystemError> = platform.end_process(target);
                        result.err().map(|_| target.name.as_str())
                    })
                    .collect();
                if failed.is_empty() {
                    Ok(())
                } else {
                    Err(format!("The system would not end {}.", failed.join(", ")))
                }
            }
        }
    }
}

struct Entry {
    id: String,
    expires: i64,
    pending: Pending,
    /// The answer that the button got, and when.
    done: Option<(i64, Value)>,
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
            done: None,
        });
    }

    fn drop_stale(&mut self, now: i64) {
        self.entries.retain(|entry| match &entry.done {
            Some((at, _)) => now - at < KEPT_MS,
            None => now < entry.expires,
        });
    }

    /// The yes: the action runs, unless the question expired or read-only mode is on by now. `assistant:confirm`'s
    /// answer.
    pub fn confirm(
        &mut self,
        id: &str,
        now: i64,
        read_only: &dyn Fn() -> bool,
        platform: &dyn Platform,
    ) -> Value {
        self.drop_stale(now);
        let Some(entry) = self.entries.iter_mut().find(|entry| entry.id == id) else {
            return json!({ "status": "unknown" });
        };
        if let Some((_, answer)) = &entry.done {
            return answer.clone();
        }
        let result = if read_only() {
            Err(READ_ONLY.to_string())
        } else {
            entry.pending.run(platform)
        };
        let answer = match result {
            Ok(()) => json!({ "status": "executed" }),
            Err(reason) => json!({
                "status": "failed",
                "message": format!("I couldn't {}. {reason}", entry.pending.phrase()),
            }),
        };
        entry.done = Some((now, answer.clone()));
        answer
    }

    /// Drops the question `id`, or all of them; how many that was.
    pub fn cancel(&mut self, id: Option<&str>) -> usize {
        let before = self.entries.len();
        self.entries
            .retain(|entry| entry.done.is_some() || id.is_some_and(|id| entry.id != id));
        before - self.entries.len()
    }
}
