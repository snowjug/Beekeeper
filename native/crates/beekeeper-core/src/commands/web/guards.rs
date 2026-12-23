//! Guards until their own ports: commands that take sentences which an apps-and-web matcher would read too ("start
//! dictation" is no app to open), each with its TypeScript's `match`.

use std::sync::LazyLock;

use serde_json::{Value, json};

use super::js::{self, Regex, patterns};
use crate::commands::this_pc::{asks_this_pc, clauses_of, mask_quotes, parts_of, spelled};
use crate::commands::time::parse_duration;
use crate::commands::words::{correct_tokens, match_phrase};
use crate::commands::{Context, Found, Input};

/// Statics of lists of patterns.
macro_rules! lists {
    ($($name:ident = [$($value:expr),* $(,)?];)*) => {
        $(static $name: LazyLock<Vec<Regex>> = LazyLock::new(|| vec![$(js::regex($value)),*]);)*
    };
}

fn found(score: f64, slots: Value) -> Option<Found> {
    Some(Found { score, slots })
}

fn any(patterns: &[Regex], text: &str) -> bool {
    patterns.iter().any(|pattern| js::test(pattern, text))
}

/// The first group of the first of the patterns that matches.
fn group_of<'t>(patterns: &[Regex], text: &'t str) -> Option<&'t str> {
    patterns
        .iter()
        .find_map(|pattern| js::captures(pattern, text)?[1])
}

/// Milliseconds as the app writes them: a whole number has no decimals.
fn millis(ms: f64) -> Value {
    if ms.fract() == 0.0 && ms.abs() < 9e15 {
        json!(ms as i64)
    } else {
        json!(ms)
    }
}

// `assistant/dictation.ts`

macro_rules! dictate_start {
    () => {
        r"(?:start|begin|open|launch|turn on|enable|activate|use|switch to|go to|enter|resume)"
    };
}

lists! {
    DICTATE = [
        concat!(r"^(?:", dictate_start!(), r"\s+)?(?:the\s+|my\s+)?(?:voice\s+)?dictat(?:e|ion|ing)(?:\s+mode)?(?:\s+on)?$"),
        concat!(r"^(?:", dictate_start!(), r"\s+)?(?:the\s+|my\s+)?voice\s+typing(?:\s+mode)?(?:\s+on)?$"),
        r"^type\s+(?:out\s+)?(?:what\s+(?:i\s+(?:say|said|speak)|i'?m\s+saying|i\s+am\s+saying)|(?:everything|whatever)\s+i\s+(?:say|speak)|as\s+i\s+(?:speak|talk|say)|(?:with|using|by)\s+(?:my\s+)?voice)$",
        r"^let\s+me\s+dictate$",
    ];
}

pub fn dictate(input: &Input, _context: &Context) -> Option<Found> {
    let (tokens, corrected) = correct_tokens(
        &input.tokens,
        &["dictate", "dictation", "dictating", "voice", "typing"],
        |at, _| at < 4,
    );
    if !any(&DICTATE, &tokens.join(" ")) {
        return None;
    }
    found(if corrected { 0.85 } else { 0.97 }, json!({}))
}

// `assistant/settings-and-help.ts`

patterns! {
    SETTINGS = r"^(?:(?:open|show|launch|go to|bring up|pull up)\s+)?(?:the\s+|my\s+)?(?:(?:beekeeper|assistant)\s+)?(?:settings|preferences)(?:\s+(?:window|panel|page))?$";
    DASHBOARD = r"^(?:(?:open|show|launch|go to|bring up|pull up)\s+)?(?:the\s+|my\s+)?(?:(?:beekeeper|assistant)\s+)?dashboard$";
}

const HELP_PHRASES: &[&str] = &[
    "help",
    "help me",
    "show help",
    "open help",
    "get help",
    "i need help",
    "what can you do",
    "what can you do for me",
    "what can i say",
    "what can i ask",
    "what can i ask you",
    "what can i say to you",
    "what can beekeeper do",
    "what do you do",
    "what are you capable of",
    "what are your capabilities",
    "what are your features",
    "what are your commands",
    "what features do you have",
    "what commands do you have",
    "what commands are available",
    "what commands are there",
    "what commands can i use",
    "what commands can i say",
    "show commands",
    "show me commands",
    "show all commands",
    "show me all commands",
    "show the commands",
    "show me the commands",
    "list commands",
    "list all commands",
    "list the commands",
    "list of commands",
    "show command list",
    "commands",
    "command list",
    "command gallery",
    "show command gallery",
    "show the command gallery",
    "open command gallery",
    "open the command gallery",
    "show me what you can do",
    "show what you can do",
    "tell me what you can do",
];

pub fn settings_and_help(input: &Input, _context: &Context) -> Option<Found> {
    if js::test(&SETTINGS, &input.text) {
        return found(0.97, json!({ "action": "settings" }));
    }
    if js::test(&DASHBOARD, &input.text) {
        return found(0.97, json!({ "action": "dashboard" }));
    }
    let (tokens, fixed) =
        correct_tokens(&input.tokens, &["settings", "preferences"], |at, _| at < 4);
    if fixed && js::test(&SETTINGS, &tokens.join(" ")) {
        return found(0.85, json!({ "action": "settings" }));
    }
    let help = match_phrase(&input.text, HELP_PHRASES)?;
    let score = if help == input.text { 0.97 } else { 0.8 };
    found(score, json!({ "action": "help" }))
}

// `system-control/power.ts`

