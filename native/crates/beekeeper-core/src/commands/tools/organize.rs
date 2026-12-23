//! Sorting a folder, putting files and names back, and suggesting how to sort (`tools/organizeFiles.ts`,
//! `tools/suggestOrganize.ts`).

use std::sync::LazyLock;

use serde_json::{Value, json};

use crate::commands::web::js::{self, Regex, patterns};
use crate::commands::{Context, Found, Input};

/// A folder of the user, as words name it (`FOLDER`).
macro_rules! folder {
    () => {
        r"(downloads?|documents|docs|pictures|photos|desktop)"
    };
}
pub(crate) use folder;

/// The folder that a word stands for (`FOLDER_WORDS`).
pub(crate) fn folder_of(word: &str) -> Option<&'static str> {
    match word {
        "downloads" | "download" => Some("downloads"),
        "documents" | "docs" => Some("documents"),
        "pictures" | "photos" => Some("pictures"),
        "desktop" => Some("desktop"),
        _ => None,
    }
}

// `organize-files`

macro_rules! sort_verb {
    () => {
        r"(?:please\s+)?(?:organi[sz]e|sort(?:\s+out)?|tidy(?:\s+up)?|clean\s+up|clear\s+up|arrange)"
    };
}
/// How the files are to be sorted, when the words say: "by month", "using my rules".
macro_rules! sorted_by {
    () => {
        r"(?:\s+(?:by|according\s+to|with|using)\s+(.+))?"
    };
}

patterns! {
    NAMED = concat!("^", sort_verb!(), r"\s+(?:my\s+|the\s+)?", folder!(), r"(?:\s+folder)?", sorted_by!(), "$");
    GENERIC = concat!("^", sort_verb!(), r"\s+(?:all\s+)?(?:my\s+|the\s+)?(?:files|folders|stuff|things)", sorted_by!(), "$");
    BY_KIND = r"\b(?:file\s+)?(?:type|kind|extension)s?\b";
    BY_MONTH = r"\b(?:month|date|time|when|year)s?\b";
    BY_RULES = r"\brules?\b";
}

/// The way of sorting that the words after "by" say, or None when they say nothing that is known.
fn strategy_of(by: &str) -> Option<&'static str> {
    let kind = js::test(&BY_KIND, by);
    let month = js::test(&BY_MONTH, by);
    if js::test(&BY_RULES, by) {
        return (!month).then_some("rules");
    }
    match (kind, month) {
        (true, true) => Some("kind-and-month"),
        (true, false) => Some("kind"),
        (false, true) => Some("month"),
        (false, false) => None,
    }
}

pub(super) fn organize_files(input: &Input, _: &Context) -> Option<Found> {
    let (score, folder, by) = if let Some(named) = js::captures(&NAMED, &input.text) {
        (0.96, Some(folder_of(named[1]?)?), named[2])
    } else {
        (0.9, None, js::captures(&GENERIC, &input.text)?[1])
    };
    let mut slots = json!({});
    if let Some(folder) = folder {
        slots["folder"] = json!(folder);
    }
    if let Some(by) = by {
        slots["strategy"] = json!(strategy_of(by)?);
    }
    Some(Found { score, slots })
}

// `undo-file-changes`

macro_rules! undo_verb {
    () => {
        r"(?:please\s+)?(?:undo|revert|reverse|roll\s+back)"
    };
}
macro_rules! a_change {
    () => {
        r"(?:file\s+|files\s+|folder\s+)?(?:(?:sorting|sort|organi[sz]ing|organi[sz]ation|organi[sz]e|clean\s*up|tidying)|(?:renam(?:e|es|ed|ing)|name\s+changes?)|changes?|moves?)"
    };
}

/// The ways of undoing that name a change.
static NAMES_A_CHANGE: LazyLock<[Regex; 4]> = LazyLock::new(|| {
    [
        concat!(
            "^",
            undo_verb!(),
            r"\s+(?:the\s+|my\s+|that\s+|last\s+|latest\s+|previous\s+)*",
            a_change!(),
            r"(?:\s+of\s+(?:my\s+|the\s+)?",
            folder!(),
            r"(?:\s+folder)?)?(?:\s+(?:of|in)\s+(?:my\s+|the\s+)?",
            folder!(),
            r"(?:\s+folder)?)?$"
        ),
        // "undo organizing my downloads"
        concat!(
            "^",
            undo_verb!(),
            r"\s+(?:organi[sz]ing|sorting|tidying(?:\s+up)?|cleaning\s+up)\s+(?:my\s+|the\s+)?",
            folder!(),
            r"(?:\s+folder)?$"
        ),
        concat!(
            "^",
            undo_verb!(),
            r"\s+renaming\s+(?:(?:my\s+|the\s+)?files\s+(?:in|of)\s+)?(?:my\s+|the\s+)?",
            folder!(),
            r"(?:\s+folder)?$"
        ),
        // "put back the old names"
        r"^(?:please\s+)?(?:(?:put|restore|bring)\s+(?:back\s+)?(?:all\s+)?(?:the\s+|my\s+)?(?:old|original|previous)\s+(?:file\s*)?names?(?:\s+back)?|put\s+(?:the\s+|my\s+)?(?:file\s*)?names\s+back)$",
    ]
    .map(js::regex)
});

