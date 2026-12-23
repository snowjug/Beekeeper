//! Cleans up what Whisper heard before it is typed into another app, as postProcess.ts: what Whisper invents from
//! silence is dropped, filler sounds removed, spoken punctuation ("comma", "new line", "पूर्ण विराम") written as the
//! mark, and sentences start with a capital.

use std::sync::LazyLock;

use fancy_regex::{Captures, Regex};
use icu_normalizer::ComposingNormalizerBorrowed;
use icu_properties::CodePointMapData;
use icu_properties::props::{GeneralCategory, GeneralCategoryGroup, Script};

use super::AudioFacts;
use crate::text::is_js_space;

/// A clip with less speech than this cannot be a sentence that Whisper understood.
const MIN_VOICED_MS: u64 = 400;
const MIN_PEAK_RMS: f64 = 0.004;

fn category(c: char) -> GeneralCategory {
    CodePointMapData::<GeneralCategory>::new().get(c)
}

fn is_letter(c: char) -> bool {
    GeneralCategoryGroup::Letter.contains(category(c))
}

fn is_number(c: char) -> bool {
    GeneralCategoryGroup::Number.contains(category(c))
}

fn is_word(c: char) -> bool {
    is_letter(c) || is_number(c) || GeneralCategoryGroup::Mark.contains(category(c))
}

fn script(c: char) -> Script {
    CodePointMapData::<Script>::new().get(c)
}

/// NFC, lower case, without joiners.
fn word_key(word: &str) -> String {
    ComposingNormalizerBorrowed::new_nfc()
        .normalize(word)
        .to_lowercase()
        .replace(['\u{200c}', '\u{200d}'], "")
}

