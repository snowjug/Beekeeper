//! What the productivity matchers share: the parsing of `src/main/commands/productivity/shared.ts`.

use icu_normalizer::ComposingNormalizerBorrowed;
use serde_json::{Value, json};

use crate::commands::time::{
    Unmarked, find_clock_time, find_duration_in, is_day_word, is_js_space, parse_duration, word_at,
    word_before,
};
use crate::commands::words::{levenshtein, match_leading_verb, reads_exactly};
use crate::commands::{Context, Input};

/// A question the user was asked stays answerable for this long.
const FOLLOW_UP_WINDOW_MS: i64 = 2 * 60 * 1000;

const RELATIVE_MARKERS: &[&str] = &["in", "after", "within"];
const REPEAT_WORDS: &[&str] = &["daily", "weekly", "hourly", "monthly", "yearly", "nightly"];
const REPEAT_UNITS: &[&str] = &[
    "day",
    "morning",
    "afternoon",
    "evening",
    "night",
    "week",
    "weekday",
    "weekend",
    "month",
    "year",
    "hour",
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
    "sunday",
];
const LEADING_FILLER: &[&str] = &["to", "and", "then", "also"];
const DANGLING: &[&str] = &[
    "at", "by", "on", "in", "for", "around", "about", "till", "until", "before", "after", "within",
    "to", "of", "from", "and", "then", "the", "a", "an", "that", "is", "are",
];

/// A number as the app's JSON writes it: a whole one without a fraction.
pub(super) fn number(value: f64) -> Value {
    if value.fract() == 0.0 && value.abs() <= 9_007_199_254_740_992.0 {
        json!(value as i64)
    } else {
        json!(value)
    }
}

pub(super) fn capitalize(text: &str) -> String {
    let mut chars = text.chars();
    match chars.next() {
        // As `charAt(0)`, which gives half of a character outside the basic plane: it stays as it is.
        Some(first) if first.len_utf16() == 1 => first.to_uppercase().chain(chars).collect(),
        _ => text.to_string(),
    }
}

fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

/// The text as typed for `phrase` (lower case, single spaced), so names and acronyms keep their capitals.
pub(super) fn restore_case(raw: &str, phrase: &str) -> String {
    if phrase.is_empty() {
        return String::new();
    }
    let mut flat = String::new();
    for c in ComposingNormalizerBorrowed::new_nfkc()
        .normalize(raw)
        .chars()
    {
        match c {
            '\u{2018}' | '\u{2019}' | '\u{201b}' => flat.push('\''),
            '\u{201c}' | '\u{201d}' => flat.push('"'),
            '\u{2013}' | '\u{2014}' => flat.push('-'),
            c if is_js_space(c) => {
                if !flat.ends_with(' ') {
                    flat.push(' ');
                }
            }
            other => flat.push(other),
        }
    }
    let lower = flat.to_lowercase();
    if utf16_len(&lower) != utf16_len(&flat) {
        return phrase.to_string();
    }
    let (at, length) = match lower.find(phrase) {
        Some(at) => (at, utf16_len(phrase)),
        // "youtube" is also how "you tube" is read (`normalize`): what was written is then two words.
        None => match written_apart(&lower, phrase) {
            Some((from, to)) => (from, utf16_len(&lower[from..to])),
            None => return phrase.to_string(),
        },
    };
    let start = utf16_len(&lower[..at]);
    let units: Vec<u16> = flat.encode_utf16().skip(start).take(length).collect();
    String::from_utf16_lossy(&units)
}

/// Where a phrase that says "youtube" was written, perhaps as "you tube".
fn written_apart(lower: &str, phrase: &str) -> Option<(usize, usize)> {
    if !phrase.contains("youtube") {
        return None;
    }
    let pattern = phrase
        .split("youtube")
        .map(fancy_regex::escape)
        .collect::<Vec<_>>()
        .join("you ?tube");
    let found = fancy_regex::Regex::new(&pattern).ok()?.find(lower).ok()??;
    Some((found.start(), found.end()))
}

/// The context of the previous turn when `command` asked a question there (`awaiting` names it) and the answer is still
/// welcome.
pub(super) fn pending_question<'a>(
    context: &Context<'a>,
    command: &str,
    awaiting: &str,
) -> Option<&'a Value> {
    let turn = context.turns.last()?;
    if turn.command_id.as_deref() != Some(command) || context.now - turn.at > FOLLOW_UP_WINDOW_MS {
        return None;
    }
    (turn.context.get("awaiting").and_then(Value::as_str) == Some(awaiting))
        .then_some(&turn.context)
}

/// A leading "set", "create" ... (or a slip such as "sett"): whether it was written right.
pub(super) fn match_set_verb(text: &str, verbs: &[&str]) -> Option<bool> {
    if let Some(hit) = match_leading_verb(text, verbs) {
        return Some(hit.exact);
    }
    // Heard words are never read as a slip: "sat a timer" is not "set a timer".
    if reads_exactly() {
        return None;
    }
    let first = text.split(' ').next().unwrap_or("");
    let slip = (3..=4).contains(&utf16_len(first))
        && first.starts_with('s')
        && levenshtein(first, "set", 1) <= 1;
    slip.then_some(false)
}