patterns! {
    PUT_BACK = r"^(?:please\s+)?put\s+(?:back\s+)?(?:all\s+)?(?:my\s+|the\s+)?(?:files|downloads|documents|docs|pictures|photos)\s+back(?:\s+where\s+(?:they\s+were|i\s+had\s+them))?$";
    BARE_UNDO = r"^(?:please\s+)?undo(?:\s+(?:that|it|this))?$";
    ABOUT_RENAMING = r"\brenam|\bname\s+changes?\b|\b(?:file\s*)?names\b";
    ABOUT_SORTING = r"\b(?:sort|organi|tidy|clean)";
}

/// How long after a sorting or a renaming a bare "undo" is taken to be about it.
const FOLLOW_UP_MS: i64 = 30 * 60 * 1000;

/// The slots of a bare "undo" right after a change of files, or after a search for copies (about what that did).
fn followed(context: &Context) -> Option<Value> {
    let last = context.turns.last()?;
    if context.now - last.at > FOLLOW_UP_MS {
        return None;
    }
    match last.command_id.as_deref()? {
        "organize-files" => Some(json!({ "kind": "organize" })),
        "rename-files" => Some(json!({ "kind": "rename" })),
        "undo-file-changes" => Some(json!({})),
        "find-duplicates" => Some(json!({ "copies": true })),
        _ => None,
    }
}

pub(super) fn undo_file_changes(input: &Input, context: &Context) -> Option<Found> {
    let text = input.text.as_str();
    let named = NAMES_A_CHANGE.iter().any(|pattern| js::test(pattern, text));
    let slots = if named || js::test(&PUT_BACK, text) {
        if named && js::test(&ABOUT_RENAMING, text) {
            json!({ "kind": "rename" })
        } else if named && js::test(&ABOUT_SORTING, text) {
            json!({ "kind": "organize" })
        } else {
            json!({})
        }
    } else if js::test(&BARE_UNDO, text) {
        followed(context)?
    } else {
        return None;
    };
    Some(Found { score: 0.97, slots })
}

// `suggest-organization`

macro_rules! sort_it {
    () => {
        r"(?:organi[sz]e|sort(?:\s+out)?|tidy(?:\s+up)?|clean\s+up|arrange)"
    };
}
macro_rules! sorting_of {
    () => {
        r"(?:organi[sz]ing|sorting(?:\s+out)?|tidying(?:\s+up)?|cleaning\s+up|arranging)"
    };
}
/// The folder, or "files" for a request that does not say which.
macro_rules! what_to_sort {
    () => {
        concat!(
            r"(?:my\s+|the\s+)?(?:",
            folder!(),
            r"(?:\s+folder)?|(files|folders|stuff|things))"
        )
    };
}

static SUGGEST: LazyLock<[Regex; 4]> = LazyLock::new(|| {
    [
        concat!(
            r"^suggest\s+(?:(?:a|some)\s+ways?\s+(?:to\s+",
            sort_it!(),
            r"|of\s+",
            sorting_of!(),
            r")|how\s+(?:to\s+|i\s+(?:should|could|can)\s+)?",
            sort_it!(),
            r")\s+",
            what_to_sort!(),
            "$"
        ),
        concat!(
            r"^how\s+(?:should|could|would|can|do|might)\s+(?:i|you|we)\s+(?:best\s+)?",
            sort_it!(),
            r"\s+",
            what_to_sort!(),
            r"(?:\s+best)?$"
        ),
        concat!(
            r"^what(?:'s|\s+is)\s+(?:the\s+|a\s+)?(?:best|good)\s+way\s+(?:to\s+",
            sort_it!(),
            r"|of\s+",
            sorting_of!(),
            r")\s+",
            what_to_sort!(),
            "$"
        ),
        concat!(r"^help\s+me\s+", sort_it!(), r"\s+", what_to_sort!(), "$"),
    ]
    .map(js::regex)
});

pub(super) fn suggest_organization(input: &Input, _: &Context) -> Option<Found> {
    let asked = SUGGEST
        .iter()
        .find_map(|pattern| js::captures(pattern, &input.text))?;
    let mut slots = json!({});
    if let Some(folder) = asked[1].and_then(folder_of) {
        slots["folder"] = json!(folder);
    }
    Some(Found { score: 0.97, slots })
}