/// Lower-case words only: no punctuation, no symbols, single spaces.
fn comparable(text: &str) -> String {
    word_key(text)
        .split(|c| !is_word(c))
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

/// Sound annotations such as "[Music]", "(applause)", "*laughs*" or "♪ ♪" and nothing else.
fn is_annotation(text: &str) -> bool {
    let mut rest = text;
    let mut any = false;
    loop {
        rest = rest.trim_start_matches(is_js_space);
        let mut chars = rest.chars();
        let Some(open) = chars.next() else {
            return any;
        };
        let after = chars.as_str();
        let next = match open {
            '[' => after.split_once(']').map(|(_, rest)| rest),
            '(' => after.split_once(')').map(|(_, rest)| rest),
            '*' => after.split_once('*').map(|(_, rest)| rest),
            // A note's closing sign is optional: the next one may begin another.
            '♪' | '♫' => Some(after.find(open).map_or("", |at| &after[at..])),
            _ => None,
        };
        let Some(next) = next else {
            return false;
        };
        rest = next;
        any = true;
    }
}

static CREDITS: LazyLock<regex_lite::Regex> = LazyLock::new(|| {
    regex_lite::Regex::new(concat!(
        r"^(?:sub)?titles? (?:by|made by|created by)\b",
        r"|^(?:sub)?titled by\b",
        r"|^(?:transcribed|transcription|captioned|captions|translated|translation) by\b",
        r"|^(?:subtitles?|captions?) (?:provided|powered|brought)\b",
        r"|\bamara org\b",
        r"|^(?:sous titres|sous titrage|untertitel|untertitelung|subtitulado|legendas|sottotitoli|ondertitels)\b",
        "|^सबटाइटल",
    ))
    .expect("a pattern")
});

/// Phrases that Whisper "hears" in near silence, longest first.
static STOCK: LazyLock<Vec<String>> = LazyLock::new(|| {
    let mut phrases: Vec<String> = [
        "you",
        "thank you",
        "thanks",
        "thank you very much",
        "thank you so much",
        "thanks for watching",
        "thank you for watching",
        "thanks for watching this video",
        "thank you for watching this video",
        "see you next time",
        "see you in the next video",
        "please subscribe",
        "please subscribe to my channel",
        "like and subscribe",
        "don't forget to subscribe",
        "bye",
        "bye bye",
        "goodbye",
        "the end",
        "i'm sorry",
        "okay",
        "ok",
        "धन्यवाद",
        "शुक्रिया",
        "धन्यवाद दोस्तों",
        "शुक्रिया दोस्तों",
        "थैंक यू",
        "थैंक्यू",
        "बाय",
        "बाय बाय",
        "अलविदा",
        "अगले वीडियो में मिलते हैं",
        "वीडियो देखने के लिए धन्यवाद",
        "देखने के लिए धन्यवाद",
        "सब्सक्राइब करें",
        "चैनल को सब्सक्राइब करें",
        "चैनल को सब्सक्राइब कीजिए",
    ]
    .iter()
    .map(|phrase| comparable(phrase))
    .collect();
    phrases.sort_by_key(|phrase| std::cmp::Reverse(phrase.encode_utf16().count()));
    phrases
});

/// Nothing but stock phrases, once or more.
fn is_stock_only(normalized: &str) -> bool {
    let mut rest = normalized;
    for _ in 0..6 {
        if rest.is_empty() {
            break;
        }
        let Some(phrase) = STOCK.iter().find(|phrase| {
            rest.strip_prefix(phrase.as_str())
                .is_some_and(|left| left.is_empty() || left.starts_with(' '))
        }) else {
            return false;
        };
        rest = rest[phrase.len()..].trim_start_matches(' ');
    }
    rest.is_empty() && !normalized.is_empty()
}

/// Whether Whisper most likely invented this text from silence or noise.
pub fn is_hallucination(text: &str, audio: Option<AudioFacts>) -> bool {
    let normalized = comparable(text);
    let artefact = normalized.is_empty()
        || is_annotation(text.trim_matches(is_js_space))
        || CREDITS.is_match(&normalized);
    artefact
        || audio.is_some_and(|audio| {
            (audio.voiced_ms < MIN_VOICED_MS || audio.peak_rms < MIN_PEAK_RMS)
                && is_stock_only(&normalized)
        })
}

/// Filler sounds, with the comma after them.
static FILLERS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r"(?i)(?<![\p{L}\p{M}\p{N}'’-])",
        r"(?:u+m+|u+h+m*|h+m+|e+r+m+|er|अं|अँ|उम्म+|उम|उं|ऊं|ऊँ|हम्म+)",
        r"(?![\p{L}\p{M}\p{N}'’-])(?:\s*[,;])?",
    ))
    .expect("a pattern")
});

fn strip_fillers(text: &str) -> String {
    FILLERS
        .replace_all(text, |captures: &Captures<str>| {
            let found = captures.get(0).map_or("", |m| m.as_str());
            // "UM" and "UH" written in capitals are acronyms, not hesitations.
            let capitals = found
                .chars()
                .take(2)
                .filter(|&c| category(c) == GeneralCategory::UppercaseLetter)
                .count();
            if capitals == 2 {
                found.to_string()
            } else {
                String::new()
            }
        })
        .into_owned()
}