macro_rules! computer {
    () => {
        r"(?:the\s+|my\s+|this\s+|your\s+)?(?:pc|computer|laptop|machine|system|windows|desktop|device|notebook|workstation|tablet)"
    };
}
macro_rules! sleep_state {
    () => {
        r"(?:sleep|sleep\s+mode|standby|hibernat(?:e|ion)(?:\s+mode)?)"
    };
}
macro_rules! now {
    () => {
        r"(?:\s+(?:now|right\s+now|immediately|down))?"
    };
}

static POWER: LazyLock<Vec<(Regex, &str, f64)>> = LazyLock::new(|| {
    [
        (
            concat!(r"^(?:shut\s?down|shut\s+off|power\s+(?:off|down)|switch\s+off|turn\s+off)\s+", computer!(), now!(), "$"),
            "shutdown",
            0.97,
        ),
        (r"^(?:shut\s?down|power\s+(?:off|down))(?:\s+now)?$", "shutdown", 0.9),
        (r"^shut\s+(?:it|this|everything)\s+down$", "shutdown", 0.85),
        (
            concat!(r"^(?:restart|reboot|re-boot|power\s+cycle)\s+", computer!(), now!(), "$"),
            "restart",
            0.97,
        ),
        (r"^(?:restart|reboot|re-boot)(?:\s+now)?$", "restart", 0.9),
        (
            concat!(r"^(?:put|set)\s+", computer!(), r"\s+(?:to|in|into)\s+", sleep_state!(), "$"),
            "sleep",
            0.97,
        ),
        (
            concat!(r"^(?:put|set)\s+(?:it|this|everything)\s+(?:to|in|into)\s+", sleep_state!(), "$"),
            "sleep",
            0.88,
        ),
        (concat!(r"^(?:go\s+to|go\s+into|enter)\s+", sleep_state!(), "$"), "sleep", 0.9),
        (
            r"^(?:sleep|hibernate|suspend)\s+(?:the\s+|my\s+|this\s+)?(?:pc|computer|laptop|machine|system)$",
            "sleep",
            0.95,
        ),
        (r"^(?:sleep(?:\s+mode)?|hibernate|suspend)(?:\s+now)?$", "sleep", 0.88),
    ]
    .into_iter()
    .map(|(pattern, action, score)| (js::regex(pattern), action, score))
    .collect()
});

pub fn power(input: &Input, _context: &Context) -> Option<Found> {
    let (_, action, score) = POWER
        .iter()
        .find(|(pattern, ..)| js::test(pattern, &input.text))?;
    found(*score, json!({ "action": action }))
}

// `tools/focus.ts` with `focusWords.ts`

macro_rules! a_or_the {
    () => {
        r"(?:(?:a|an|the|my)\s+)?"
    };
}
macro_rules! focus_words {
    () => {
        concat!(a_or_the!(), r"focus(?:\s+(?:mode|session|time))?")
    };
}
macro_rules! dnd {
    () => {
        r"(?:do not disturb|don'?t disturb(?: me)?|do not disturb me)(?:\s+mode)?"
    };
}
macro_rules! start_verbs {
    () => {
        r"(?:start|begin|turn on|switch on|enable|activate|go into|enter|set)"
    };
}
macro_rules! end_verbs {
    () => {
        r"(?:end|stop|finish|exit|leave|cancel|quit|turn off|switch off|disable|deactivate)"
    };
}

lists! {
    FOCUS_END = [
        concat!("^", end_verbs!(), r"\s+", focus_words!(), "$"),
        concat!("^", a_or_the!(), r"focus(?:\s+(?:mode|session))?\s+off$"),
        concat!(r"^(?:i am|i'm|im)\s+done\s+(?:with\s+", a_or_the!(), r"focus(?:\s+(?:mode|session))?|focusing)$"),
    ];
    FOCUS_STATUS = [
        concat!(r"^how (?:long|much time) (?:is )?(?:left|remaining) (?:in|of|on) ", a_or_the!(), r"focus(?:\s+(?:mode|session|time))?$"),
        r"^how much focus time (?:is )?(?:left|remaining)$",
        concat!(r"^(?:is|am i in) ", a_or_the!(), r"focus(?:\s+(?:mode|session))?(?:\s+(?:on|active|running))?$"),
        r"^focus(?:\s+(?:mode|session))?\s+(?:status|time left|left|remaining)$",
    ];
    FOCUS_EXTEND = [
        concat!(r"^(?:extend|prolong|lengthen)\s+", focus_words!(), r"\s+(?:by|for|with)\s+(?<time>.+)$"),
        concat!(r"^add\s+(?<time>.+?)\s+to\s+", focus_words!(), "$"),
    ];
    FOCUS_START_FOR = [
        concat!(r"^(?:", start_verbs!(), r"\s+)?", focus_words!(), r"\s+(?:for|of)\s+(?<time>.+)$"),
        concat!("^", start_verbs!(), r"\s+", a_or_the!(), r"(?<time>.+?)\s+focus\s+(?:mode|session|time)$"),
    ];
}

patterns! {
    FOCUS_START = concat!(r"^(?:", start_verbs!(), r"\s+)?", a_or_the!(), r"focus(?:\s+(?:mode|session|time))(?:\s+on)?$");
    FOCUS_START_DND = concat!(r"^(?:", start_verbs!(), r"\s+)?", dnd!(), r"(?:\s+(?:for|of)\s+(?<time>.+))?$");
    FOCUS_END_DND = concat!("^", end_verbs!(), r"\s+", dnd!(), "$");
    DND_ALONE = concat!("^", dnd!(), "$");
    JOINING_HYPHEN = r"(?<=[\p{L}\p{N}])-(?=\p{L})";
}

/// The time that a text says: only a hyphen that joins a word to what is before it is a space ("25-minute").
fn time_of(text: &str) -> Option<f64> {
    parse_duration(&js::replace_all(&JOINING_HYPHEN, text, " "))
}

