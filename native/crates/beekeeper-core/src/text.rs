//! How a text is read before it is matched: the port of `stripHidden`, `asShown` and `asRead` of
//! `src/shared/guardian/text.ts`.

use icu_normalizer::ComposingNormalizerBorrowed;
use icu_properties::props::{DefaultIgnorableCodePoint, GeneralCategory};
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
