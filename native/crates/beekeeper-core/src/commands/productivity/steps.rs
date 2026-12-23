//! Whether something to be done follows a "then": `stepFollows` of `src/shared/hive/intent.ts`.

use std::sync::LazyLock;

use fancy_regex::Regex;

use crate::commands::time::{regex, word_at};

const FILLER: &[&[&str]] = &[
    &["hey", "beekeeper"],
    &["ok", "beekeeper"],
    &["okay", "beekeeper"],
    &["beekeeper"],
    &["please"],
    &["kindly"],
    &["can", "you"],
    &["could", "you"],
    &["would", "you"],
    &["will", "you"],
    &["i", "want", "you", "to"],
    &["i", "need", "you", "to"],
    &["i", "'d", "like", "you", "to"],
    &["i", "would", "like", "you", "to"],
    &["go", "ahead", "and"],
    &["just"],
    &["also"],
    &["now"],
];

/// Verbs that, first in a request, ask for something to be done on the PC.
const ACTIONS: &[&str] = &[
    "open", "launch", "start", "run", "close", "quit", "find", "locate", "look", "send", "email",
    "e-mail", "mail", "forward", "reply", "attach", "share", "set", "change", "turn", "switch",
    "toggle", "enable", "disable", "play", "pause", "mute", "unmute", "raise", "lower", "increase",
    "decrease", "copy", "paste", "save", "delete", "remove", "clear", "empty", "rename", "move",
    "remind", "schedule", "add", "note", "show", "list", "read", "check", "take", "lock",
    "restart", "shutdown", "sleep", "minimize", "maximize", "organize", "sort", "download",
    "upload", "print", "book", "call", "text", "message", "tell",
];

/// Verbs that count only next to something on the PC.
const MAKING: &[&str] = &["write", "compose", "draft", "create", "make"];

const THINGS: &[&str] = &[
    "email", "e-mail", "mail", "message", "file", "folder", "note", "notes", "reminder", "timer",
    "alarm", "document", "doc", "report",
];

/// Verbs that work an app on the screen.
const DESKTOP: &[&str] = &[
    "click",
    "double-click",
    "right-click",
    "doubleclick",
    "rightclick",
    "tap",
    "press",
    "type",
    "scroll",
    "drag",
    "hover",
];
const CLICK_KINDS: &[&str] = &["double", "triple", "single", "left", "right", "middle"];
const CLICKS: &[&str] = &["click", "tap"];

static STEPS_APART: LazyLock<Regex> = LazyLock::new(|| {
    regex(r"(?<![A-Za-z0-9_])(?:and then|then|after that|afterwards|after which)(?![A-Za-z0-9_])")
});
static APOSTROPHE: LazyLock<Regex> = LazyLock::new(|| regex(r"([A-Za-z0-9_])'([A-Za-z0-9_])"));
static WORD: LazyLock<Regex> = LazyLock::new(|| regex(r"[a-z0-9]+(?:-[a-z0-9]+)*|'[a-z]+"));

/// A verb that is also a noun: "press releases", "type of pasta" are not steps on a screen.
fn not_a_step(verb: &str, next: &str) -> bool {
    match verb {
        "press" => matches!(
            next,
            "release" | "releases" | "conference" | "conferences" | "freedom" | "secretary"
        ),
        "type" => next == "of",
        _ => false,
    }
}

fn is_screen_step(words: &[String], at: usize) -> bool {
    let Some(verb) = words.get(at).map(String::as_str) else {
        return false;
    };
    let next = words.get(at + 1).map(String::as_str);
    if CLICK_KINDS.contains(&verb) && next.is_some_and(|next| CLICKS.contains(&next)) {
        return true;
    }
    DESKTOP.contains(&verb) && next.is_none_or(|next| !not_a_step(verb, next))
}

fn is_step(words: &[String], at: usize) -> bool {
    let word = word_at(words, at);
    ACTIONS.contains(&word)
        || (MAKING.contains(&word) && words.iter().any(|w| THINGS.contains(&w.as_str())))
        || is_screen_step(words, at)
}

fn words_of(text: &str) -> Vec<String> {
    let quoted = text.to_lowercase().replace(['“', '”', '"'], " ");
    let split = APOSTROPHE.replace_all(&quoted, "$1 '$2");
    WORD.find_iter(split.as_ref())
        .filter_map(Result::ok)
        .map(|m| m.as_str().to_string())
        .collect()
}

fn without_filler(words: &[String]) -> &[String] {
    let mut rest = words;
    while let Some(filler) = FILLER
        .iter()
        .find(|filler| rest.len() >= filler.len() && filler.iter().zip(rest).all(|(f, w)| f == w))
    {
        rest = &rest[filler.len()..];
    }
    rest
}

/// "show the recipe then find milk", and not "find back then in my notes".
pub(super) fn step_follows(text: &str) -> bool {
    let lower = text.to_lowercase();
    STEPS_APART
        .find_iter(&lower)
        .filter_map(Result::ok)
        .any(|apart| is_step(without_filler(&words_of(&lower[apart.end()..])), 0))
}
