//! What the engine reads of a request: the port of `src/shared/assistant/normalize.ts`.

use std::sync::LazyLock;

use fancy_regex::Regex;
use icu_normalizer::ComposingNormalizerBorrowed;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Input {
    /// The text exactly as received.
    pub raw: String,
    /// Lower case, the wake phrase and politeness removed, spaces collapsed, no punctuation at the end.
    pub text: String,
    /// `text` split on spaces.
    pub tokens: Vec<String>,
}

fn regex(pattern: &str) -> Regex {
    Regex::new(pattern).expect("a pattern of the normaliser")
}

static WAKE_PREFIX: LazyLock<Regex> = LazyLock::new(|| {
    regex(r"^(?:(?:hey|ok|okay|hi|hello|yo)[\s,]+)?bee[\s-]?keepers?\b[\s,:.!-]*")
});
static LEADING_FILLERS: LazyLock<[Regex; 5]> = LazyLock::new(|| {
    [
        r"^(?:please|pls|kindly|just|um+|uh+|hmm+|er+|so|well|okay|ok|and)\b[\s,]*",
        r"^(?:can|could|would|will) you(?: please)?\b[\s,]*",
        r"^i(?:'d| would| will| want| need|'ll)(?: like)?(?: you)? to\b[\s,]*",
        r"^i want\b(?= (?:the|a|an|you)\b)[\s,]*",
        r"^(?:go ahead and|try to|let's|let us)\b[\s,]*",
    ]
    .map(regex)
});
/// "said volume to thirty": only for a level, which is changed back as easily; a near miss of "set" starts no timer,
/// alarm or reminder.
static HEARD_SAID: LazyLock<Regex> =
    LazyLock::new(|| regex(r"^said (?=(?:(?:the|my) )?(?:volume|brightness|sound)\b)"));
static TRAILING_FILLERS: LazyLock<Regex> =
    LazyLock::new(|| regex(r"[\s,]*\b(?:please|pls|for me|thanks|thank you|right now)$"));
/// Punctuation at the end, but not the colon of a drive named there ("in d:").
static TRAILING_MARKS: LazyLock<Regex> = LazyLock::new(|| {
    regex(
        r"(?:[\s?!.,;]|(?<!\b(?:in|on|from|under|of|through|across|inside|within|drive)(?: (?:my|the|your))? [a-z]):)+$",
    )
});

static YOU_TUBE: LazyLock<Regex> = LazyLock::new(|| regex(r"\byou tube\b"));

fn strip(pattern: &Regex, text: &str) -> String {
    pattern.replace(text, "").into_owned()
}

fn collapse(text: &str) -> String {
    text.split(|c: char| c.is_whitespace() || c == '\u{feff}')
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn normalize(raw: &str) -> Input {
    let folded: String = ComposingNormalizerBorrowed::new_nfkc()
        .normalize(raw)
        .chars()
        .map(|c| match c {
            '\u{2018}' | '\u{2019}' | '\u{201b}' => '\'',
            '\u{201c}' | '\u{201d}' => '"',
            '\u{2013}' | '\u{2014}' => '-',
            other => other,
        })
        .collect::<String>()
        .to_lowercase();
    // The offline recognizer has no "youtube", and writes the two words.
    let folded = YOU_TUBE.replace_all(&folded, "youtube");
    let mut text = strip(&WAKE_PREFIX, &collapse(&folded));
    for _ in 0..4 {
        let before = text.clone();
        for filler in LEADING_FILLERS.iter() {
            text = strip(filler, &text);
        }
        if text == before {
            break;
        }
    }
    // The offline recognizer may write "said" for the "set" that begins a request.
    text = HEARD_SAID.replace(&text, "set ").into_owned();
    for _ in 0..3 {
        let before = text.clone();
        text = strip(&TRAILING_MARKS, &strip(&TRAILING_FILLERS, &text));
        if text == before {
            break;
        }
    }
    let text = collapse(&text);
    let tokens = text
        .split(' ')
        .filter(|t| !t.is_empty())
        .map(str::to_string)
        .collect();
    Input {
        raw: raw.to_string(),
        text,
        tokens,
    }
}