/// "in 10 minutes", "after an hour", "10 minutes from now" or "later", or "for 10 minutes" as the first words: the
/// length and its tokens. `subjects` as in `misheard_lengths`.
fn find_relative_time(tokens: &[String], subjects: bool) -> Option<(f64, Vec<usize>)> {
    let mut from = 0;
    loop {
        let found = find_duration_in(tokens, from, subjects)?;
        let before = word_before(tokens, found.start);
        let cued = RELATIVE_MARKERS.contains(&before) || (before == "for" && found.start == 1);
        let tail =
            if word_at(tokens, found.end) == "from" && word_at(tokens, found.end + 1) == "now" {
                2
            } else if word_at(tokens, found.end) == "later" {
                1
            } else {
                0
            };
        if cued || tail > 0 {
            let start = if cued { found.start - 1 } else { found.start };
            return Some((found.ms, (start..found.end + tail).collect()));
        }
        from = found.end;
    }
}

pub(super) struct ScheduleTime {
    /// Milliseconds since the epoch.
    pub at: f64,
    /// Indices of the tokens of the time.
    pub consumed: Vec<usize>,
}

/// The relative or clock time in a sentence; the one that comes first wins. `subjects`: the words may go on to say
/// what a reminder is about.
pub(super) fn find_schedule_time(
    tokens: &[String],
    context: &Context,
    unmarked: Unmarked,
    subjects: bool,
) -> Option<ScheduleTime> {
    let relative = find_relative_time(tokens, subjects);
    let clock = find_clock_time(tokens, context, unmarked, subjects);
    let first = |consumed: &[usize]| consumed.iter().copied().min().unwrap_or(usize::MAX);
    if let Some((ms, consumed)) = relative
        && clock
            .as_ref()
            .is_none_or(|clock| first(&consumed) <= first(&clock.consumed))
    {
        return Some(ScheduleTime {
            at: context.now as f64 + ms,
            consumed,
        });
    }
    clock.map(|clock| ScheduleTime {
        at: clock.at as f64,
        consumed: clock.consumed,
    })
}

/// A day word that opens or closes the request: its index and the word.
pub(super) fn find_day_word(tokens: &[String]) -> Option<(usize, &str)> {
    [Some(0), tokens.len().checked_sub(1)]
        .into_iter()
        .flatten()
        .filter_map(|index| Some((index, tokens.get(index)?.as_str())))
        .find(|(_, word)| is_day_word(word))
}

/// The time in a short answer to "When should I remind you?" ("at 5pm", "in 10 minutes", "9"), for a `day` named
/// before.
pub(super) fn find_answered_time(
    input: &Input,
    context: &Context,
    day: Option<&str>,
    unmarked: Unmarked,
) -> Option<f64> {
    // "make it seven"
    let said = if input.text.starts_with("make it ") {
        input.tokens.get(2..).unwrap_or_default()
    } else {
        &input.tokens[..]
    };
    let mut tokens = said.to_vec();
    tokens.extend(day.map(str::to_string));
    let found = find_schedule_time(&tokens, context, unmarked, false).or_else(|| {
        if said.len() != 1 {
            return None;
        }
        tokens.insert(0, "at".to_string());
        find_schedule_time(&tokens, context, unmarked, false)
    });
    if let Some(found) = found {
        return Some(found.at);
    }
    parse_duration(&said.join(" "))
        .filter(|&ms| ms > 0.0)
        .map(|ms| context.now as f64 + ms)
}

/// The indices of the words that ask for a repeat ("every day", "daily").
pub(super) fn find_repetition(tokens: &[String]) -> Vec<usize> {
    let mut found = Vec::new();
    for (index, token) in tokens.iter().enumerate() {
        if REPEAT_WORDS.contains(&token.as_str()) {
            found.push(index);
        } else if token == "every" || token == "each" {
            let skip = usize::from(word_at(tokens, index + 1) == "other");
            if REPEAT_UNITS.contains(&word_at(tokens, index + 1 + skip)) {
                found.extend(index..index + 2 + skip);
            }
        }
    }
    found
}

/// What is left once the time words are cut out: connecting words at both ends dropped, capitals restored.
pub(super) fn remaining_text(raw: &str, tokens: &[String], consumed: &[usize]) -> String {
    let mut kept: Vec<usize> = (0..tokens.len())
        .filter(|index| !consumed.contains(index))
        .collect();
    let leading = kept
        .iter()
        .take_while(|&&index| LEADING_FILLER.contains(&tokens[index].as_str()))
        .count();
    kept.drain(..leading);
    while kept
        .last()
        .is_some_and(|&index| DANGLING.contains(&tokens[index].as_str()))
    {
        kept.pop();
    }
    kept.chunk_by(|a, b| a + 1 == *b)
        .map(|run| {
            let words: Vec<&str> = run.iter().map(|&index| tokens[index].as_str()).collect();
            restore_case(raw, &words.join(" "))
        })
        .collect::<Vec<_>>()
        .join(" ")
}
