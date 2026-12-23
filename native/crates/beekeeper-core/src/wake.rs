//! The phrase that wakes Beekeeper: the port of `src/shared/wake/phrase.ts`. The match is strict: whole words that
//! follow one another in a final result, nothing run together and nothing that is only close.

use icu_properties::CodePointMapData;
use icu_properties::props::{GeneralCategory, GeneralCategoryGroup};

use crate::text::{as_read, js_trim};

pub const DEFAULT_WAKE_PHRASE: &str = "hey beekeeper";
/// How the built-in phrase is written for a person to read.
pub const DEFAULT_WAKE_PHRASE_SHOWN: &str = "Hey Beekeeper";
/// The other way that a recognizer writes the default phrase.
pub const DEFAULT_WAKE_ALIASES: &[&str] = &["hey bee keeper"];

pub const MIN_PHRASE_WORDS: usize = 2;
pub const MAX_PHRASE_WORDS: usize = 4;
pub const MIN_WORD_LETTERS: usize = 2;
pub const MAX_WORD_LETTERS: usize = 20;
pub const MAX_PHRASE_LENGTH: usize = 80;

/// The emergency words: they end what Beekeeper is doing and must never start it listening.
pub const RESERVED_WORDS: &[&str] = &["stop", "cancel"];

/// Words that are said in every room all day: a phrase made only of them would be said by chance.
#[rustfmt::skip]
pub const COMMON_WORDS: &[&str] = &[
    // the small words of a sentence
    "a", "an", "the", "and", "or", "but", "if", "so", "to", "of", "in", "on", "at", "for",
    "with", "by", "from", "as", "is", "are", "was", "be", "am", "do", "does", "did", "have",
    "has", "had", "can", "could", "will", "would", "should", "may", "might", "must", "not",
    "it", "i", "me", "my", "you", "your", "we", "us", "our", "he", "she", "they", "them",
    "this", "that", "there", "here", "what", "who", "how", "when", "where", "why", "one",
    // answers, greetings and the noises that fill a pause
    "yes", "no", "yeah", "yep", "nope", "ok", "okay", "sure", "right", "well", "now", "then",
    "just", "please", "thanks", "thank", "sorry", "hey", "hi", "hello", "hmm", "um", "uh",
    "oh", "ah", "wow",
    // what people say to each other to get a thing done
    "go", "come", "get", "let", "look", "listen", "wait", "say", "tell", "show", "call",
    "wake", "up", "down", "again", "more", "stop", "cancel",
    // the thing itself
    "computer", "assistant", "phone", "device",
];

/// Why a phrase is not one that may wake Beekeeper.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PhraseProblem {
    Empty,
    TooShort,
    TooLong,
    NotLetters,
    TooCommon,
    Reserved,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Phrase {
    pub phrase: String,
    pub words: Vec<String>,
}

/// What a recognizer writes for what it could not make out: no word, and no phrase has it.
const UNKNOWN: &str = "[unk]";
/// Stands for UNKNOWN while a text is cut into words: a private-use character, no letter and no digit.
const UNKNOWN_MARK: char = '\u{E000}';

fn read(text: &str) -> String {
    as_read(text)
        .to_lowercase()
        .chars()
        .map(|c| match c {
            '\u{2018}' | '\u{2019}' | '\u{2bc}' => '\'',
            '\u{2010}' | '\u{2011}' => '-',
            other => other,
        })
        .collect()
}

fn is_letter_or_number(c: char) -> bool {
    let category = CodePointMapData::<GeneralCategory>::new().get(c);
    GeneralCategoryGroup::Letter.contains(category)
        || GeneralCategoryGroup::Number.contains(category)
}

