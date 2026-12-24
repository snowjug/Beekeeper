//! Meetings and the routine of a day: the matcher of `src/main/commands/tools/routines.ts` and `routinesWords.ts`, ported
//! as a guard for the notes.

use std::sync::LazyLock;

use fancy_regex::Regex;
use serde_json::{Value, json};

use super::shared::restore_case;
use crate::commands::time::{is_match, parse_duration, regex};
use crate::commands::{Context, Found, Input};

const THE_MEETING: &str = r"(?:(?:a|an|the|my|this|our)\s+)?meeting";
const NOTE_WORDS: &str =
    r"^(?:add\s+(?:a\s+)?)?(?:meeting\s+note|note\s+(?:for|in)\s+(?:the|this)\s+meeting)";

static START: LazyLock<Regex> = LazyLock::new(|| {
    regex(&format!(
        r"^(?:(?:start|begin)\s+{THE_MEETING}(?:\s+(?:mode|notes))?|(?:start|begin)\s+taking\s+meeting\s+notes|meeting\s+mode|i(?:'m| am)\s+(?:now\s+)?(?:in|joining)\s+a\s+meeting)(?:\s+(?:for|lasting)\s+(?<time>.+))?$"
    ))
});
static END: LazyLock<Regex> = LazyLock::new(|| {
    regex(
        r"^(?:(?:end|finish|stop|wrap\s+up)\s+(?:(?:the|my|this|our)\s+)?meeting(?:\s+(?:mode|notes))?|(?:the\s+)?meeting(?:'s|\s+is)?\s+(?:over|done|finished|ended))$",
    )
});
static SHOW: LazyLock<Regex> = LazyLock::new(|| {
    regex(
        r"^(?:(?:show|read|list)\s+(?:me\s+)?|what(?:'s| is| are)\s+(?:in\s+)?)?(?:(?:the|my|this)\s+)?meeting\s+(?:notes|actions|action\s+items)(?:\s+so\s+far)?$",
    )
});
static WRAP: LazyLock<Regex> = LazyLock::new(|| {
    regex(
        r"^(?:(?:wrap\s+up|sum\s+up|summari[sz]e)\s+(?:my\s+|the\s+)?day|(?:(?:give|show)\s+me\s+)?(?:(?:an?|my|the)\s+)?(?:end[\s-]of[\s-](?:the[\s-])?day|day[\s-]end)(?:\s+(?:summary|wrap[\s-]?up|review))?|(?:my\s+)?day\s+wrap[\s-]?up)$",
    )
});
static ACTION: LazyLock<Regex> = LazyLock::new(|| {
    regex(
        r"^(?:add\s+(?:an?\s+)?)?(?:action\s+item|meeting\s+action(?:\s+item)?)(?:\s+for\s+(?:the|this)\s+meeting)?(?:\s*[:,-]\s*|\s+)(?<body>.+)$",
    )
});
/// The ways of a meeting note, the first one that matches.
static NOTES: LazyLock<[Regex; 5]> = LazyLock::new(|| {
    [
        // After a colon, a comma or a spaced dash, any words are the note.
        regex(&format!(
            r"{NOTE_WORDS}(?:\s*[:,]\s*|\s+-\s*|-\s+)(?<body>\S.*)$"
        )),
        regex(&format!(
            r"{NOTE_WORDS}\s+(?!(?:taking|apps?|templates?|software)(?![A-Za-z0-9_]))(?<body>[^\s:,-].*)$"
        )),
        regex(r"^(?:add|put|write)\s+(?<body>.+?)\s+(?:to|in|into)\s+(?:the\s+)?meeting\s+notes$"),
        regex(
            r"^(?:add|put|write)\s+(?:to|in|into)\s+(?:the\s+)?meeting\s+notes(?:\s*[:,-]\s*|\s+)(?<body>.+)$",
        ),
        regex(r"^meeting\s+notes\s*:\s*(?<body>.+)$"),
    ]
});
/// The button of a meeting summary, which would else be read as a reminder at the time of the meeting.
static REMIND: LazyLock<Regex> = LazyLock::new(|| {
    regex(
        r"^remind me about (?:the )?action item ([0-9]{1,3}) of the ((?:[a-z]{3} [0-9]{1,2} )?[0-9]{1,2}:[0-9]{2}(?::[0-9]{2}(?:\.[0-9]{1,3})?)? ?[ap]\.?m\.?(?: #[0-9]{1,6}(?:-[0-9a-f]{6})?)?) meeting$",
    )
});

fn body<'t>(pattern: &Regex, text: &'t str) -> Option<&'t str> {
    Some(pattern.captures(text).ok()??.name("body")?.as_str())
}

/// The slots (without `said`) and the score.
fn parse_routine(input: &Input) -> Option<(Value, f64)> {
    let text = input.text.as_str();
    if let Ok(Some(remind)) = REMIND.captures(text) {
        let item: u32 = remind.get(1)?.as_str().parse().ok()?;
        let meeting = remind.get(2)?.as_str();
        return Some((
            json!({ "action": "remind", "item": item, "meeting": meeting }),
            0.99,
        ));
    }
    if let Ok(Some(start)) = START.captures(text) {
        let mut slots = json!({ "action": "start" });
        if let Some(said) = start.name("time") {
            let ms = parse_duration(said.as_str())?;
            slots["durationMs"] = super::shared::number(ms);
        }
        return Some((slots, 0.96));
    }
    for (pattern, action) in [(&END, "end"), (&SHOW, "show"), (&WRAP, "wrap")] {
        if is_match(pattern, text) {
            return Some((json!({ "action": action }), 0.96));
        }
    }
    let (action, said) = body(&ACTION, text)
        .map(|said| ("action", said))
        .or_else(|| {
            let said = NOTES.iter().find_map(|pattern| body(pattern, text))?;
            Some(("note", said))
        })?;
    // The words are read in lower case; the note is kept as it was said.
    let said = restore_case(&input.raw, said);
    Some((json!({ "action": action, "body": said }), 0.96))
}

pub(super) fn match_routines(input: &Input, _context: &Context) -> Option<Found> {
    let (mut slots, score) = parse_routine(input)?;
    slots["said"] = Value::from(input.raw.as_str());
    Some(Found { score, slots })
}
