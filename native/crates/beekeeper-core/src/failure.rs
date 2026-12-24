//! What a page may write into the log: a port of `failureFromWindow` (src/shared/failure.ts). A page that was taken over
//! writes what it likes, so only a line made of words that the lists of the app have is kept, and only those words.
//! The lists are generated from the TypeScript (generated/failure.json).

use std::sync::LazyLock;

use icu_properties::CodePointMapData;
use icu_properties::props::{GeneralCategory, GeneralCategoryGroup};
use serde::Deserialize;

#[derive(Deserialize)]
struct Lists {
    names: Vec<String>,
    codes: Vec<String>,
    statuses: Vec<u16>,
    words: Vec<String>,
}

static LISTS: LazyLock<Lists> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../generated/failure.json")).expect("generated lists")
});

const MAX_PLACES: usize = 3;
const MAX_MARKS: usize = 4;
const MAX_PLACE_CHARS: usize = 137;

/// `at` and what a place is made of; places are checked for their shape and never written.
fn is_place(place: &str) -> bool {
    let Some(rest) = place.strip_prefix("at ") else {
        return false;
    };
    let category = CodePointMapData::<GeneralCategory>::new();
    let fits = |c: char| {
        c.is_alphanumeric()
            || GeneralCategoryGroup::Mark.contains(category.get(c))
            || "_$.<>[]@:\\/ ()-".contains(c)
    };
    (1..=MAX_PLACE_CHARS).contains(&rest.chars().count()) && rest.chars().all(fits)
}

fn is_mark(mark: &str) -> bool {
    let lists = &*LISTS;
    if lists.codes.iter().any(|code| code == mark) {
        return true;
    }
    if let Some(status) = mark.strip_prefix("status ") {
        return status.len() == 3
            && status
                .parse()
                .is_ok_and(|status| lists.statuses.contains(&status));
    }
    let word = mark
        .strip_prefix("kind ")
        .or_else(|| mark.strip_prefix("reason "));
    word.is_some_and(|word| lists.words.iter().any(|known| known == word))
}

/// The scopes that the pages give their lines; a scope is written only if it is one of these (any other text is the
/// page's, which may hold anything).
const SCOPES: [&str; 8] = [
    "circle",
    "error",
    "onboarding",
    "pin",
    "react",
    "settings",
    "studio",
    "unhandledrejection",
];

/// What the log calls a page's line: its scope's part before ':' when it is listed, else "page".
pub fn log_scope(scope: &str) -> &'static str {
    let head = scope.split(':').next().unwrap_or_default();
    SCOPES
        .into_iter()
        .find(|&known| known == head)
        .unwrap_or("page")
}

/// The line that the log keeps of a failure that a page sent, or None when the text is not one.
pub fn failure_from_window(text: &str) -> Option<String> {
    let mut parts = text.split(" | ");
    let head = parts.next().unwrap_or_default();
    let places: Vec<&str> = parts.collect();
    if places.len() > MAX_PLACES || !places.iter().all(|place| is_place(place)) {
        return None;
    }
    let (name, marks) = match head.split_once(" (") {
        Some((name, marks)) => (name, Some(marks.strip_suffix(')')?)),
        None => (head, None),
    };
    if !LISTS.names.iter().any(|known| known == name) {
        return None;
    }
    let Some(marks) = marks else {
        return Some(name.to_string());
    };
    let marks: Vec<&str> = marks.split(", ").collect();
    if marks.len() > MAX_MARKS || !marks.iter().all(|mark| is_mark(mark)) {
        return None;
    }
    Some(format!("{name} ({})", marks.join(", ")))
}