#[derive(Clone, Copy, PartialEq)]
enum Symbol {
    Mark(&'static str),
    /// A full stop: "।" after Devanagari.
    Stop,
    Hyphen,
    Dash,
    Open(&'static str),
    Close(&'static str),
    Break(&'static str),
}

struct Spoken {
    words: Vec<String>,
    symbol: Symbol,
    hindi: bool,
}

use Symbol::{Break, Close, Dash, Hyphen, Mark, Open, Stop};

const ENGLISH: &[(&str, Symbol)] = &[
    ("comma", Mark(",")),
    ("full stop", Stop),
    ("period", Stop),
    ("question mark", Mark("?")),
    ("exclamation mark", Mark("!")),
    ("exclamation point", Mark("!")),
    ("colon", Mark(":")),
    ("semicolon", Mark(";")),
    ("semi colon", Mark(";")),
    ("hyphen", Hyphen),
    ("dash", Dash),
    ("open bracket", Open("(")),
    ("open parenthesis", Open("(")),
    ("close bracket", Close(")")),
    ("close parenthesis", Close(")")),
    ("open quote", Open("\"")),
    ("open quotes", Open("\"")),
    ("begin quote", Open("\"")),
    ("close quote", Close("\"")),
    ("close quotes", Close("\"")),
    ("end quote", Close("\"")),
    ("new line", Break("\n")),
    ("newline", Break("\n")),
    ("new paragraph", Break("\n\n")),
    ("next paragraph", Break("\n\n")),
];

const HINDI: &[(&str, Symbol)] = &[
    ("कॉमा", Mark(",")),
    ("कोमा", Mark(",")),
    ("कामा", Mark(",")),
    ("अल्पविराम", Mark(",")),
    ("अल्प विराम", Mark(",")),
    ("पूर्ण विराम", Stop),
    ("पूर्णविराम", Stop),
    ("पुर्ण विराम", Stop),
    ("फुल स्टॉप", Stop),
    ("फुलस्टॉप", Stop),
    ("फुल स्टाप", Stop),
    ("प्रश्न चिह्न", Mark("?")),
    ("प्रश्नचिह्न", Mark("?")),
    ("प्रश्न चिन्ह", Mark("?")),
    ("प्रश्नचिन्ह", Mark("?")),
    ("प्रश्नवाचक चिह्न", Mark("?")),
    ("क्वेश्चन मार्क", Mark("?")),
    ("विस्मयादिबोधक चिह्न", Mark("!")),
    ("विस्मयादिबोधक चिन्ह", Mark("!")),
    ("विस्मयादि बोधक चिह्न", Mark("!")),
    ("एक्सक्लेमेशन मार्क", Mark("!")),
    ("नई लाइन", Break("\n")),
    ("नयी लाइन", Break("\n")),
    ("न्यू लाइन", Break("\n")),
    ("नई पंक्ति", Break("\n")),
    ("नयी पंक्ति", Break("\n")),
    ("नया पैराग्राफ", Break("\n\n")),
    ("न्यू पैराग्राफ", Break("\n\n")),
    ("नया अनुच्छेद", Break("\n\n")),
    ("कोलन", Mark(":")),
    ("कॉलन", Mark(":")),
    ("सेमीकोलन", Mark(";")),
    ("सेमी कोलन", Mark(";")),
    ("हाइफन", Hyphen),
    ("हाइफ़न", Hyphen),
    ("डैश", Dash),
];

/// Every command and spelling ("full stop", "full-stop", "fullstop"), the longest first.
static COMMANDS: LazyLock<Vec<Spoken>> = LazyLock::new(|| {
    let mut commands = Vec::new();
    for (entries, hindi) in [(ENGLISH, false), (HINDI, true)] {
        for &(phrase, symbol) in entries {
            let words: Vec<String> = phrase.split(' ').map(word_key).collect();
            if words.len() > 1 {
                for joined in [words.join("-"), words.join("")] {
                    commands.push(Spoken {
                        words: vec![joined],
                        symbol,
                        hindi,
                    });
                }
            }
            commands.push(Spoken {
                words,
                symbol,
                hindi,
            });
        }
    }
    commands.sort_by_key(|spoken| std::cmp::Reverse(spoken.words.len()));
    commands
});

/// After one of these a command word is an ordinary noun: "the comma", "a full stop".
const DETERMINERS: &[&str] = &[
    "the", "a", "an", "this", "that", "these", "those", "my", "your", "his", "her", "its", "our",
    "their", "each", "every", "another",
];

/// A word with what Whisper punctuated before and after it.
struct Chunk<'t> {
    lead: &'t str,
    core: &'t str,
    trail: &'t str,
    key: String,
}

fn parse_chunks(text: &str) -> Vec<Chunk<'_>> {
    text.split(' ')
        .filter(|raw| !raw.is_empty())
        .map(|raw| {
            let start = raw.find(is_word).unwrap_or(raw.len());
            let end = raw
                .char_indices()
                .rfind(|&(_, c)| is_word(c))
                .map_or(start, |(at, c)| at + c.len_utf8());
            let core = &raw[start..end];
            Chunk {
                lead: &raw[..start],
                core,
                trail: &raw[end..],
                key: word_key(core),
            }
        })
        .collect()
}

fn match_at(chunks: &[Chunk], index: usize) -> Option<&'static Spoken> {
    COMMANDS.iter().find(|spoken| {
        let length = spoken.words.len();
        chunks.get(index..index + length).is_some_and(|found| {
            found
                .iter()
                .zip(&spoken.words)
                .enumerate()
                .all(|(offset, (chunk, word))| {
                    chunk.key == *word
                        // Punctuation inside the phrase ("full, stop") means it is not the command.
                        && (offset == length - 1 || chunk.trail.is_empty())
                        && (offset == 0 || chunk.lead.is_empty())
                })
        })
    })
}

/// A lower-case Latin word with a capital; iPhone, e.g. and github.com stay as they are.
fn capitalize(word: &str) -> String {
    let Some(start) = word.find(|c| is_letter(c) || is_number(c)) else {
        return word.to_string();
    };
    let mut chars = word[start..].chars();
    let Some(first) = chars.next() else {
        return word.to_string();
    };
    let rest = chars.as_str();
    if category(first) != GeneralCategory::LowercaseLetter || script(first) != Script::Latin {
        return word.to_string();
    }
    let named = rest
        .chars()
        .any(|c| category(c) == GeneralCategory::UppercaseLetter || "@/\\_".contains(c));
    let letters: Vec<char> = word.chars().collect();
    let dotted = letters
        .windows(3)
        .any(|w| w[1] == '.' && [w[0], w[2]].iter().all(|&c| is_letter(c) || is_number(c)));
    if named || dotted {
        return word.to_string();
    }
    format!("{}{}{rest}", &word[..start], first.to_uppercase())
}

/// The sentence-ending mark that fits the script of the text before it.
fn stop_for(before: &str, hindi: bool) -> &'static str {
    let devanagari = before
        .chars()
        .rev()
        .find(|&c| is_letter(c))
        .map_or(hindi, |c| script(c) == Script::Devanagari);
    if devanagari { "।" } else { "." }
}