fn parse_focus(text: &str) -> Option<Value> {
    let words = js::single_spaces(text.trim());
    let timed =
        |action: &str, duration: f64| json!({ "action": action, "durationMs": millis(duration) });
    for pattern in FOCUS_EXTEND.iter() {
        if let Some(duration) = js::captures(pattern, &words).and_then(|found| time_of(found[1]?)) {
            return Some(timed("extend", duration));
        }
    }
    if js::test(&FOCUS_END_DND, &words) {
        return Some(json!({ "action": "end", "doNotDisturb": true }));
    }
    if any(&FOCUS_END, &words) {
        return Some(json!({ "action": "end" }));
    }
    if any(&FOCUS_STATUS, &words) {
        return Some(json!({ "action": "status" }));
    }
    if js::test(&DND_ALONE, &words) {
        return None;
    }
    if let Some(dnd) = js::captures(&FOCUS_START_DND, &words) {
        let mut slots = json!({ "action": "start", "doNotDisturb": true });
        if let Some(said) = dnd[1] {
            slots["durationMs"] = millis(time_of(said)?);
        }
        return Some(slots);
    }
    if js::test(&FOCUS_START, &words) {
        return Some(json!({ "action": "start" }));
    }
    FOCUS_START_FOR
        .iter()
        .find_map(|pattern| js::captures(pattern, &words).and_then(|found| time_of(found[1]?)))
        .map(|duration| timed("start", duration))
}

pub fn focus(input: &Input, _context: &Context) -> Option<Found> {
    let mut slots = parse_focus(&input.text)?;
    slots["said"] = json!(input.raw);
    found(0.97, slots)
}

// `tools/workspace.ts` with `shared/hive/tools/workspaces/grammar.ts`

macro_rules! possessive {
    () => {
        r"(?:(?:my|the)\s+)?"
    };
}
macro_rules! called {
    () => {
        r"(?:(?:called|named)\s+)?"
    };
}
macro_rules! name {
    () => {
        r"([\p{L}\p{N}][\p{L}\p{N}\p{M} .+#'&-]{0,60}?)"
    };
}
macro_rules! windows {
    () => {
        r"(?:(?:my|the|these|all\s+my|all\s+the)\s+)?(?:(?:open|current)\s+)?(?:windows|layout|apps|programs)"
    };
}
macro_rules! make {
    () => {
        r"(?:make|create|build)\s+(?:a\s+|the\s+)?(?:new\s+)?workspace"
    };
}
/// Both ways that a name follows a verb: "open workspace writing" and "open my writing workspace".
macro_rules! named {
    ($before:expr, $after:expr) => {
        [
            concat!(
                "^",
                $before,
                r"\s+",
                possessive!(),
                r"workspace\s+",
                called!(),
                name!(),
                $after,
                "$"
            ),
            concat!(
                "^",
                $before,
                r"\s+",
                possessive!(),
                name!(),
                r"\s+workspace",
                $after,
                "$"
            ),
        ]
    };
}

static WORKSPACE_START: LazyLock<Vec<Regex>> = LazyLock::new(|| {
    named!(r"(?:start|open|launch|load|set\s+up|switch\s+to)", "")
        .map(js::regex)
        .into()
});
static WORKSPACE_SHOW: LazyLock<Vec<Regex>> = LazyLock::new(|| {
    let mut patterns: Vec<Regex> = named!(r"what(?:'s|\s+is)\s+in", "")
        .into_iter()
        .chain(named!(r"show(?:\s+me)?", ""))
        .map(js::regex)
        .collect();
    patterns.push(js::regex(concat!(
        r"^what\s+(?:does|do)\s+",
        possessive!(),
        name!(),
        r"\s+workspace\s+(?:open|start|launch|have|contain|include)$"
    )));
    patterns
});
static WORKSPACE_DELETE: LazyLock<Vec<Regex>> = LazyLock::new(|| {
    named!(r"(?:delete|remove|forget|get\s+rid\s+of)", "")
        .map(js::regex)
        .into()
});
static WORKSPACE_REPLACE: LazyLock<Vec<Regex>> = LazyLock::new(|| {
    named!(r"(?:replace|overwrite)", concat!(r"\s+with\s+", windows!()))
        .map(js::regex)
        .into()
});

lists! {
    WORKSPACE_LIST = [
        r"^(?:(?:list|show(?:\s+me)?|what\s+are)\s+(?:all\s+)?(?:(?:of\s+)?(?:my|the)\s+)?|my\s+)workspaces$",
        r"^(?:what|which)\s+workspaces\s+(?:do\s+i\s+have|are\s+there|have\s+i\s+saved)$",
    ];
    NAME_AFTER_AS = [
        concat!(r"^(?:(?:a|the|my)\s+)?workspace\s+", called!(), name!(), "$"),
        concat!(r"^(?:(?:a|the|my)\s+)?", name!(), r"\s+workspace$"),
        concat!("^", name!(), "$"),
    ];
    MADE_FROM_WINDOWS = [
        concat!("^", make!(), r"\s+(?:from|of|out\s+of)\s+", windows!(), r"\s+(?:called|named)\s+", name!(), "$"),
        concat!("^", make!(), r"\s+(?:called|named)\s+", name!(), r"\s+(?:from|of|out\s+of)\s+", windows!(), "$"),
    ];
}

patterns! {
    SAVE_AS = concat!(r"^save\s+", windows!(), r"\s+as\s+(.+)$");
}

/// Words that are no name by themselves ("start my workspace" names none).
const NOT_NAMES: &str = "this that these those it them my the a an all any one new current everything workspace \
     workspaces window windows app apps program programs";
