//! "Repeat that" and "what are you doing?" (`src/main/commands/assistant/repeat.ts`, `taskStatus.ts`).

use std::sync::LazyLock;

use serde_json::json;

use super::web::js::{self, Regex, patterns};
use super::{Context, Found, Input, Matcher, words};

pub const MATCHERS: &[(&str, Matcher)] = &[("repeat", repeat), ("task-status", task_status)];

static REPEAT: LazyLock<[Regex; 4]> = LazyLock::new(|| {
    [
        r"^(?:repeat|say|read)\s+(?:that|it|this)(?:\s+(?:again|back|out|out\s+loud|aloud|to\s+me))?$",
        r"^(?:can\s+you\s+|could\s+you\s+|please\s+)?(?:repeat|say)\s+(?:that|it)\s+again$",
        r"^what\s+did\s+you\s+(?:just\s+)?say$",
        r"^(?:pardon|come\s+again)$",
    ]
    .map(js::regex)
});

const REPEAT_PHRASES: [&str; 4] = [
    "repeat that",
    "say that again",
    "read that again",
    "what did you say",
];

patterns! {
    // Only these, whole: a phrase that only contains one of them ("status of my order") is a question for a model.
    ASKS_STATUS = r"^(?:what are you doing|what are you up to|how is it going|how's it going|status|what is the status|what's the status|are you done|are you finished|is it done|how far along are you|progress)(?: now)?$";
}

fn found(score: f64) -> Found {
    Found {
        score,
        slots: json!({}),
    }
}

fn repeat(input: &Input, _: &Context) -> Option<Found> {
    if REPEAT.iter().any(|pattern| js::test(pattern, &input.text)) {
        return Some(found(0.92));
    }
    words::match_phrase(&input.text, &REPEAT_PHRASES).map(|_| found(0.8))
}

fn task_status(input: &Input, _: &Context) -> Option<Found> {
    js::test(&ASKS_STATUS, &input.text).then(|| found(0.95))
}