fn is_sentence_punctuation(c: char) -> bool {
    ",.;:!?…।".contains(c)
}

fn trim_end_blanks(text: &mut String) {
    let kept = text.trim_end_matches([' ', '\t']).len();
    text.truncate(kept);
}

/// Puts words and marks together with the right spaces; punctuation Whisper attached is held back.
struct Writer {
    out: String,
    held: String,
    glue: bool,
    capital: bool,
}

impl Writer {
    fn new() -> Self {
        Self {
            out: String::new(),
            held: String::new(),
            glue: true,
            capital: true,
        }
    }

    fn word(&mut self, chunk: &Chunk) {
        if chunk.core.is_empty() {
            // Punctuation on its own belongs to the word before it (once: "wait... ..." is "wait...").
            let stray = format!("{}{}", chunk.lead, chunk.trail);
            if !self.held.ends_with(&stray) {
                self.held.push_str(&stray);
            }
            return;
        }
        self.flush();
        let text = format!("{}{}", chunk.lead, chunk.core);
        let text = if self.capital {
            capitalize(&text)
        } else {
            text
        };
        self.append(&text);
        self.held = chunk.trail.to_string();
        self.capital = false;
    }

    fn command(&mut self, spoken: &Spoken, last: &Chunk) {
        let symbol = spoken.symbol;
        let wraps = matches!(symbol, Open(_) | Close(_));
        // A spoken mark replaces what Whisper punctuated; quotes and brackets keep what came before.
        if !wraps {
            self.held.retain(|c| !is_sentence_punctuation(c));
        }
        self.flush();
        match symbol {
            Mark(text) => {
                self.tight(text);
                self.capital = matches!(text, "." | "?" | "!");
            }
            Stop => {
                let stop = stop_for(&self.out, spoken.hindi);
                self.tight(stop);
                self.capital = true;
            }
            Hyphen => {
                self.tight("-");
                self.glue = true;
            }
            Dash => self.append("-"),
            Open(text) => {
                self.append(text);
                self.glue = true;
            }
            Close(text) => self.tight(text),
            Break(text) => {
                trim_end_blanks(&mut self.out);
                self.out.push_str(text);
                self.glue = true;
                self.capital = true;
            }
        }
        // What Whisper put after a quote or bracket stays ("close quote," keeps its comma); the rest of the marks were
        // replaced by the spoken one.
        self.held = last
            .trail
            .chars()
            .filter(|&c| wraps || !is_sentence_punctuation(c))
            .collect();
    }

