//! The battery command (`info/battery.ts`).

use std::sync::LazyLock;

use fancy_regex::Regex;
use serde_json::json;

use crate::commands::{Context, Found, Input, words};

const VOCABULARY: [&str; 4] = ["battery", "batteries", "charging", "percentage"];
const KEYWORDS: [&str; 4] = ["battery", "batteries", "charging", "plugged"];
/// "how much charge is left" has no "battery" in it.
const CHARGE_WORDS: [&str; 3] = ["charge", "power", "juice"];
const CHARGE_CONTEXT: [&str; 3] = ["left", "remaining", "much"];
/// The words a question may hold besides those above.
const OTHER_WORDS: &[&str] = &[
    "what",
    "how",
    "is",
    "are",
    "am",
    "my",
    "the",
    "a",
    "laptop",
    "pc",
    "computer",
    "device",
    "machine",
    "do",
    "i",
    "have",
    "level",
    "status",
    "percentage",
    "percent",
    "life",
    "health",
    "state",
    "show",
    "check",
    "tell",
    "me",
    "give",
    "get",
    "current",
    "of",
    "it",
    "still",
    "now",
    "in",
    "on",
    "at",
    "low",
    "full",
    "charged",
    "doing",
    "info",
];

/// "what's" is "what" (with the ASCII word boundaries of JavaScript).
pub(super) static APOSTROPHE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?<![A-Za-z0-9_])(what|how|it)'?s(?![A-Za-z0-9_])")
        .expect("a pattern of the battery command")
});

fn allowed(word: &str) -> bool {
    [&KEYWORDS[..], &CHARGE_WORDS, &CHARGE_CONTEXT, OTHER_WORDS]
        .iter()
        .any(|set| set.contains(&word))
}

pub(super) fn battery(input: &Input, _: &Context) -> Option<Found> {
    let spaced = APOSTROPHE.replace_all(&input.text, "$1");
    let tokens: Vec<String> = spaced.split(' ').map(str::to_string).collect();
    let (tokens, corrected) = words::correct_tokens(&tokens, &VOCABULARY, |_, _| true);
    if !tokens.iter().all(|token| allowed(token)) {
        return None;
    }
    let any_of = |set: &[&str]| tokens.iter().any(|token| set.contains(&token.as_str()));
    let asks_charge = any_of(&CHARGE_WORDS) && any_of(&CHARGE_CONTEXT);
    if !any_of(&KEYWORDS) && !asks_charge {
        return None;
    }
    let focus = if any_of(&["charging", "plugged"]) {
        "charging"
    } else {
        "level"
    };
    Some(Found {
        score: if corrected { 0.85 } else { 0.95 },
        slots: json!({ "focus": focus }),
    })
}
