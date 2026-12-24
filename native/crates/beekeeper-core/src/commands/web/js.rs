//! The regular expressions of the ported matchers, read and applied as JavaScript reads and applies them.

use std::cell::Cell;
use std::sync::OnceLock;

use fancy_regex::RegexBuilder;

/// `\b` of a pattern without the `u` flag: between an ASCII word character and anything else.
const BOUNDARY: &str = "(?:(?<=[A-Za-z0-9_])(?![A-Za-z0-9_])|(?<![A-Za-z0-9_])(?=[A-Za-z0-9_]))";

thread_local! {
    static GAVE_UP: Cell<bool> = const { Cell::new(false) };
}

/// Statics of patterns, each compiled at its first use.
macro_rules! patterns {
    ($($name:ident = $value:expr;)*) => {
        $(static $name: std::sync::LazyLock<$crate::commands::web::js::Regex> =
            std::sync::LazyLock::new(|| $crate::commands::web::js::regex($value));)*
    };
}
pub(crate) use patterns;

/// The pattern of a JavaScript regular expression without flags: its `\b`, `\w` and `\d` are ASCII.
pub struct Regex {
    source: String,
    /// `\b`, `\w` and `\d` as fancy-regex reads them, which is the same in ASCII text (and faster).
    ascii: fancy_regex::Regex,
    /// With them written out as ASCII, for other text.
    other: OnceLock<fancy_regex::Regex>,
}

pub fn regex(pattern: &str) -> Regex {
    Regex {
        source: pattern.to_string(),
        ascii: build(&translate(pattern, false)),
        other: OnceLock::new(),
    }
}

impl Regex {
    fn read(&self, text: &str) -> &fancy_regex::Regex {
        let words = [r"\b", r"\w", r"\d"];
        if text.is_ascii() || !words.iter().any(|class| self.source.contains(class)) {
            &self.ascii
        } else {
            self.other
                .get_or_init(|| build(&translate(&self.source, true)))
        }
    }
}

fn build(pattern: &str) -> fancy_regex::Regex {
    RegexBuilder::new(pattern)
        .backtrack_limit(10_000_000)
        .build()
        .unwrap_or_else(|error| panic!("the pattern {pattern}: {error}"))
}

/// The pattern as fancy-regex reads it, with `\b`, `\w` and `\d` written out when `ascii` is true.
fn translate(pattern: &str, ascii: bool) -> String {
    const WORD: &str = "A-Za-z0-9_";
    let mut out = String::with_capacity(pattern.len() * 2);
    let mut in_class = false;
    let mut chars = pattern.chars();
    let class = |out: &mut String, members: &str, in_class: bool| {
        if in_class {
            out.push_str(members);
        } else {
            out.push('[');
            out.push_str(members);
            out.push(']');
        }
    };
    while let Some(c) = chars.next() {
        match c {
            '\\' => match chars.next() {
                Some('b') if ascii && !in_class => out.push_str(BOUNDARY),
                Some('w') if ascii => class(&mut out, WORD, in_class),
                Some('d') if ascii => class(&mut out, "0-9", in_class),
                Some('/') => out.push('/'),
                Some(next) => {
                    out.push('\\');
                    out.push(next);
                }
                None => out.push('\\'),
            },
            _ => {
                if c == '[' {
                    in_class = true;
                } else if c == ']' {
                    in_class = false;
                }
                out.push(c);
            }
        }
    }
    out
}

/// What `read` gives, or None when a pattern gave up in it (it took too many steps).
pub fn completed<T>(read: impl FnOnce() -> T) -> Option<T> {
    GAVE_UP.set(false);
    let result = read();
    (!GAVE_UP.replace(false)).then_some(result)
}

/// The first match at or after byte `from`, as (start, end).
pub fn find_from(regex: &Regex, text: &str, from: usize) -> Option<(usize, usize)> {
    match regex.read(text).find_from_pos(text, from) {
        Ok(found) => found.map(|m| (m.start(), m.end())),
        Err(_) => {
            GAVE_UP.set(true);
            None
        }
    }
}

pub fn test(regex: &Regex, text: &str) -> bool {
    find_from(regex, text, 0).is_some()
}

/// The groups of the first match, where each took something.
pub fn captures<'t>(regex: &Regex, text: &'t str) -> Option<Vec<Option<&'t str>>> {
    match regex.read(text).captures(text) {
        Ok(found) => found.map(|found| {
            found
                .iter()
                .map(|group| group.map(|m| m.as_str()))
                .collect()
        }),
        Err(_) => {
            GAVE_UP.set(true);
            None
        }
    }
}

/// The byte after the character at `at` (one past the end at the end).
pub fn after(text: &str, at: usize) -> usize {
    at + text[at..].chars().next().map_or(1, char::len_utf8)
}

/// The matches of a global pattern as `matchAll` finds them: an empty one is found also where the one before it ended.
pub fn match_all(regex: &Regex, text: &str) -> Vec<(usize, usize)> {
    let mut found = Vec::new();
    let mut from = 0;
    while from <= text.len() {
        let Some((start, end)) = find_from(regex, text, from) else {
            break;
        };
        found.push((start, end));
        from = if end > start { end } else { after(text, end) };
    }
    found
}

/// `String.prototype.split` with a pattern that has no groups.
pub fn split<'t>(regex: &Regex, text: &'t str) -> Vec<&'t str> {
    let mut parts = Vec::new();
    let mut last = 0;
    let mut from = 0;
    while from < text.len() {
        let Some((start, end)) = find_from(regex, text, from) else {
            break;
        };
        if start >= text.len() {
            break;
        }
        // An empty match where the last part ended splits nothing.
        if end == last {
            from = after(text, start);
            continue;
        }
        parts.push(&text[last..start]);
        last = end;
        from = end;
    }
    parts.push(&text[last..]);
    parts
}

/// Each match of a global pattern replaced by what `with` gives for it.
pub fn replace_each(regex: &Regex, text: &str, with: impl Fn(&str) -> String) -> String {
    let mut out = String::with_capacity(text.len());
    let mut last = 0;
    for (start, end) in match_all(regex, text) {
        out.push_str(&text[last..start]);
        out.push_str(&with(&text[start..end]));
        last = end;
    }
    out.push_str(&text[last..]);
    out
}

pub fn replace_all(regex: &Regex, text: &str, with: &str) -> String {
    replace_each(regex, text, |_| with.to_string())
}

/// `String.prototype.replace` with a pattern that is not global.
pub fn replace_first(regex: &Regex, text: &str, with: &str) -> String {
    match find_from(regex, text, 0) {
        Some((start, end)) => format!("{}{with}{}", &text[..start], &text[end..]),
        None => text.to_string(),
    }
}

/// `\s` of JavaScript.
pub fn is_space(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

/// `text.replace(/\s+/g, ' ')`.
pub fn single_spaces(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut space = false;
    for c in text.chars() {
        if is_space(c) {
            space = true;
            continue;
        }
        if std::mem::take(&mut space) {
            out.push(' ');
        }
        out.push(c);
    }
    if space {
        out.push(' ');
    }
    out
}
