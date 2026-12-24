//! `src/main/commands/productivity/timer.ts`.

use std::sync::LazyLock;

use fancy_regex::Regex;
use serde_json::{Value, json};

use super::scheduled::{CANCEL_VERBS, TIMER, parse_manage};
use super::shared::{capitalize, match_set_verb, number, pending_question, restore_case};
use crate::commands::time::{
    DurationMatch, find_duration, is_match, parse_duration, regex, word_at,
};
use crate::commands::words::{find_number, reads_exactly, strip_articles};
use crate::commands::{Context, Found, Input};

/// The answer to "How long?": "five minutes", "make it five minutes", or a number alone, which means minutes ("five").
fn answered_duration(text: &str) -> Option<f64> {
    let answer = text.strip_prefix("make it ").unwrap_or(text);
    let words: Vec<String> = answer.split(' ').map(str::to_string).collect();
    match find_number(&words, 0) {
        Some(number) if number.start == 0 && number.end == words.len() && number.value > 0.0 => {
            Some(number.value * 60_000.0)
        }
        _ => parse_duration(answer),
    }
}

const MAX_LABEL_LENGTH: usize = 60;

const START_VERBS: &[&str] = &[
    "set", "start", "create", "make", "begin", "run", "add", "put", "launch", "new",
];
const FILLERS: &[&str] = &["me", "the", "my", "new", "another", "quick", "our", "up"];
const ARTICLES: &[&str] = &["a", "an"];
const DURATION_PREPOSITIONS: &[&str] = &["for", "in", "of", "to"];
const LABEL_MARKERS: &[&str] = &["called", "named", "labeled", "labelled", "titled", "for"];

static TIME_LEFT_WITH_NOUN: LazyLock<Regex> = LazyLock::new(|| {
    regex(
        r"(?<![A-Za-z0-9_])(?:how (?:much )?(?:time|longer)|how long|how many (?:minutes|seconds|hours)|time (?:left|remaining)|(?:left|remaining) (?:on|in|for))(?![A-Za-z0-9_])",
    )
});
static TIME_LEFT_ALONE: LazyLock<Regex> = LazyLock::new(|| {
    regex(
        r"^(?:how (?:much )?(?:time|longer)(?: is| do i have)?(?: left| remaining)?|how long(?: is)? (?:left|remaining)|(?:what(?:'s| is) )?(?:the )?time (?:left|remaining)|how many (?:minutes|seconds) (?:are )?left)$",
    )
});

fn search_noun(tokens: &[String], from: usize, count: usize) -> Option<usize> {
    let end = tokens.len().min(from + count);
    (from..end).find(|&index| TIMER.is_singular(&tokens[index]))
}

struct Start {
    duration_ms: Option<f64>,
    label: Option<String>,
    score: f64,
}

/// The longest prefix of at most `max` UTF-16 units.
fn cut(text: &str, max: usize) -> String {
    let mut units = 0;
    text.chars()
        .take_while(|c| {
            units += c.len_utf16();
            units <= max
        })
        .collect()
}