/// The words of a text: separated by anything that is no letter or digit, an apostrophe inside a word being part of it.
fn words_of(text: &str) -> Vec<String> {
    let chars: Vec<char> = read(text)
        .replace(UNKNOWN, &UNKNOWN_MARK.to_string())
        .chars()
        .collect();
    let mut words = Vec::new();
    let mut at = 0;
    while at < chars.len() {
        if chars[at] == UNKNOWN_MARK {
            words.push(UNKNOWN.to_string());
            at += 1;
            continue;
        }
        if !is_letter_or_number(chars[at]) {
            at += 1;
            continue;
        }
        let start = at;
        while at < chars.len() && is_letter_or_number(chars[at]) {
            at += 1;
        }
        while at + 1 < chars.len() && chars[at] == '\'' && is_letter_or_number(chars[at + 1]) {
            at += 1;
            while at < chars.len() && is_letter_or_number(chars[at]) {
                at += 1;
            }
        }
        words.push(chars[start..at].iter().collect());
    }
    words
}

fn is_word(word: &str) -> bool {
    word.split(['\'', '-'])
        .all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_lowercase()))
}

/// Whether a text may be a phrase that wakes Beekeeper, and the phrase as it is kept.
pub fn normalize_phrase(text: &str) -> Result<Phrase, PhraseProblem> {
    let read = read(text);
    let words: Vec<String> = read.split_whitespace().map(str::to_string).collect();
    if words.is_empty() {
        return Err(PhraseProblem::Empty);
    }
    if !words.iter().all(|word| is_word(word)) {
        return Err(PhraseProblem::NotLetters);
    }
    if words.len() < MIN_PHRASE_WORDS {
        return Err(PhraseProblem::TooShort);
    }
    if words.len() > MAX_PHRASE_WORDS {
        return Err(PhraseProblem::TooLong);
    }
    let letters: Vec<usize> = words
        .iter()
        .map(|word| word.bytes().filter(u8::is_ascii_lowercase).count())
        .collect();
    if letters.iter().any(|&count| count < MIN_WORD_LETTERS) {
        return Err(PhraseProblem::TooShort);
    }
    if letters.iter().any(|&count| count > MAX_WORD_LETTERS) {
        return Err(PhraseProblem::TooLong);
    }
    let phrase = words.join(" ");
    if phrase.len() > MAX_PHRASE_LENGTH {
        return Err(PhraseProblem::TooLong);
    }
    let spoken: Vec<&str> = words.iter().flat_map(|word| word.split('-')).collect();
    if spoken.iter().any(|word| RESERVED_WORDS.contains(word)) {
        return Err(PhraseProblem::Reserved);
    }
    if spoken.iter().all(|word| COMMON_WORDS.contains(word)) {
        return Err(PhraseProblem::TooCommon);
    }
    Ok(Phrase { phrase, words })
}

/// The phrase as people read it: the one they chose, or the built-in one.
pub fn shown_wake_phrase(phrase: &str) -> String {
    let chosen = js_trim(phrase);
    if chosen.is_empty() {
        DEFAULT_WAKE_PHRASE_SHOWN.to_string()
    } else {
        chosen.to_string()
    }
}

/// The phrase as a place that takes no text names it, or None when what was chosen is not listened for.
pub fn named_wake_phrase(chosen: &str) -> Option<String> {
    if js_trim(chosen).is_empty() {
        return Some(DEFAULT_WAKE_PHRASE_SHOWN.to_string());
    }
    normalize_phrase(chosen).ok().map(|checked| checked.phrase)
}

/// The other spellings listened for: those of the default phrase, none for another.
pub fn wake_aliases_of(phrase: &str) -> &'static [&'static str] {
    if words_of(phrase).join(" ") == words_of(DEFAULT_WAKE_PHRASE).join(" ") {
        DEFAULT_WAKE_ALIASES
    } else {
        &[]
    }
}

fn follows_in_order(said: &[String], wanted: &[String]) -> bool {
    !wanted.is_empty() && said.windows(wanted.len()).any(|run| run == wanted)
}

/// Whether what was heard is the phrase (or an alias): only a final result, and only its whole words one after another.
pub fn phrase_matches(heard: &str, is_final: bool, phrase: &str, aliases: &[&str]) -> bool {
    if !is_final {
        return false;
    }
    let said = words_of(heard);
    std::iter::once(phrase)
        .chain(aliases.iter().copied())
        .any(|candidate| {
            let wanted = words_of(candidate);
            !wanted.iter().any(|word| word == UNKNOWN) && follows_in_order(&said, &wanted)
        })
}
