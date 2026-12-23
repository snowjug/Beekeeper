//! Volume, brightness, the screenshot, the Recycle Bin, dark mode and the other switches of the PC
//! (`src/main/commands/system-control`), and "stop" (`assistant/stop.ts` with `shared/assistant/stopWords.ts`).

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
    ("recycle-bin", recycle_bin),
    ("dark-mode", dark_mode),
    // Guards: "volume setting" is a settings page, and "scan my screen" (near "snap my screen") is Circle to Search.
    ("settings-pages", guards::settings_pages),
    ("circle-to-search", guards::circle_to_search),
    ("media", media),
];

/// Bare forms only: "play lofi beats on youtube" is a request of its own.
static MEDIA: LazyLock<[(Regex, &'static str); 5]> = LazyLock::new(|| {
    let what = r"(?:\s+(?:the\s+|my\s+|this\s+)?(?:music|song|video|media|track|playback))";
    [
        (
            regex(&format!(r"^(?:play|resume)(?:{what}|\s+it)?$")),
            "play",
        ),
        (regex(&format!(r"^pause(?:{what}|\s+it)?$")), "pause"),
        (regex(&format!(r"^stop{what}$")), "stop"),
        (regex(&format!(r"^(?:next|skip){what}?$")), "next"),
        (regex(&format!(r"^previous{what}$")), "previous"),
    ]
});

fn media(input: &Input, _: &Context) -> Option<Found> {
    MEDIA
        .iter()
        .find(|(pattern, _)| matches(pattern, &input.text))
        .map(|(_, action)| found(0.9, json!({ "action": action })))
}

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
/// A part of the screen, which cannot be taken on its own: a picture of the whole screen would keep what is beside it.
static OF_A_PART: LazyLock<Regex> = LazyLock::new(|| regex(r"\s(?:window|page|app)$"));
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
        let slots = if matches(&OF_A_PART, &input.text) {
            json!({ "part": true })
        } else {
            json!({})
        };
        return Some(found(0.95, slots));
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

const EMPTY_VERBS: [&str; 8] = [
    "empty",
    "clear",
    "clean out",
    "clean up",
    "clean",
    "purge",
    "flush",
    "wipe",
];
const BIN_PHRASES: [&str; 10] = [
    "recycle bin",
    "recycling bin",
    "recycle",
    "trash",
    "trash can",
    "trashcan",
    "bin",
    "garbage",
    "rubbish bin",
    "waste bin",
];
/// "delete everything in the recycle bin".
static DELETE_ALL: LazyLock<Regex> = LazyLock::new(|| {
    regex(
        r"^delete\s+(?:everything|all(?:\s+the)?(?:\s+files)?)\s+(?:in|from|out\s+of)\s+(?:the\s+|my\s+)?(.+)$",
    )
});

fn is_bin(phrase: &str) -> bool {
    words::match_phrase(words::strip_articles(phrase), &BIN_PHRASES).is_some()
}

fn recycle_bin(input: &Input, _: &Context) -> Option<Found> {
    if let Some(verb) = words::match_leading_verb(&input.text, &EMPTY_VERBS)
        && is_bin(&verb.rest)
    {
        return Some(found(if verb.exact { 0.95 } else { 0.85 }, json!({})));
    }
    let deleted = DELETE_ALL.captures(&input.text).ok().flatten()?;
    is_bin(deleted.get(1)?.as_str()).then(|| found(0.95, json!({})))
}

/// "toggle dark mode", "switch theme", "flip the light theme".
static TOGGLE_THEME: LazyLock<Regex> = LazyLock::new(|| {
    regex(r"^(?:toggle|switch|flip|change|swap)\s+(?:the\s+)?(?:(?:dark|light)\s+)?(?:mode|theme)$")
});
/// "switch to dark mode", "turn on the light theme".
static ENABLE_THEME: LazyLock<Regex> = LazyLock::new(|| {
    regex(
        r"^(?:switch\s+to|change\s+to|go\s+to|swap\s+to|enable|turn\s+on|switch\s+on|activate|use|set\s+to|put\s+(?:it|windows|my\s+pc)\s+(?:in|on))\s+(?:the\s+)?(dark|light)\s+(?:mode|theme)$",
    )
});
/// "turn off dark mode", "disable the light theme".
static DISABLE_THEME: LazyLock<Regex> = LazyLock::new(|| {
    regex(
        r"^(?:disable|turn\s+off|switch\s+off|deactivate|stop\s+using)\s+(?:the\s+)?(dark|light)\s+(?:mode|theme)$",
    )
});
/// "dark theme", "light mode off".
static BARE_THEME: LazyLock<Regex> =
    LazyLock::new(|| regex(r"^(dark|light)\s+(?:mode|theme)(?:\s+(on|off))?$"));

fn dark_mode(input: &Input, _: &Context) -> Option<Found> {
    let mode = |score, name: &str| Some(found(score, json!({ "mode": name })));
    let opposite = |theme: &str| if theme == "dark" { "light" } else { "dark" };
    let theme = |pattern: &Regex| {
        let captures = pattern.captures(&input.text).ok().flatten()?;
        Some((
            captures.get(1)?.as_str(),
            captures.get(2).map(|m| m.as_str()),
        ))
    };
    if matches(&TOGGLE_THEME, &input.text) {
        return mode(0.95, "toggle");
    }
    if let Some((wanted, _)) = theme(&ENABLE_THEME) {
        return mode(0.97, wanted);
    }
    if let Some((unwanted, _)) = theme(&DISABLE_THEME) {
        return mode(0.97, opposite(unwanted));
    }
    let (wanted, state) = theme(&BARE_THEME)?;
    let wanted = if state == Some("off") {
        opposite(wanted)
    } else {
        wanted
    };
    mode(0.85, wanted)
}
