//! Durations: "5 minutes", "an hour and a half", "1h30m".

use super::{is_js_space, number_at, to_pieces, word_at};
use crate::commands::words::{levenshtein, reads_exactly};

const SECOND: f64 = 1_000.0;
const MINUTE: f64 = 60.0 * SECOND;
const HOUR: f64 = 60.0 * MINUTE;
const DAY: f64 = 24.0 * HOUR;

const LEAD_WORDS: &[&str] = &["for", "in", "after", "about", "around", "within"];

const FUZZY_UNITS: [(&str, f64); 5] = [
    ("minutes", MINUTE),
    ("minute", MINUTE),
    ("seconds", SECOND),
    ("second", SECOND),
    ("hours", HOUR),
];

pub(super) fn unit_ms(word: &str) -> Option<f64> {
    let exact = match word {
        "s" | "sec" | "secs" | "second" | "seconds" => Some(SECOND),
        "m" | "min" | "mins" | "minute" | "minutes" => Some(MINUTE),
        "h" | "hr" | "hrs" | "hour" | "hours" => Some(HOUR),
        "day" | "days" => Some(DAY),
        "week" | "weeks" => Some(7.0 * DAY),
        _ => None,
    };
    if exact.is_some() || word.encode_utf16().count() < 5 || reads_exactly() {
        return exact;
    }
    FUZZY_UNITS
        .iter()
        .find(|(name, _)| word.starts_with(&name[..1]) && levenshtein(word, name, 1) <= 1)
        .map(|&(_, ms)| ms)
}

fn fraction(word: &str) -> Option<f64> {
    match word {
        "half" => Some(0.5),
        "quarter" => Some(0.25),
        _ => None,
    }
}

/// "and a half" or "and a quarter" after a quantity or a unit: its value and the index after it.
fn fraction_after(words: &[String], index: usize) -> Option<(f64, usize)> {
    if word_at(words, index) != "and" {
        return None;
    }
    let next = if word_at(words, index + 1) == "a" {
        index + 2
    } else {
        index + 1
    };
    Some((fraction(word_at(words, next))?, next + 1))
}

pub(super) fn is_article(word: &str) -> bool {
    word == "a" || word == "an"
}

struct Part {
    ms: f64,
    end: usize,
    unit: f64,
}

/// One "<quantity> <unit>" group: "5 minutes", "an hour", "half an hour", "2 and a half hours".
fn scan_part(words: &[String], index: usize) -> Option<Part> {
    let mut cursor = index;
    if is_article(word_at(words, cursor)) && fraction(word_at(words, cursor + 1)).is_some() {
        cursor += 1;
    }

    if let Some(part) = fraction(word_at(words, cursor)) {
        cursor += 1;
        if word_at(words, cursor) == "of" {
            cursor += 1;
        }
        if is_article(word_at(words, cursor)) {
            cursor += 1;
        }
        let unit = unit_ms(word_at(words, cursor))?;
        return Some(Part {
            ms: part * unit,
            end: cursor + 1,
            unit,
        });
    }

    let mut value =
        if is_article(word_at(words, cursor)) && unit_ms(word_at(words, cursor + 1)).is_some() {
            cursor += 1;
            1.0
        } else {
            let (value, end) = number_at(words, cursor)?;
            cursor = end;
            value
        };

    let lead = fraction_after(words, cursor);
    if let Some((part, end)) = lead {
        value += part;
        cursor = end;
    }
    let unit = unit_ms(word_at(words, cursor))?;
    cursor += 1;

    let mut ms = value * unit;
    if lead.is_none()
        && let Some((part, end)) = fraction_after(words, cursor)
    {
        ms += part * unit;
        cursor = end;
    }
    Some(Part {
        ms,
        end: cursor,
        unit,
    })
}

