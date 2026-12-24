//! Durations: "5 minutes", "an hour and a half", "1h30m".

use super::{is_js_space, is_numberish, number_at, to_pieces, word_at, word_before};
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
const JOINERS: [&str; 8] = ["and", "plus", "then", "or", "uh", "um", "er", "hmm"];

/// Words said before a length or a time that change nothing of it ("and about", "or so", "and another").
const MODIFIERS: [&str; 10] = [
    "about",
    "around",
    "roughly",
    "approximately",
    "another",
    "also",
    "just",
    "like",
    "maybe",
    "so",
];

/// Prepositions before a time, which join a misheard length that was said as a time to it ("5 minuses at 6 pm").
const TIME_PREPOSITIONS: [&str; 9] = ["for", "in", "after", "at", "by", "on", "within", "of", "to"];

/// The words before a misheard length that say it was said as a time and not as a thing ("buy 3 mints").
const BEFORE_A_TIME: [&str; 9] = [
    "for", "in", "after", "at", "by", "within", "set", "timer", "alarm",
];

/// A word of how much of a unit was said ("5", "a", "half of a", "and a half"), or a filler before the unit.
fn is_quantity_word(words: &[String], index: usize) -> bool {
    let word = word_at(words, index);
    // "half of a minute", not "remind me of two tours".
    if word == "of" {
        return fraction(word_before(words, index)).is_some();
    }
    is_numberish(word) || fraction(word).is_some() || JOINERS.contains(&word)
}

/// How a length that was heard off was said.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Heard {
    /// As a time ("for 5 minuses", "roughly 5 minuses").
    Time,
    /// It opens the words that follow "remind me", and may be their subject ("two tours at 6 pm") or a time ("five
    /// minuses about thirty seconds").
    Opening,
    /// Such words that "about" makes a subject ("about two tours").
    Topic,
    /// Anything else ("buy 3 mints").
    Thing,
}

/// The words from `start` to `end` of a length that was heard off.
pub(super) struct Misheard {
    start: usize,
    end: usize,
    kind: Heard,
}

/// The places of the lengths that were heard off: a quantity with a unit that was not understood ("5 minuses", "a
/// minuet and a half"). Only what was heard is read so. `subjects`: the words may go on to say what a reminder is
/// about.
pub(super) fn misheard_lengths(words: &[String], subjects: bool) -> Vec<Misheard> {
    if !reads_exactly() {
        return Vec::new();
    }
    (0..words.len())
        .filter(|&index| near_unit(word_at(words, index)))
        .filter_map(|index| {
            let mut start = index;
            while start > 0 && is_quantity_word(words, start - 1) {
                start -= 1;
            }
            let said_how_much = words[start..index]
                .iter()
                .any(|part| part != "of" && !JOINERS.contains(&part.as_str()));
            if !said_how_much {
                return None;
            }
            let mut after = start;
            let mut about = false;
            while JOINERS.contains(&word_before(words, after))
                || MODIFIERS.contains(&word_before(words, after))
            {
                about |= word_before(words, after) == "about";
                after -= 1;
            }
            let said = word_before(words, after);
            // After a length or a time that is over, only "and" and its like make it one of the same kind ("5 minutes
            // and 30 minuses").
            let finished = unit_ms(said).is_some() || said == "am" || said == "pm";
            // "a timer of 5 minuses" or "to 5 minuses" is a time; after "remind me", "of two tours" is its subject.
            let cued = BEFORE_A_TIME.contains(&said)
                || (!subjects && (said == "of" || said == "to"))
                || (finished
                    && words[after..index]
                        .iter()
                        .any(|part| JOINERS.contains(&part.as_str())));
            let opens = after == 0;
            let kind = if cued || (opens && !subjects) {
                Heard::Time
            } else if !opens {
                Heard::Thing
            } else if about {
                Heard::Topic
            } else {
                Heard::Opening
            };
            // "a minuet and a half", "plus a quarter": the fraction that follows the unit is part of it.
            let mut next = index + 1;
            while JOINERS.contains(&word_at(words, next)) || is_article(word_at(words, next)) {
                next += 1;
            }
            let end = match fraction(word_at(words, next)) {
                Some(_) => next + 1,
                None => index + 1,
            };
            Some(Misheard { start, end, kind })
        })
        .collect()
}

/// Whether the length or time at the words from `start` to `end` was heard only in part: a misheard length lies in it,
/// or joins it ("a minuet and 30 seconds", "5 minuses and about 30 seconds", "for 5 minuses at 6 pm"). No part of it is
/// taken then, as any part may be wrong: it is asked for instead. What stands apart from it ("at 6 pm to buy 3 mints",
/// "in 10 minutes for a mint", "about two tours around 6 pm") is no part of it.
pub(super) fn half_heard(
    misheard: &[Misheard],
    words: &[String],
    start: usize,
    end: usize,
) -> bool {
    misheard.iter().any(|length| {
        if length.start < end && length.end > start {
            return true;
        }
        let before = length.end <= start;
        let between = if before {
            &words[length.end..start]
        } else {
            &words[end..length.start]
        };
        let and = between.iter().any(|word| JOINERS.contains(&word.as_str()));
        // "About" and its like join a time, and words that open "remind me" unless they are its topic. A lone "at" or
        // "for" joins only a time, to what comes after it.
        let modified = matches!(length.kind, Heard::Time | Heard::Opening) || and;
        let prepositioned = (length.kind == Heard::Time && before) || and;
        between.iter().all(|word| {
            let word = word.as_str();
            JOINERS.contains(&word)
                || (length.kind != Heard::Thing
                    && ((modified && MODIFIERS.contains(&word))
                        || (prepositioned && TIME_PREPOSITIONS.contains(&word))))
        })
    })
}

/// The first duration at or after token `from`.
pub fn find_duration(tokens: &[String], from: usize) -> Option<DurationMatch> {
    find_duration_in(tokens, from, false)
}

/// `find_duration`; `subjects` as in `misheard_lengths`.
pub(crate) fn find_duration_in(
    tokens: &[String],
    from: usize,
    subjects: bool,
) -> Option<DurationMatch> {
    let pieces = to_pieces(tokens);
    let words: Vec<String> = pieces.iter().map(|piece| piece.word.clone()).collect();
    let mut misheard = misheard_lengths(&words, subjects);
    let mut index = 0;
    while let Some(piece) = pieces.get(index) {
        let found = (piece.first >= from)
            .then(|| scan_duration(&words, index))
            .flatten();
        if let Some((ms, end)) = found
            && let Some(last) = end.checked_sub(1).and_then(|at| pieces.get(at))
        {
            if !half_heard(&misheard, &words, index, end) {
                return Some(DurationMatch {
                    ms,
                    start: piece.first,
                    end: last.last + 1,
                });
            }
            // What joins this one is half heard as well; one that stands apart from both is still found.
            misheard.push(Misheard {
                start: index,
                end,
                kind: Heard::Time,
            });
            index = end;
            continue;
        }
        index += 1;
    }
    None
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