    fn text(mut self) -> String {
        self.flush();
        self.out.trim_matches([' ', '\t']).to_string()
    }

    fn flush(&mut self) {
        self.out.push_str(&self.held);
        self.held.clear();
    }

    fn append(&mut self, text: &str) {
        if !(self.out.is_empty() || self.glue) {
            self.out.push(' ');
        }
        self.out.push_str(text);
        self.glue = false;
    }

    fn tight(&mut self, text: &str) {
        trim_end_blanks(&mut self.out);
        self.out.push_str(text);
        self.glue = false;
    }
}

fn write(text: &str, commands: bool) -> String {
    let chunks = parse_chunks(text);
    let mut writer = Writer::new();
    let mut index = 0;
    while let Some(chunk) = chunks.get(index) {
        if commands
            && chunk.key == "literal"
            && chunk.trail.is_empty()
            && let Some(next) = match_at(&chunks, index + 1)
        {
            for word in &chunks[index + 1..index + 1 + next.words.len()] {
                writer.word(word);
            }
            index += 1 + next.words.len();
            continue;
        }
        let noun = index.checked_sub(1).is_some_and(|before| {
            let previous = &chunks[before];
            previous.trail.is_empty() && DETERMINERS.contains(&previous.key.as_str())
        });
        if commands
            && !noun
            && let Some(found) = match_at(&chunks, index)
        {
            let last = &chunks[index + found.words.len() - 1];
            writer.command(found, last);
            index += found.words.len();
            continue;
        }
        writer.word(chunk);
        index += 1;
    }
    writer.text()
}

/// Spacing left over from Whisper's own punctuation and from removed fillers.
fn tidy(text: String) -> String {
    static RULES: LazyLock<Vec<(Regex, &str)>> = LazyLock::new(|| {
        [
            (r"[ \t]+([,.;:!?।])", "$1"),
            (r"([,;:])(?:[ \t]*\1)+", "$1"),
            (r",[ \t]*([.?!।])(?!\.)", "$1"),
            (r"(?<!\.)\.\.(?!\.)", "."),
            (r"[ \t]{2,}", " "),
        ]
        .into_iter()
        .map(|(pattern, with)| (Regex::new(pattern).expect("a pattern"), with))
        .collect()
    });
    RULES.iter().fold(text, |text, (pattern, with)| {
        pattern.replace_all(&text, *with).into_owned()
    })
}

/// The words separated by single spaces, as `replace(/\s+/g, " ").trim()`.
fn collapse(text: &str) -> String {
    text.split(is_js_space)
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

/// The text to type for what Whisper heard; empty when there is nothing worth typing.
pub fn post_process(raw: &str, spoken_punctuation: bool, audio: Option<AudioFacts>) -> String {
    let text: String = raw
        .chars()
        .filter(|c| !matches!(c, '\u{200b}' | '\u{2060}' | '\u{feff}'))
        .collect();
    let text = collapse(&text);
    if is_hallucination(&text, audio) {
        return String::new();
    }
    // A filler at the start leaves its punctuation behind: "Um, hello" -> ", hello" -> "hello".
    let without = collapse(&strip_fillers(&text));
    let without = without
        .trim_start_matches(|c| ",;:.…".contains(c) || is_js_space(c))
        .trim_matches(is_js_space);
    if without.is_empty() || is_hallucination(without, audio) {
        return String::new();
    }
    tidy(write(without, spoken_punctuation))
}