const MAX_NAME: usize = 40;

fn name_of(words: &str) -> Option<String> {
    let name = js::single_spaces(words.trim());
    if name.is_empty() || name.encode_utf16().count() > MAX_NAME {
        return None;
    }
    let parts: Vec<&str> = name.split(' ').collect();
    if parts.iter().any(|part| matches!(*part, "called" | "named"))
        || parts
            .iter()
            .all(|part| NOT_NAMES.split(' ').any(|word| word == *part))
    {
        return None;
    }
    Some(name)
}

fn name_from(patterns: &[Regex], words: &str) -> Option<String> {
    patterns
        .iter()
        .find_map(|pattern| name_of(js::captures(pattern, words)?[1]?))
}

/// The name as it was written, with its capitals.
fn written_as(raw: &str, name: String) -> String {
    let folded: Vec<u16> = icu_normalizer::ComposingNormalizerBorrowed::new_nfkc()
        .normalize(raw)
        .encode_utf16()
        .collect();
    let lower: Vec<u16> = String::from_utf16_lossy(&folded)
        .to_lowercase()
        .encode_utf16()
        .collect();
    let wanted: Vec<u16> = name.encode_utf16().collect();
    let Some(at) = lower.windows(wanted.len()).rposition(|part| part == wanted) else {
        return name;
    };
    let end = (at + wanted.len()).min(folded.len());
    let written = String::from_utf16_lossy(&folded[at.min(folded.len())..end]);
    if written.to_lowercase() == name {
        written
    } else {
        name
    }
}

pub fn workspace(input: &Input, _context: &Context) -> Option<Found> {
    let words = js::single_spaces(input.text.trim());
    let said = &input.raw;
    let asked = |action: &str, name: String| {
        found(
            0.97,
            json!({ "action": action, "name": name, "said": said }),
        )
    };
    let capture = |name: String, replace: bool| {
        let name = written_as(said, name);
        found(
            0.97,
            json!({ "action": "capture", "name": name, "replace": replace, "said": said }),
        )
    };
    if any(&WORKSPACE_LIST, &words) {
        return found(0.97, json!({ "action": "list", "said": said }));
    }
    if let Some(name) = name_from(&WORKSPACE_REPLACE, &words) {
        return capture(name, true);
    }
    if let Some(rest) = js::captures(&SAVE_AS, &words) {
        return capture(name_from(&NAME_AFTER_AS, rest[1]?)?, false);
    }
    if let Some(name) = name_from(&MADE_FROM_WINDOWS, &words) {
        return capture(name, false);
    }
    if let Some(name) = name_from(&WORKSPACE_START, &words) {
        return asked("start", name);
    }
    if let Some(name) = name_from(&WORKSPACE_SHOW, &words) {
        return asked("show", name);
    }
    asked("delete", name_from(&WORKSPACE_DELETE, &words)?)
}

// `tools/clipboardHistory.ts`

macro_rules! history {
    () => {
        r"(?:my\s+|the\s+)?clipboard(?:\s+history)?"
    };
}
macro_rules! item {
    () => {
        r"(?:clipboard\s+)?(?:item|entry|number|no\.?|#)\s*(\d{1,2})"
    };
}
macro_rules! from_history {
    () => {
        concat!(r"(?:\s+(?:from|in|on)\s+", history!(), ")?")
    };
}

/// How long after a list a bare "copy number 2" is taken to be about it.
const LIST_FRESH_MS: i64 = 10 * 60 * 1000;

lists! {
    CLIP_LIST = [
        r"^(?:show|list|open|see|view|display)(?:\s+me)?\s+(?:my\s+|the\s+)?(?:clipboard(?:\s+history|\s+items)?|copy\s+history|recent\s+copies)$",
        r"^(?:my\s+|the\s+)?clipboard\s+history$",
        r"^(?:show|list)(?:\s+me)?\s+(?:what\s+(?:i\s+(?:have\s+)?copied|i\s+copied)(?:\s+(?:lately|recently|earlier|before))?|my\s+recent\s+copies)$",
        r"^what\s+(?:did|have)\s+i\s+(?:copy|copied)(?:\s+(?:lately|recently|earlier|before|today))?$",
        r"^what\s+was\s+on\s+my\s+clipboard(?:\s+(?:before|earlier))?$",
    ];
    CLIP_SEARCH = [
        r"^(?:find|search\s+for|look\s+for|look\s+up)\s+(.+?)\s+in\s+(?:my\s+|the\s+)?clipboard(?:\s+history)?$",
        r"^search\s+(?:my\s+|the\s+)?clipboard(?:\s+history)?\s+for\s+(.+)$",
        r"^(?:my\s+|the\s+)?clipboard(?:\s+history)?\s+(?:search\s+for|find)\s+(.+)$",
    ];
    CLIP_RECOPY = [
        concat!(r"^copy\s+", item!(), r"(?:\s+(?:again|back))?", from_history!(), "$"),
        concat!(r"^(?:put|get)\s+", item!(), r"\s+(?:back\s+)?(?:on|to|onto|in)\s+(?:my\s+|the\s+)?clipboard$"),
        r"^copy\s+(\d{1,2})\s+again$",
    ];
    CLIP_CLEAR = [
        concat!(r"^(?:clear|delete|erase|wipe|empty)\s+(?:all\s+(?:of\s+)?)?", history!(), "$"),
        r"^(?:clear|delete|erase|wipe)\s+(?:my\s+)?copy\s+history$",
    ];
}

