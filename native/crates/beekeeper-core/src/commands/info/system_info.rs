//! The system information command (`info/system-info.ts`).

use serde_json::json;

use super::battery::APOSTROPHE;
use crate::commands::web::js::{self, patterns};
use crate::commands::{Context, Found, Input, words};

const OVERVIEW_PHRASES: [&str; 25] = [
    "system info",
    "system information",
    "system status",
    "system stats",
    "system specs",
    "system details",
    "system overview",
    "pc info",
    "pc information",
    "pc status",
    "pc specs",
    "pc stats",
    "pc details",
    "computer info",
    "computer information",
    "computer specs",
    "computer status",
    "laptop info",
    "laptop specs",
    "hardware info",
    "about this pc",
    "about my pc",
    "about this computer",
    "my specs",
    "specs",
];
const VOCABULARY: [&str; 5] = ["memory", "storage", "processor", "uptime", "usage"];
const FOCUS_KEYWORDS: [(&str, &[&str]); 4] = [
    ("ram", &["ram", "memory"]),
    ("cpu", &["cpu", "processor"]),
    ("disk", &["disk", "storage", "drive", "ssd", "hdd"]),
    ("uptime", &["uptime"]),
];
/// The words a question may hold besides those of a focus.
const OTHER_WORDS: &[&str] = &[
    "what",
    "how",
    "much",
    "many",
    "is",
    "are",
    "my",
    "the",
    "this",
    "do",
    "does",
    "i",
    "have",
    "left",
    "free",
    "available",
    "usage",
    "used",
    "using",
    "of",
    "current",
    "show",
    "tell",
    "me",
    "give",
    "get",
    "check",
    "total",
    "installed",
    "size",
    "space",
    "in",
    "use",
    "there",
    "it",
    "pc",
    "computer",
    "laptop",
    "machine",
    "system",
    "load",
    "doing",
    "and",
];

patterns! {
    REQUEST_PREFIX = r"^(?:(?:show|tell|give|get|check|display|pull up)\s+)*(?:me\s+)?(?:what(?:'s| is| are)?\s+)?(?:the\s+|my\s+)?";
    UPTIME_PHRASE = r"^how long (?:has|have|is|was) (?:my |the |this )?(?:pc|computer|laptop|machine|system|windows)? ?(?:been )?(?:on|up|running|powered on|turned on|awake)$";
}

pub(super) fn system_info(input: &Input, _: &Context) -> Option<Found> {
    let found = |focus: &str, corrected: bool| {
        Some(Found {
            score: if corrected { 0.85 } else { 0.95 },
            slots: json!({ "focus": focus }),
        })
    };
    let request = js::replace_first(&REQUEST_PREFIX, &input.text, "");
    if let Some(overview) = words::match_phrase(&request, &OVERVIEW_PHRASES) {
        return found("overview", overview != request);
    }
    let spaced = APOSTROPHE.replace_all(&input.text, "$1");
    if js::test(&UPTIME_PHRASE, &spaced) {
        return found("uptime", false);
    }
    let tokens: Vec<String> = spaced.split(' ').map(str::to_string).collect();
    let (tokens, corrected) = words::correct_tokens(&tokens, &VOCABULARY, |_, _| true);
    let allowed = |token: &str| {
        OTHER_WORDS.contains(&token)
            || FOCUS_KEYWORDS
                .iter()
                .any(|(_, words)| words.contains(&token))
    };
    if !tokens.iter().all(|token| allowed(token)) {
        return None;
    }
    let mut focuses = FOCUS_KEYWORDS
        .iter()
        .filter(|(_, words)| tokens.iter().any(|token| words.contains(&token.as_str())));
    let &(first, _) = focuses.next()?;
    let focus = if focuses.next().is_some() {
        "overview"
    } else {
        first
    };
    found(focus, corrected)
}
