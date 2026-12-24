//! "show my timers" and "cancel the alarm" requests (the parsing of `productivity/scheduled.ts`).

use serde_json::{Value, json};

use super::shared::number;
use crate::commands::Found;
use crate::commands::time::find_duration;
use crate::commands::words::{match_leading_verb, reads_exactly};

/// The word for one kind of record, and its usual typos.
pub(super) struct Noun {
    exact: &'static [&'static str],
    typos: &'static [&'static str],
}

impl Noun {
    pub fn is_singular(&self, token: &str) -> bool {
        self.exact.contains(&token) || self.typos.contains(&token)
    }

    fn is_plural(&self, token: &str) -> bool {
        token.strip_suffix('s').is_some_and(|t| self.is_singular(t))
    }

    /// Whether the token is the noun, singular or plural, typos included.
    pub fn is(&self, token: &str) -> bool {
        self.is_singular(token) || self.is_plural(token)
    }

    /// Whether it was written right.
    pub fn is_exact(&self, token: &str) -> bool {
        self.exact.contains(&token)
            || token
                .strip_suffix('s')
                .is_some_and(|t| self.exact.contains(&t))
    }
}

pub(super) const TIMER: Noun = Noun {
    exact: &["timer", "countdown"],
    typos: &[
        "tiemr", "timr", "tmer", "timmer", "timre", "tmier", "timerr", "timeer", "tiimer",
    ],
};
pub(super) const ALARM: Noun = Noun {
    exact: &["alarm"],
    typos: &[
        "alram", "alarn", "alrm", "allarm", "alarmm", "alaram", "alarem", "alamr",
    ],
};
pub(super) const REMINDER: Noun = Noun {
    exact: &["reminder"],
    typos: &[
        "remindr",
        "remnder",
        "remindar",
        "reminer",
        "remider",
        "remindder",
        "reminderr",
        "reminedr",
    ],
};

pub(super) const CANCEL_VERBS: &[&str] = &[
    "cancel",
    "stop",
    "delete",
    "remove",
    "clear",
    "end",
    "kill",
    "dismiss",
    "abort",
    "discard",
    "turn off",
    "switch off",
];
const LIST_VERBS: &[&str] = &["show", "list", "view", "check", "see", "display"];
const ALL_WORDS: &[&str] = &["all", "every", "everything", "both"];
const LABEL_MARKERS: &[&str] = &["called", "named", "labeled", "labelled", "titled"];
/// Words that say nothing about which record is meant.
const SELECTOR_FILLER: &[&str] = &[
    "my",
    "the",
    "that",
    "this",
    "current",
    "last",
    "latest",
    "recent",
    "newest",
    "running",
    "active",
    "any",
    "of",
    "those",
    "these",
    "me",
    "it",
    "a",
    "an",
    "one",
    "our",
    "your",
    "next",
    "upcoming",
    "scheduled",
    "pending",
    "for",
    "to",
    "on",
    "in",
    "at",
];
const BARE_WORDS: &[&str] = &[
    "my",
    "the",
    "your",
    "our",
    "all",
    "any",
    "current",
    "running",
    "active",
    "upcoming",
    "next",
    "scheduled",
    "pending",
    "of",
    "me",
    "status",
];
const QUESTION_STARTERS: &[&str] = &[
    "what", "whats", "what's", "which", "when", "when's", "do", "does", "are", "is", "how", "any",
    "have",
];
const QUESTION_CUES: &[&str] = &[
    "my",
    "i",
    "have",
    "got",
    "there",
    "running",
    "active",
    "set",
    "scheduled",
    "pending",
    "current",
    "any",
    "next",
    "upcoming",
    "still",
];
/// Words of a question, besides its cues.
const QUESTION_WORDS: &[&str] = &[
    "what", "whats", "what's", "which", "when", "when's", "do", "does", "are", "is", "a", "an",
    "the", "your", "our", "how", "many", "for", "on", "me", "all", "of", "those", "these", "this",
    "that", "it", "at", "time", "left", "going",
];

/// Which records a cancellation means.
pub(super) enum Target {
    Latest,
    All,
    Duration(f64),
    Label(Vec<String>),
}

pub(super) enum Manage {
    List,
    Cancel(Target),
}

impl Manage {
    fn slots(&self) -> Value {
        let Manage::Cancel(target) = self else {
            return json!({ "action": "list" });
        };
        // Said aloud, cancelling them all asks first.
        let ask = matches!(target, Target::All) && reads_exactly();
        let target = match target {
            Target::Latest => json!({ "kind": "latest" }),
            Target::All => json!({ "kind": "all" }),
            Target::Duration(ms) => json!({ "kind": "duration", "ms": number(*ms) }),
            Target::Label(words) => json!({ "kind": "label", "words": words }),
        };
        let mut slots = json!({ "action": "cancel", "target": target });
        if ask {
            slots["ask"] = json!(true);
        }
        slots
    }

    /// Scores 0.9 for a list and `cancel_score` for a cancellation.
    pub fn found(&self, cancel_score: f64) -> Found {
        Found {
            score: match self {
                Manage::List => 0.9,
                Manage::Cancel(_) => cancel_score,
            },
            slots: self.slots(),
        }
    }
}

fn parse_cancel(rest: &[&str], noun: &Noun) -> Option<Manage> {
    let noun_at = rest.iter().position(|token| noun.is(token))?;
    let others: Vec<&str> = rest
        .iter()
        .enumerate()
        .filter(|&(index, _)| index != noun_at)
        .map(|(_, &token)| token)
        .collect();
    let everything = others.iter().any(|t| ALL_WORDS.contains(t)) || noun.is_plural(rest[noun_at]);
    let leftover: Vec<String> = others
        .iter()
        .filter(|t| !SELECTOR_FILLER.contains(t) && !ALL_WORDS.contains(t))
        .map(|t| t.to_string())
        .collect();
    if leftover.is_empty() {
        let target = if everything {
            Target::All
        } else {
            Target::Latest
        };
        return Some(Manage::Cancel(target));
    }
    if let Some(duration) = find_duration(&leftover, 0) {
        return Some(Manage::Cancel(Target::Duration(duration.ms)));
    }
    let words: Vec<String> = leftover
        .into_iter()
        .filter(|t| !LABEL_MARKERS.contains(&t.as_str()))
        .collect();
    Some(Manage::Cancel(if words.is_empty() {
        Target::Latest
    } else {
        Target::Label(words)
    }))
}

/// "show my timers", "what alarms do I have", "my reminders" (list) and "cancel the timer" (cancel) for one noun.
pub(super) fn parse_manage(text: &str, noun: &Noun, cancel_verbs: &[&str]) -> Option<Manage> {
    let tokens: Vec<&str> = text.split(' ').collect();
    if !tokens.iter().any(|t| noun.is(t)) {
        return None;
    }
    if let Some(cancel) = match_leading_verb(text, cancel_verbs) {
        let rest: Vec<&str> = cancel.rest.split(' ').filter(|t| !t.is_empty()).collect();
        return parse_cancel(&rest, noun);
    }
    if match_leading_verb(text, LIST_VERBS).is_some()
        || tokens.iter().all(|t| BARE_WORDS.contains(t) || noun.is(t))
    {
        return Some(Manage::List);
    }
    let question = tokens
        .first()
        .is_some_and(|t| QUESTION_STARTERS.contains(t))
        && tokens
            .iter()
            .all(|t| QUESTION_CUES.contains(t) || QUESTION_WORDS.contains(t) || noun.is(t))
        && tokens.iter().any(|t| QUESTION_CUES.contains(t));
    question.then_some(Manage::List)
}