patterns! {
    CLIP_PIN = concat!(r"^(pin|unpin)\s+", item!(), from_history!(), "$");
    CLIP_DELETE = concat!(r"^(?:delete|remove|erase)\s+", item!(), from_history!(), "$");
    NAMES_THE_HISTORY = r"clipboard|copy history|recent copies";
    QUOTES_AROUND = r#"^(["'])(.*)\1$"#;
}

/// A query that is in quotes is what is inside them.
fn unquoted(words: &str) -> String {
    let words = words.trim();
    match js::captures(&QUOTES_AROUND, words) {
        Some(found) => found[2].unwrap_or_default().trim().to_string(),
        None => words.to_string(),
    }
}

/// An item by its number: a bare number is the history's only right after its list.
fn numbered(action: &str, digits: &str, text: &str, context: &Context) -> Option<Found> {
    let number: u32 = digits.parse().ok().filter(|&number| number >= 1)?;
    let explicit = js::test(&NAMES_THE_HISTORY, text);
    let follows = context.turns.last().is_some_and(|last| {
        last.command_id.as_deref() == Some("clipboard-history")
            && context.now - last.at <= LIST_FRESH_MS
    });
    if !explicit && !follows {
        return None;
    }
    let score = if explicit { 0.97 } else { 0.93 };
    found(score, json!({ "action": action, "number": number }))
}

pub fn clipboard_history(input: &Input, context: &Context) -> Option<Found> {
    let text = input.text.as_str();
    if any(&CLIP_LIST, text) {
        return found(0.97, json!({ "action": "list", "query": "" }));
    }
    for pattern in CLIP_SEARCH.iter() {
        let query = js::captures(pattern, text).and_then(|found| found[1].map(unquoted));
        if let Some(query) = query.filter(|query| !query.is_empty()) {
            return found(0.96, json!({ "action": "list", "query": query }));
        }
    }
    if any(&CLIP_CLEAR, text) {
        return found(0.97, json!({ "action": "clear" }));
    }
    if let Some(pinned) = js::captures(&CLIP_PIN, text) {
        let action = if pinned[1] == Some("unpin") {
            "unpin"
        } else {
            "pin"
        };
        return numbered(action, pinned[2]?, text, context);
    }
    if let Some(deleted) = js::captures(&CLIP_DELETE, text) {
        return numbered("delete", deleted[1]?, text, context);
    }
    numbered("recopy", group_of(&CLIP_RECOPY, text)?, text, context)
}

// `tools/searchFiles.ts`

lists! {
    FILE_PLACES = [
        r"\b(?:in|on|from|inside|within)\s+(?:my\s+|the\s+)?(?:documents|downloads|pictures|videos|music)(?:\s+folder)?\b",
        r"\b(?:in|on|from|inside|within)\s+(?:my\s+|the\s+)?desktop\s+folder\b",
        r"\bmy\s+(?:[\w-]+\s+){0,2}(?:files?|folders?|documents?|docs?|photos?|pictures?|spreadsheets?|presentations?|videos?|songs?|music|pdfs?|screenshots?|downloads)\b",
        r"\.(?:pdf|docx?|xlsx?|pptx?|txt|csv|png|jpe?g|gif|mp3|mp4|zip)\b",
    ];
}

patterns! {
    PLAIN_VERB = r"^(?:find|locate|look\s+for|where\s+(?:is|are)|where['’]?s)\s+(.+)$";
    SHARED_VERB = r"^(?:search(?:\s+for)?|look\s?up|show(?:\s+me)?|list|get\s+me|pull\s+up)\s+(.+)$";
    FILE_WORD_PLAIN = r"\b(?:files?|folders?|directories)\b(?!\s+(?:menu|tab|button|dialog|window|option|options|explorer|manager|picker|chooser|extension|type|format|name\b))";
    FILE_WORD_SHARED = r"\b(?:files?|folders?)(?=$|\s+(?:named|called|from|in|on|about|with|that|which|bigger|larger|smaller|over|under|modified|changed|older|newer|between|containing)\b)";
    KIND_WORD = r"\b(?:documents?|docs?|pdfs?|spreadsheets?|presentations?|slides?|photos?|pictures?|images?|videos?|movies?|songs?|music|audio|zips?|archives?|installers?|screenshots?)\b";
    ABOUT_SOMETHING = r"\b(?:photos?|pictures?|images?|videos?|movies?|songs?|music)\s+(?:of|about)\b";
    NAMES_THE_WEB = r"^(?:the\s+)?(?:web|internet|online|google|bing|youtube)\b|\b(?:on|in|using|with|via|through)\s+(?:the\s+)?(?:web|internet|google|bing|youtube)\b|\bonline\b";
}

pub fn search_files(input: &Input, _context: &Context) -> Option<Found> {
    let group = |pattern| js::captures(pattern, &input.text).and_then(|found| found[1]);
    let plain = group(&PLAIN_VERB);
    let request = plain.or_else(|| group(&SHARED_VERB))?;
    if js::test(&NAMES_THE_WEB, request) {
        return None;
    }
    let file_word = if plain.is_none() {
        &FILE_WORD_SHARED
    } else {
        &FILE_WORD_PLAIN
    };
    let strong = any(&FILE_PLACES, request) || js::test(file_word, request);
    if js::test(&ABOUT_SOMETHING, request) && !strong {
        return None;
    }
    let score = if strong {
        0.96
    } else {
        (plain.is_some() && js::test(&KIND_WORD, request)).then_some(0.9)?
    };
    found(score, json!({ "request": request }))
}

// `tools/duplicateFiles.ts`, with the folders of `organizeFiles.ts`