/// "set a timer for 5 minutes", "5 minute timer", "timer for 30 seconds called pasta".
fn parse_start(input: &Input) -> Option<Start> {
    let tokens = &input.tokens;
    let verb = match_set_verb(&input.text, START_VERBS);
    let mut index = usize::from(verb.is_some());
    while FILLERS.contains(&word_at(tokens, index)) {
        index += 1;
    }

    let lead_first = find_duration(tokens, index).filter(|lead| {
        lead.start == index
            || (lead.start == index + 1 && ARTICLES.contains(&word_at(tokens, index)))
    });
    let mut before: Option<DurationMatch> = None;
    let mut noun_at = None;
    if let Some(lead) = lead_first {
        noun_at = search_noun(tokens, lead.end, if verb.is_none() { 1 } else { 3 });
        if noun_at.is_some() {
            before = Some(lead);
        }
    }
    let noun_at =
        noun_at.or_else(|| search_noun(tokens, index, if verb.is_none() { 2 } else { 5 }))?;
    // Heard with no "set" before it, only the length and words like "a" may lead "timer": "sat timer ..." is a near miss
    // of "set", not a timer called "Sat".
    if reads_exactly() && verb.is_none() {
        let in_length = |at: usize| before.is_some_and(|d| at >= d.start && at < d.end);
        let led = tokens[..noun_at].iter().enumerate().all(|(at, token)| {
            in_length(at) || ARTICLES.contains(&token.as_str()) || FILLERS.contains(&token.as_str())
        });
        if !led {
            return None;
        }
    }

    let duration = before.or_else(|| find_duration(tokens, noun_at + 1));
    if verb.is_none() && duration.is_none() {
        return None;
    }
    let mut confidence = match verb {
        None => 90,
        Some(true) => 95,
        Some(false) => 91,
    };
    if !TIMER.is_exact(&tokens[noun_at]) {
        confidence -= 4;
    }

    let mut used: Vec<bool> = tokens
        .iter()
        .enumerate()
        .map(|(at, token)| {
            at < index
                || at == noun_at
                || (at < noun_at
                    && (ARTICLES.contains(&token.as_str()) || FILLERS.contains(&token.as_str())))
        })
        .collect();
    if let Some(duration) = duration {
        used[duration.start..duration.end].fill(true);
        if let Some(before) = duration.start.checked_sub(1)
            && DURATION_PREPOSITIONS.contains(&word_at(tokens, before))
        {
            used[before] = true;
        }
    }
    let unused: Vec<usize> = (0..tokens.len()).filter(|&at| !used[at]).collect();
    let marker = unused
        .iter()
        .position(|&at| LABEL_MARKERS.contains(&tokens[at].as_str()));
    let label_at: Vec<usize> = match marker {
        Some(marker) if marker + 1 < unused.len() => unused[marker + 1..].to_vec(),
        _ => unused.into_iter().filter(|&at| at < noun_at).collect(),
    };
    let words: Vec<&str> = label_at.iter().map(|&at| tokens[at].as_str()).collect();
    let joined = words.join(" ");
    let label_text = strip_articles(&joined);
    let label = (!label_text.is_empty()).then(|| {
        cut(
            &capitalize(&restore_case(&input.raw, label_text)),
            MAX_LABEL_LENGTH,
        )
    });

    Some(Start {
        duration_ms: duration.map(|d| d.ms),
        label,
        score: f64::from(if duration.is_none() { 70 } else { confidence }) / 100.0,
    })
}

fn start_slots(duration_ms: Option<f64>, label: Option<String>) -> Value {
    let duration_ms = duration_ms.map_or(Value::Null, number);
    let mut slots = json!({ "action": "start", "durationMs": duration_ms });
    if let Some(label) = label {
        slots["label"] = Value::String(label);
    }
    slots
}

pub(super) fn match_timer(input: &Input, context: &Context) -> Option<Found> {
    let text = &input.text;
    let list = |score| Found {
        score,
        slots: json!({ "action": "list" }),
    };
    if input.tokens.iter().any(|token| TIMER.is(token)) {
        if is_match(&TIME_LEFT_WITH_NOUN, text) {
            return Some(list(0.92));
        }
        if let Some(manage) = parse_manage(text, &TIMER, CANCEL_VERBS) {
            return Some(manage.found(0.95));
        }
        let start = parse_start(input)?;
        return Some(Found {
            score: start.score,
            slots: start_slots(start.duration_ms, start.label),
        });
    }

    if is_match(&TIME_LEFT_ALONE, text) {
        return Some(list(0.7));
    }

    let asked = pending_question(context, "timer", "timer-duration")?;
    let duration_ms = answered_duration(text)?;
    let label = asked.get("label").and_then(Value::as_str);
    Some(Found {
        score: 0.6,
        slots: start_slots(Some(duration_ms), label.map(str::to_string)),
    })
}
