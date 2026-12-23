//! Durations: "5 minutes", "an hour and a half", "1h30m".

use super::{is_js_space, is_numberish, number_at, to_pieces, word_at};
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

const SHORT_UNITS: [&str; 3] = ["mins", "secs", "hrs"];

/// A unit that was heard a letter or two off ("minuses", "secants", "mints").
fn near_unit(word: &str) -> bool {
    let length = word.encode_utf16().count();
    if length < 4 || unit_ms(word).is_some() {
        return false;
    }
    let first = word.chars().next();
    // The short forms are read a letter off only with their first letter ("mints" is "mins", "tins" is no unit).
    if SHORT_UNITS
        .iter()
        .any(|name| first == name.chars().next() && levenshtein(word, name, 1) <= 1)
    {
        return true;
    }
    FUZZY_UNITS.iter().any(|(name, _)| {
        let distance = levenshtein(word, name, 2);
        // Two off is a likeness only for a long word ("house" is no "hours").
        distance <= 1 || (distance == 2 && length >= 6 && first == name.chars().next())
    })
}

/// A word that may stand between a misheard length and what belongs to it ("a minuet and 30 seconds").
const JOINERS: [&str; 7] = ["and", "plus", "then", "uh", "um", "er", "hmm"];

/// A word of how much of a unit was said ("5", "a", "half an", "and a half"), or a filler before the unit.
fn is_quantity_word(word: &str) -> bool {
    is_numberish(word) || fraction(word).is_some() || word == "of" || JOINERS.contains(&word)
}

/// The places of the lengths that were heard off: a quantity with a unit that was not understood ("5 minuses", "a
/// minuet"). Only what was heard is read so.
fn misheard_lengths(words: &[String]) -> Vec<(usize, usize)> {
    if !reads_exactly() {
        return Vec::new();
    }
    (0..words.len())
        .filter(|&index| near_unit(word_at(words, index)))
        .filter_map(|index| {
            let mut start = index;
            while start > 0 && is_quantity_word(word_at(words, start - 1)) {
                start -= 1;
            }
            words[start..index]
                .iter()
                .any(|part| part != "of" && !JOINERS.contains(&part.as_str()))
                .then_some((start, index + 1))
        })
        .collect()
}

/// Whether the length or time at the words from `start` to `end` was heard only in part: a misheard length lies in it,
/// or joins it ("a minuet and 30 seconds", "5 minutes and 30 mints"). No part of it is taken then, as any part may be
/// wrong: it is asked for instead. What stands apart from it ("at 6 pm to buy 3 mints") is no part of it.
pub(super) fn half_heard(words: &[String], start: usize, end: usize) -> bool {
    misheard_lengths(words).iter().any(|&(from, to)| {
        if from < end && to > start {
            return true;
        }
        let between = if to <= start {
            &words[to..start]
        } else {
            &words[end..from]
        };
        between.iter().all(|word| JOINERS.contains(&word.as_str()))
    })
}

/// The first duration at or after token `from`.
pub fn find_duration(tokens: &[String], from: usize) -> Option<DurationMatch> {
    let pieces = to_pieces(tokens);
    let words: Vec<String> = pieces.iter().map(|piece| piece.word.clone()).collect();
    let (index, found, end) = pieces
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
            Some((index, found, end))
        })?;
    (!half_heard(&words, index, end)).then_some(found)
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