macro_rules! folder {
    () => {
        r"(downloads?|documents|docs|pictures|photos|desktop)"
    };
}
macro_rules! duplicate_noun {
    () => {
        r"(files?|copies|photos?|pictures?|images?|videos?|documents?|docs|music|songs?|stuff|things)"
    };
}
macro_rules! in_folder {
    () => {
        concat!(
            r"(?:\s+(?:in|from|of|inside|on)\s+(?:my\s+|the\s+)?",
            folder!(),
            r"(?:\s+folder)?)?"
        )
    };
}

patterns! {
    DUPLICATES_ASKED = concat!(
        r"^(?:please\s+)?(?:find|show(?:\s+me)?|list|check\s+for|look\s+for|search\s+for|remove|delete|clean(?:\s+up)?|clear(?:\s+(?:up|out))?|get\s+rid\s+of|recycle)\s+(?:(all)\s+)?(?:(?:of\s+)?(?:the|my)\s+|any\s+)?duplicated?s?(?:\s+",
        duplicate_noun!(),
        ")?",
        in_folder!(),
        r"(?:\s*,?\s*(?:and\s+|but\s+)?keep(?:ing)?\s+(?:the\s+)?(newest|latest|oldest|first|original)(?:\s+(?:one|copy|file)s?)?)?\??$"
    );
    DUPLICATES_WHICH = concat!(r"^(?:which|what)\s+", duplicate_noun!(), r"\s+are\s+duplicate[ds]?", in_folder!(), r"\??$");
    DUPLICATES_ARE_THERE = concat!(
        r"^(?:are|is)\s+there\s+(?:any\s+)?duplicated?s?(?:\s+",
        duplicate_noun!(),
        ")?",
        in_folder!(),
        r"\??$"
    );
}

fn folder_of(word: &str) -> Option<&'static str> {
    match word {
        "downloads" | "download" => Some("downloads"),
        "documents" | "docs" => Some("documents"),
        "pictures" | "photos" => Some("pictures"),
        "desktop" => Some("desktop"),
        _ => None,
    }
}

pub fn find_duplicates(input: &Input, _context: &Context) -> Option<Found> {
    let slots = |noun: Option<&str>, folder: Option<&str>, keep: Option<&str>, all: bool| {
        let noun = noun.unwrap_or_default();
        let kind = [
            (&["photo", "picture", "image"][..], "image"),
            (&["video"], "video"),
            (&["doc", "document"], "document"),
            (&["music", "song"], "audio"),
        ]
        .into_iter()
        .find(|(starts, _)| starts.iter().any(|start| noun.starts_with(start)));
        let keep = match keep {
            Some("newest" | "latest") => "newest",
            Some("oldest" | "first") => "oldest",
            _ => "original",
        };
        let mut slots = json!({
            "kinds": kind.map(|(_, kind)| kind).into_iter().collect::<Vec<_>>(),
            "keep": keep,
            "scope": if all { "all" } else { "copies" },
        });
        if let Some(folder) = folder.and_then(folder_of) {
            slots["folder"] = json!(folder);
        }
        found(0.97, slots)
    };
    if let Some(asked) = js::captures(&DUPLICATES_ASKED, &input.text) {
        return slots(asked[2], asked[3], asked[4], asked[1].is_some());
    }
    let question = js::captures(&DUPLICATES_WHICH, &input.text)
        .or_else(|| js::captures(&DUPLICATES_ARE_THERE, &input.text))?;
    slots(question[1], question[2], None, false)
}

// `tools/summarizeDocument.ts`, with the lists of `searchFiles.ts`

macro_rules! document_noun {
    () => {
        r"(?:(?:word|text|powerpoint)\s+)?(?:file|document|doc|presentation|slide\s*deck|slides|deck)"
    };
}
macro_rules! second_step {
    () => {
        r"(?:\band|\bthen|,)\s+(?:then\s+)?(?:e-?mail|send|share|save|copy|paste|translate|read|open|print|post|upload)\b"
    };
}

patterns! {
    SUMMARIZE_ASKED = r"^(?:summari[sz]e|sum\s+up|tl\s*;?\s*dr(?:\s+of)?|(?:(?:give|show|get|make|find|write|pull\s+up)(?:\s+me)?\s+)?(?:(?:a|the)\s+)?(?:(?:short|quick|brief)\s+)?summary\s+of)\s*:?\s+(.+)$";
    DOCUMENT_IN_FOLDER = concat!(r"^(.*?)\s+(?:in|from|inside)\s+(?:my\s+|the\s+)?", folder!(), r"(?:\s+folder)?$");
    NOUN_FIRST = concat!(r"^(?:(?:the|my|a)\s+)?", document_noun!(), r"\s+(?:(?:called|named|titled|about|on|for|regarding)\s+)?(.+)$");
    NOUN_LAST = concat!(r"^(?:(?:the|my)\s+)?(.+?)\s+", document_noun!(), "$");
    FILE_ENDING = r"\.(?:txt|md|markdown|csv|tsv|json|xml|ya?ml|ini|rst|log|html?|docx|pptx|odt|odp|pdf|docm|doc|rtf|xlsx|xls|pptm|ppt)$";
    NO_NAME = r"^(?:all|everything|stuff|things|files|documents|docs|it|this|that|these|those|my|the|a|word|text|powerpoint)\b";
    ON_SCREEN = r"^the\s+(?:open|current|selected|highlighted)\b|\bon\s+(?:the|my)\s+screen\b";
    A_URL = r"\bhttps?:|\bwww\.";
    SECOND_STEP = second_step!();
    MY_OR_THE = r"^(?:my|the)\s+";
    QUOTED_NAME = r#"^(["'])(.+)\1$"#;
    NUMBERED = r"^(?:summari[sz]e|sum\s+up)\s+(?:the\s+)?(?:(?:number|file|document|result)\s+)?(?:#\s*)?(\d{1,2}|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|1st|2nd|3rd|[4-9]th|10th)(?:\s+(?:one|file|document|result))?$";
    THAT_ONE = r"^(?:summari[sz]e|sum\s+up)\s+(?:it|that|that one|that file|the file|the result|the document)$";
}

