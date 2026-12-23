//! How a text is read before it is matched: the port of `stripHidden`, `asShown` and `asRead` of
//! `src/shared/guardian/text.ts`.

use std::collections::HashMap;
use std::sync::LazyLock;

use icu_normalizer::{ComposingNormalizerBorrowed, DecomposingNormalizerBorrowed};
use icu_properties::props::{DefaultIgnorableCodePoint, GeneralCategory, GeneralCategoryGroup};
use icu_properties::{CodePointMapData, CodePointSetData};

/// A character that a reader does not see: default-ignorable, format or control, except the blanks of lines and tabs.
pub(crate) fn is_hidden(c: char) -> bool {
    if matches!(c, '\n' | '\r' | '\t') {
        return false;
    }
    CodePointSetData::new::<DefaultIgnorableCodePoint>().contains(c)
        || matches!(
            CodePointMapData::<GeneralCategory>::new().get(c),
            GeneralCategory::Format | GeneralCategory::Control
        )
}

/// The white space of JavaScript (`\s`): it takes the byte order mark too, and not U+0085.
pub fn is_js_space(c: char) -> bool {
    c == '\u{FEFF}' || (c.is_whitespace() && c != '\u{85}')
}

/// `String.prototype.trim` of JavaScript.
pub fn js_trim(text: &str) -> &str {
    text.trim_matches(is_js_space)
}

pub fn strip_hidden(text: &str) -> String {
    text.chars().filter(|&c| !is_hidden(c)).collect()
}

/// The text as a person reads it: hidden characters gone and look-alike forms (full width, ligatures) written plainly.
pub fn as_shown(text: &str) -> String {
    ComposingNormalizerBorrowed::new_nfkc()
        .normalize(&strip_hidden(text))
        .into_owned()
}

/// The letters that carry a stroke, a bar or a hook, the small capitals and the ligatures, each with the letters it is a
/// form of (`LETTER_FORMS`, generated from text.ts).
static LETTER_FORMS: LazyLock<HashMap<char, String>> = LazyLock::new(|| {
    let forms: String = serde_json::from_str(include_str!("../generated/letter-forms.json"))
        .expect("generated/letter-forms.json is written by gen/generate.mjs");
    forms
        .split(' ')
        .filter_map(|pair| {
            let (code, letters) = pair.split_once('=')?;
            let letter = char::from_u32(u32::from_str_radix(code, 16).ok()?)?;
            Some((letter, letters.to_string()))
        })
        .collect()
});

/// The text as the words of a list or a rule are matched (`asMatched`): what `as_read` gives, with the marks that sit on
/// letters taken off and the letters with a stroke written as the letters they are forms of, so that no unseen character
/// or look-alike lets a word slip past. Only for matching: it is never shown.
pub fn as_matched(text: &str) -> String {
    let marks = CodePointMapData::<GeneralCategory>::new();
    DecomposingNormalizerBorrowed::new_nfkd()
        .normalize(&as_read(text))
        .chars()
        .filter(|&c| !GeneralCategoryGroup::Mark.contains(marks.get(c)))
        .fold(String::new(), |mut plain, c| {
            match LETTER_FORMS.get(&c) {
                Some(letters) => plain.push_str(letters),
                None => plain.push(c),
            }
            plain
        })
}

/// What `as_shown` gives, with the dotted capital I and the dotless i of Turkish written as I and i.
pub fn as_read(text: &str) -> String {
    as_shown(text)
        .chars()
        .map(|c| match c {
            '\u{130}' => 'I',
            '\u{131}' => 'i',
            other => other,
        })
        .collect()
}