/// Sums consecutive parts ("1 hour 30 minutes"); a trailing bare number reads as the next smaller unit.
fn scan_duration(words: &[String], index: usize) -> Option<(f64, usize)> {
    let Part {
        mut ms,
        mut end,
        mut unit,
    } = scan_part(words, index)?;
    loop {
        let next = if word_at(words, end) == "and" {
            end + 1
        } else {
            end
        };
        if let Some(part) = scan_part(words, next) {
            ms += part.ms;
            end = part.end;
            unit = part.unit;
            continue;
        }
        let smaller = if unit == HOUR {
            MINUTE
        } else if unit == MINUTE {
            SECOND
        } else {
            return Some((ms, end));
        };
        match number_at(words, next) {
            Some((value, after))
                if value.fract() == 0.0
                    && (1.0..=59.0).contains(&value)
                    && unit_ms(word_at(words, after)).is_none() =>
            {
                ms += value * smaller;
                end = after;
                unit = smaller;
            }
            _ => return Some((ms, end)),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DurationMatch {
    /// Length in milliseconds.
    pub ms: f64,
    /// Index of its first token, and after its last.
    pub start: usize,
    pub end: usize,
}

/// Words that may stand between two parts of one length, as it is said.
const BETWEEN_PARTS: [&str; 6] = ["and", "uh", "um", "er", "erm", "hmm"];

/// A unit that was heard a letter or two off ("minuses", "secants"): the number before it began a length that was not
/// understood.
fn near_unit(word: &str) -> bool {
    if word.encode_utf16().count() < 4 || unit_ms(word).is_some() {
        return false;
    }
    FUZZY_UNITS.iter().any(|(name, _)| {
        let distance = levenshtein(word, name, 2);
        distance <= 1 || (distance == 2 && word.chars().next() == name.chars().next())
    })
}

/// Whether a length of time starts in the middle of one that was not understood ("5 minuses 30 seconds", "5 minuses uh
/// and 30 seconds"): a number with a unit that was heard off stands just before it.
fn cut_short(words: &[String], index: usize) -> bool {
    let Some(mut at) = index.checked_sub(1) else {
        return false;
    };
    while BETWEEN_PARTS.contains(&word_at(words, at)) {
        let Some(before) = at.checked_sub(1) else {
            return false;
        };
        at = before;
    }
    near_unit(word_at(words, at))
        && at
            .checked_sub(1)
            .is_some_and(|before| number_at(words, before).is_some())
}

/// The first duration at or after token `from`.
pub fn find_duration(tokens: &[String], from: usize) -> Option<DurationMatch> {
    let pieces = to_pieces(tokens);
    let words: Vec<String> = pieces.iter().map(|piece| piece.word.clone()).collect();
    let (index, found) = pieces
        .iter()
        .enumerate()
        .filter(|(_, piece)| piece.first >= from)
        .find_map(|(index, piece)| {
            let (ms, end) = scan_duration(&words, index)?;
            let last = pieces.get(end.checked_sub(1)?)?;
            let found = DurationMatch {
                ms,
                start: piece.first,
                end: last.last + 1,
            };
            Some((index, found))
        })?;
    // Heard, the end of a length is not all of it: it is asked for rather than started short.
    (!(reads_exactly() && cut_short(&words, index))).then_some(found)
}

/// A whole text that is a duration ("5 minutes", "90 secs", "1h30m"), in milliseconds.
pub fn parse_duration(text: &str) -> Option<f64> {
    let tokens: Vec<&str> = text.split(is_js_space).collect();
    let words: Vec<String> = to_pieces(&tokens).into_iter().map(|p| p.word).collect();
    let mut start = 0;
    while LEAD_WORDS.contains(&word_at(&words, start)) {
        start += 1;
    }
    let (ms, mut end) = scan_duration(&words, start)?;
    if word_at(&words, end) == "from" && word_at(&words, end + 1) == "now" {
        end += 2;
    } else if word_at(&words, end) == "later" {
        end += 1;
    }
    (end == words.len()).then_some(ms)
}