/// The slots of the document that the words after the verb name, or None when they name no file.
fn document_asked(asked: &str) -> Option<Value> {
    if js::test(&A_URL, asked) || js::test(&SECOND_STEP, asked) || js::test(&ON_SCREEN, asked) {
        return None;
    }
    let in_folder = js::captures(&DOCUMENT_IN_FOLDER, asked);
    let folder = in_folder
        .as_ref()
        .and_then(|found| folder_of(found[2].unwrap_or_default()));
    let mut rest = in_folder.map_or(asked, |found| found[1].unwrap_or_default());
    let noun = js::captures(&NOUN_FIRST, rest).or_else(|| js::captures(&NOUN_LAST, rest));
    let named_as_one = noun.is_some();
    if let Some(noun) = noun {
        rest = noun[1].unwrap_or_default();
    }
    let name = js::replace_first(&MY_OR_THE, rest, "");
    let name = match js::captures(&QUOTED_NAME, &name) {
        Some(quoted) => quoted[2].unwrap_or_default().trim(),
        None => name.trim(),
    };
    let ending = js::test(&FILE_ENDING, name);
    if name.is_empty()
        || name.encode_utf16().count() > 200
        || (!ending && js::test(&NO_NAME, name))
        || !(named_as_one || folder.is_some() || ending)
    {
        return None;
    }
    let mut slots = json!({ "kind": "name", "name": name });
    if let Some(folder) = folder {
        slots["folder"] = json!(folder);
    }
    Some(slots)
}

/// The list that the last answer showed, while it is fresh.
fn last_listed(context: &Context) -> Option<Vec<Value>> {
    let last = context.turns.last()?;
    let listing = [
        "search-files",
        "found-file",
        "summarize-document",
        "search-everything",
    ];
    if !listing.contains(&last.command_id.as_deref()?) || context.now - last.at > LIST_FRESH_MS {
        return None;
    }
    let listed = last
        .context
        .get("found")?
        .as_array()?
        .iter()
        .map(|entry| {
            let path = entry.get("path")?.as_str()?;
            let kind = entry
                .get("kind")?
                .as_str()
                .filter(|kind| matches!(*kind, "file" | "folder"))?;
            Some(json!({ "path": path, "kind": kind }))
        })
        .collect::<Option<Vec<_>>>()?;
    (!listed.is_empty()).then_some(listed)
}

fn which_of(word: &str) -> Option<u32> {
    let words = [
        "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth",
        "tenth",
    ];
    let numbered = [
        "1st", "2nd", "3rd", "4th", "5th", "6th", "7th", "8th", "9th", "10th",
    ];
    [words, numbered]
        .iter()
        .find_map(|list| list.iter().position(|&ordinal| ordinal == word))
        .map(|at| at as u32 + 1)
        .or_else(|| word.parse().ok())
        .filter(|&number| number > 0)
}

pub fn summarize_document(input: &Input, context: &Context) -> Option<Found> {
    if let Some(listed) = last_listed(context) {
        let number = match js::captures(&NUMBERED, &input.text) {
            Some(numbered) => numbered[1].and_then(which_of),
            None => (listed.len() == 1 && js::test(&THAT_ONE, &input.text)).then_some(1),
        };
        if let Some(number) = number {
            return found(
                0.98,
                json!({ "kind": "number", "number": number, "listed": listed }),
            );
        }
    }
    let asked = js::captures(&SUMMARIZE_ASKED, &input.text)?[1]?;
    found(0.97, document_asked(asked)?)
}

// `tools/searchEverything.ts`

macro_rules! all_places {
    () => {
        r"(?:everything|everywhere|(?:all\s+(?:of\s+)?)?my\s+(?:stuff|things))"
    };
}
macro_rules! this_pc {
    () => {
        r"(?:my|this)\s+(?:pc|computer|laptop)"
    };
}
macro_rules! look {
    () => {
        r"^(?:search|look)\s+(?:through\s+|in\s+|on\s+|of\s+)?"
    };
}
macro_rules! what {
    () => {
        r"(?:\s+(?:for|about)\s+(.+))?"
    };
}
macro_rules! polite {
    () => {
        r"(?:\s+(?:please|now|right\s+now|today|tonight|for\s+me|thanks|thank\s+you|a\s+lot|so\s+much|very\s+much|okay|ok|too|also|as\s+well|first|again|quickly|real\s+quick|asap))*"
    };
}

/// Each with the score of what it takes: "... on my pc" gives way to the file search, which takes it at more.
static EVERYTHING: LazyLock<Vec<(Regex, f64)>> = LazyLock::new(|| {
    [
        (concat!(look!(), all_places!(), what!(), "$"), 0.98),
        (concat!(look!(), this_pc!(), what!(), "$"), 0.98),
        // "search my pc payroll"
        (
            concat!(look!(), this_pc!(), r"\s+(?:to\s+find\s+|(?!(?:for|about|and|then|to)\b))(.+)$"),
            0.98,
        ),
        (r"^universal\s+search(?:\s+for)?(?:\s+(.+))?$", 0.98),
        (
            concat!(
                r"^(?:search(?:\s+for)?|find|look\s+(?:for|up)|lookup)\s+(.+?)\s+everywhere(?:\s+(?:on|in)\s+",
                this_pc!(),
                ")?",
                polite!(),
                "$"
            ),
            0.98,
        ),
        (
            concat!(
                r"^(?:search(?:\s+for)?|find|look\s+(?:for|up)|lookup)\s+(.+?)\s+(?:on|in|from)\s+",
                this_pc!(),
                polite!(),
                "$"
            ),
            0.9,
        ),
    ]
    .into_iter()
    .map(|(pattern, score)| (js::regex(pattern), score))
    .collect()
});

