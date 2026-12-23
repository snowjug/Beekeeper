//! Volume, brightness, the screenshot and the other switches of the PC (`src/main/commands/system-control`), and "stop"
//! (`assistant/stop.ts` with `shared/assistant/stopWords.ts`).

mod guards;
mod levels;

use std::sync::LazyLock;

use fancy_regex::Regex;
use serde_json::{Value, json};

use super::{Context, Found, Input, Matcher, words};

pub const MATCHERS: &[(&str, Matcher)] = &[
    ("volume", levels::volume),
    ("brightness", levels::brightness),
    ("screenshot", screenshot),
    ("lock", lock),
    ("stop", stop),
    // Guards: "volume setting" is a settings page, and "scan my screen" (near "snap my screen") is Circle to Search.
    ("settings-pages", guards::settings_pages),
    ("circle-to-search", guards::circle_to_search),
];

fn regex(pattern: &str) -> Regex {
    Regex::new(pattern).expect("a pattern of the system commands")
}

fn matches(pattern: &Regex, text: &str) -> bool {
    pattern.is_match(text).unwrap_or(false)
}

fn found(score: f64, slots: Value) -> Found {
    Found { score, slots }
}

/// "take a screenshot", "screen capture of my screen", "screenshot this".
static NOUN_FORM: LazyLock<Regex> = LazyLock::new(|| {
    regex(
        r"^(?:(?:take|grab|capture|make|snap|get|do|create|shoot)\s+(?:me\s+)?(?:a\s+|an\s+|the\s+|my\s+)?)?(?:screen\s?shots?|screen\s?captures?|screen\s?grabs?|screen\s?snaps?)(?:\s+(?:of\s+)?(?:(?:the|my|this)\s+)?(?:(?:whole\s+|entire\s+|full\s+)?(?:screen|display|monitor|desktop)|window|page|app)|\s+(?:of\s+)?this)?$",
    )
});
/// "capture the screen", "take a picture of the display", "capture this window".
static VERB_FORM: LazyLock<Regex> = LazyLock::new(|| {
    regex(
        r"^(?:capture|snap|grab|shoot|screenshot|take\s+a\s+(?:picture|photo|snapshot)\s+of)\s+(?:(?:the\s+|my\s+|this\s+)?(?:whole\s+|entire\s+|full\s+)?(?:screen|display|monitor|desktop)|this\s+(?:window|page))$",
    )
});
/// Reached when a word is garbled ("take a screnshot").
const SCREENSHOT_PHRASES: [&str; 10] = [
    "take a screenshot",
    "take screenshot",
    "screenshot",
    "capture the screen",
    "capture my screen",
    "screen capture",
    "snap my screen",
    "snap the screen",
    "grab a screenshot",
    "print screen",
];

fn screenshot(input: &Input, _: &Context) -> Option<Found> {
    if matches(&NOUN_FORM, &input.text) || matches(&VERB_FORM, &input.text) {
        return Some(found(0.95, json!({})));
    }
    words::match_phrase(&input.text, &SCREENSHOT_PHRASES).map(|_| found(0.85, json!({})))
}

const LOCK_TARGETS: [&str; 13] = [
    "pc",
    "computer",
    "laptop",
    "machine",
    "screen",
    "workstation",
    "windows",
    "system",
    "device",
    "desktop",
    "notebook",
    "tablet",
    "session",
];

static FINAL_NOW: LazyLock<Regex> = LazyLock::new(|| regex(r"\s+now$"));
static THIS_OR_YOUR: LazyLock<Regex> = LazyLock::new(|| regex(r"^(?:this|your)\s+"));
/// "look my laptop" is not a mistyped "lock": the app takes it as a search of this PC (search-everything).
static LOOK_THROUGH_THIS_PC: LazyLock<Regex> =
    LazyLock::new(|| regex(r"^look (?:my|this) (?:pc|computer|laptop)(?: now)?$"));

fn lock(input: &Input, _: &Context) -> Option<Found> {
    let verb = words::match_leading_verb(&input.text, &["lock"])?;
    if matches(&LOOK_THROUGH_THIS_PC, &input.text) {
        return None;
    }
    let rest = FINAL_NOW.replace(&verb.rest, "");
    let target = THIS_OR_YOUR.replace(words::strip_articles(&rest), "");
    let target = target.trim();
    if target.is_empty() {
        return verb.exact.then(|| found(0.8, json!({})));
    }
    if !LOCK_TARGETS.contains(&target) {
        return None;
    }
    Some(found(if verb.exact { 0.95 } else { 0.85 }, json!({})))
}

static STOP_WORDS: LazyLock<Regex> = LazyLock::new(|| {
    regex(
        r"^(?:stop|cancel|never ?mind|nvm|forget (?:it|that|about it)|be quiet|quiet|silence|hush|shush|enough|that'?s (?:all|enough)|that will be all|that'?ll be all|dismiss|close)(?:\s+(?:that|it|this|now|listening|talking|speaking|everything))?$",
    )
});

fn stop(input: &Input, _: &Context) -> Option<Found> {
    if !matches(&STOP_WORDS, &input.text) {
        return None;
    }
    // Words other than "stop" and "cancel" only close the bar or quiet it (a dismissal).
    let first = input.text.split_whitespace().next();
    let slots = if matches!(first, Some("stop" | "cancel")) {
        json!({})
    } else {
        json!({ "dismissal": true })
    };
    Some(found(0.98, slots))
}
