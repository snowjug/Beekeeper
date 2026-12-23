//! The times that a request names: the port of `src/main/commands/timeparse.ts`. As there, the typo tolerance of the
//! unit and day words is the same whether the words were typed or heard.

mod clock;
mod duration;

use std::sync::LazyLock;

use fancy_regex::Regex;

use super::words::find_number;

pub use clock::{ClockTime, Unmarked, find_clock_time, is_day_word};
pub(crate) use duration::find_duration_in;
pub use duration::{DurationMatch, find_duration, parse_duration};

/// A pattern of a command matcher.
pub(super) fn regex(pattern: &str) -> Regex {
    Regex::new(pattern).expect("a pattern of a command matcher")
}

/// Whether the pattern matches; a match that gives up on backtracking counts as none.
pub(super) fn is_match(pattern: &Regex, text: &str) -> bool {
    pattern.is_match(text).unwrap_or(false)
}

/// JavaScript's `\s`, which `char::is_whitespace` is not quite.
pub(super) fn is_js_space(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

/// The token at `index`, or "" when there is none.
pub(super) fn word_at(words: &[String], index: usize) -> &str {
    words.get(index).map_or("", String::as_str)
}

/// The token before `index`, or "" when there is none.
pub(super) fn word_before(words: &[String], index: usize) -> &str {
    index.checked_sub(1).map_or("", |i| word_at(words, i))
}

struct Piece {
    word: String,
    /// The first and last token it came from (glued ones such as "5min" share one).
    first: usize,
    last: usize,
}

static GLUED_PARTS: LazyLock<Regex> = LazyLock::new(|| regex(r"[0-9]+(?:[.:][0-9]+)?|[a-z]+"));
static CLOCK_LIKE: LazyLock<Regex> =
    LazyLock::new(|| regex(r"^(?:[0-9]{1,2}(?:[:.][0-9]{2})?|oclock)$"));
static NUMERAL: LazyLock<Regex> = LazyLock::new(|| regex(r"^(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)$"));

const NUMBER_WORDS: &[&str] = &[
    "zero",
    "one",
    "two",
    "three",
    "four",
    "five",
    "six",
    "seven",
    "eight",
    "nine",
    "ten",
    "eleven",
    "twelve",
    "thirteen",
    "fourteen",
    "fifteen",
    "sixteen",
    "seventeen",
    "eighteen",
    "nineteen",
    "twenty",
    "thirty",
    "forty",
    "fifty",
    "sixty",
    "seventy",
    "eighty",
    "ninety",
    "hundred",
    "thousand",
    "and",
    "a",
    "an",
];

/// "one" to "twelve".
fn hour_word(word: &str) -> Option<u32> {
    let at = NUMBER_WORDS[1..=12].iter().position(|&w| w == word)?;
    Some(at as u32 + 1)
}

fn clean_word(raw: &str) -> String {
    let lower = raw.to_lowercase().replace(['\u{2018}', '\u{2019}'], "'");
    let word = lower
        .trim_matches(|c: char| is_js_space(c) || ",;:!?\"'()".contains(c))
        .trim_end_matches('.');
    match word {
        "a.m" => "am",
        "p.m" => "pm",
        "o'clock" => "oclock",
        other => other,
    }
    .to_string()
}

/// "5min" -> "5" "min", "1h30m" -> "1" "h" "30" "m", "7:30pm" -> "7:30" "pm".
fn split_glued(word: &str) -> Vec<&str> {
    if !word.starts_with(|c: char| c.is_ascii_digit())
        || !word.bytes().any(|b| b.is_ascii_lowercase())
    {
        return vec![word];
    }
    let parts: Vec<&str> = GLUED_PARTS
        .find_iter(word)
        .filter_map(Result::ok)
        .map(|m| m.as_str())
        .collect();
    if parts.concat() == word {
        parts
    } else {
        vec![word]
    }
}

/// Words that can come right before "a m" or "p m" in a spoken time ("three thirty p m").
fn ends_spoken_time(word: &str) -> bool {
    is_match(&CLOCK_LIKE, word)
        || (NUMBER_WORDS.contains(&word) && !matches!(word, "a" | "an" | "and"))
}

/// The tokens cleaned, glued numbers and units split, and "a m" and "o clock" joined.
fn to_pieces<S: AsRef<str>>(tokens: &[S]) -> Vec<Piece> {
    let mut pieces: Vec<Piece> = Vec::new();
    for (index, raw) in tokens.iter().enumerate() {
        let word = clean_word(raw.as_ref());
        if word.is_empty() {
            continue;
        }
        for part in split_glued(&word) {
            let spoken_meridiem = part == "m"
                && pieces.len() > 1
                && matches!(pieces[pieces.len() - 1].word.as_str(), "a" | "p")
                && ends_spoken_time(&pieces[pieces.len() - 2].word);
            match pieces.last_mut() {
                Some(previous) if part == "clock" && previous.word == "o" => {
                    previous.word = "oclock".to_string();
                    previous.last = index;
                }
                Some(previous) if spoken_meridiem => {
                    previous.word.push('m');
                    previous.last = index;
                }
                _ => pieces.push(Piece {
                    word: part.to_string(),
                    first: index,
                    last: index,
                }),
            }
        }
    }
    pieces
}

fn is_numberish(word: &str) -> bool {
    is_match(&NUMERAL, word) || NUMBER_WORDS.contains(&word)
}

/// The number (digits or words) that starts exactly at `index`, and the index after it.
fn number_at(words: &[String], index: usize) -> Option<(f64, usize)> {
    let count = words
        .get(index..)?
        .iter()
        .take_while(|word| is_numberish(word))
        .count();
    let hit = find_number(&words[index..index + count], 0)?;
    (hit.start == 0 && hit.value.is_finite()).then(|| (hit.value, index + hit.end))
}