patterns! {
    NAMELESS = r"^(?:my|the|a|an|some|any)\s+";
    A_LOOK = r"\b(?:search|look|lookup|find|locate)\b";
    DO_A_SEARCH = r"^(?:do|run|perform)\s+(?:me\s+)?(?:a\s+|another\s+)?(?=search\b)";
    FIND_AND_REPLACE = r"^find\s+and\s+replace\b";
}

/// What a part of a request looks for (without its quotes and the word before it that names no thing), and at what
/// score; None when it is not a search of this PC.
fn taken(text: &str) -> Option<(String, f64)> {
    EVERYTHING.iter().find_map(|(pattern, score)| {
        let found = js::captures(pattern, text)?;
        let query = found[1].unwrap_or_default();
        let query = match js::captures(&QUOTES_AROUND, query) {
            Some(quoted) => quoted[2].unwrap_or_default(),
            None => query,
        };
        let query = js::replace_first(&NAMELESS, query, "");
        Some((query.trim().to_string(), *score))
    })
}

/// A part from its first word of looking on: "maybe search my pc for x" says what to look for from "search".
fn from_verb(part: &str) -> &str {
    match js::find_from(&A_LOOK, &mask_quotes(part), 0) {
        Some((at, _)) if at > 0 => &part[at..],
        _ => part,
    }
}

/// What is looked for, and whether more was asked than is done.
fn looked_for(said: &str) -> Found {
    let unclear = Found {
        score: 0.55,
        slots: json!({ "query": "", "unclear": true }),
    };
    let text = js::replace_first(&DO_A_SEARCH, said, "");
    if js::test(&FIND_AND_REPLACE, &text) {
        return unclear;
    }
    let rest = |query: String| Found {
        score: 0.89,
        slots: json!({ "query": query, "rest": true }),
    };
    // What is in quotes is what is looked for, whatever it says.
    let second = js::find_from(&SECOND_STEP, &mask_quotes(&text), 0);
    let whole = taken(second.map_or(text.as_str(), |(at, _)| text[..at].trim()));
    if let Some((query, score)) = whole {
        return match second {
            None => Found {
                score,
                slots: json!({ "query": query }),
            },
            Some(_) => rest(query),
        };
    }
    // The first part that says what to look for.
    let mut clauses = clauses_of(&text);
    clauses.pop();
    let parts = parts_of(&text);
    clauses
        .into_iter()
        .chain(parts.iter().map(String::as_str))
        .find_map(|part| {
            let (query, _) = taken(part).or_else(|| taken(from_verb(part)))?;
            (!query.is_empty()).then(|| rest(query))
        })
        .unwrap_or(unclear)
}

pub fn search_everything(input: &Input, _context: &Context) -> Option<Found> {
    asks_this_pc(&input.text).then(|| looked_for(&spelled(&input.text)))
}

// `info/define.ts`

macro_rules! what_is {
    () => {
        r"(?:what(?:'s| is)|whats)"
    };
}
macro_rules! a_word {
    () => {
        r"(?:the\s+)?(?:(?:word|term|phrase)\s+)?(?<word>[a-z][a-z' -]*)"
    };
}

lists! {
    DEFINE = [
        concat!(r"^(?:define|defining)\s+", a_word!(), "$"),
        concat!(r"^what does\s+", a_word!(), r"\s+mean$"),
        concat!("^", what_is!(), r"\s+", a_word!(), r"\s+mean$"),
        concat!(
            r"^(?:",
            what_is!(),
            r"\s+)?(?:(?:give me|tell me|show me|get|find|i need|need)\s+)?(?:the\s+)?(?:definition|meaning)\s+(?:of|for)\s+",
            a_word!(),
            "$"
        ),
        concat!(r"^dictionary(?:\s+(?:lookup|look up|definition|search))?(?:\s+(?:for|of))?\s+", a_word!(), "$"),
        concat!(r"^(?:look up|lookup)\s+", a_word!(), r"\s+in\s+(?:the\s+)?dictionary$"),
        concat!(r"^(?:look up|lookup)\s+(?:the\s+)?(?:definition|meaning)\s+(?:of|for)\s+", a_word!(), "$"),
    ];
}

pub fn define(input: &Input, _context: &Context) -> Option<Found> {
    let vocabulary = [
        "define",
        "definition",
        "meaning",
        "dictionary",
        "what",
        "what's",
        "whats",
        "does",
        "mean",
        "lookup",
    ];
    let (tokens, corrected) = correct_tokens(&input.tokens, &vocabulary, |at, count| {
        at < 4 || at + 1 == count
    });
    let text = tokens.join(" ");
    let word = group_of(&DEFINE, &text)?.trim();
    let parts: Vec<&str> = word.split(js::is_space).filter(|p| !p.is_empty()).collect();
    // "what does that mean" is a follow-up that cannot be resolved.
    let not_words = [
        "it", "this", "that", "these", "those", "there", "here", "what", "which",
    ];
    if parts.len() > 3
        || parts.iter().any(|part| not_words.contains(part))
        || word.encode_utf16().count() > 40
    {
        return None;
    }
    found(if corrected { 0.85 } else { 0.95 }, json!({ "word": word }))
}
