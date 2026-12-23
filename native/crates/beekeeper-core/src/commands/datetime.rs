//! The time, the date or the day, here or in a named place (`src/main/commands/info/datetime.ts`).

use std::sync::LazyLock;

use fancy_regex::Regex;
use serde_json::{Value, json};

use super::time::{is_match, regex};
use super::words::correct_tokens;
use super::{Context, Found, Input};

const LEAD: &str = r"(?:(?:what's|what is|what|whats|which|tell me|show me|give me|let me know|do you know|do you have|have you got|got|can i get|can i have)\s+)*";
const IS_IT: &str = r"(?:\s+(?:is it|it is|is today|is it today))?";
const NOW: &str = r"(?:\s+(?:now|today|currently))*";
const PLACE: &str = r"(?:\s+in\s+(?<place>[a-z][a-z .,'-]*))?";

static PATTERNS: LazyLock<[(&str, Regex); 4]> = LazyLock::new(|| {
    let pattern = |subject: &str| regex(&format!("^{LEAD}{subject}{IS_IT}{NOW}{PLACE}$"));
    [
        (
            "time",
            pattern(r"(?:the\s+)?(?:(?:current|local|exact)\s+)?time"),
        ),
        (
            "date",
            pattern(r"(?:the\s+)?(?:(?:current|today'?s)\s+)?date"),
        ),
        (
            "day",
            pattern(r"(?:the\s+)?(?:current\s+)?day(?:\s+of\s+the\s+week)?"),
        ),
        ("day", regex(r"^(?:what's|what is|whats)\s+today$")),
    ]
});

/// Words a typo may be repaired into, before the place only.
const VOCABULARY: &[&str] = &[
    "time", "date", "what", "what's", "whats", "tell", "current", "today", "which",
];
/// "what time is it in a minute" asks about time, not about a place.
static NOT_A_PLACE: LazyLock<Regex> = LazyLock::new(|| {
    regex(
        r"^(?:an?|the|this|next|one|two|[0-9]+)\s+(?:morning|afternoon|evening|night|seconds?|minutes?|hours?|days?|weeks?|months?|years?|while|bit|moment)$",
    )
});

pub(super) fn match_datetime(input: &Input, _context: &Context) -> Option<Found> {
    let tokens: Vec<String> = input.text.split(' ').map(str::to_string).collect();
    let marker = tokens.iter().position(|t| t == "in");
    let (fixed, corrected) = correct_tokens(&tokens, VOCABULARY, |index, _| {
        marker.is_none_or(|marker| index < marker)
    });
    // A single repaired word ("tiem") is too weak to act on.
    if corrected && input.tokens.len() < 2 {
        return None;
    }
    let candidate = fixed.join(" ");

    let (focus, captures) = PATTERNS
        .iter()
        .find_map(|(focus, pattern)| Some((*focus, pattern.captures(&candidate).ok()??)))?;
    let place = captures
        .name("place")
        .map(|m| m.as_str().trim().trim_end_matches([' ', ',']));
    let mut slots = json!({ "focus": focus });
    if let Some(place) = place {
        if is_match(&NOT_A_PLACE, place) {
            return None;
        }
        slots["place"] = Value::from(place);
    }
    Some(Found {
        score: if corrected { 0.8 } else { 0.95 },
        slots,
    })
}
