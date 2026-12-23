//! Renaming many files at once (`tools/renameFiles.ts` with `renameWords.ts`): a request read into a folder, which
//! files and the steps of `shared/hive/tools/fileRename.ts`. A text in double quotes goes into a name letter for letter,
//! so it is read from the request as it was typed.

use std::sync::LazyLock;

use serde_json::{Value, json};

use super::organize::folder_of;
use crate::commands::normalize::normalize;
use crate::commands::web::js::{self, Regex, patterns};
use crate::commands::{Context, Found, Input};
use crate::text::{is_hidden, js_trim};

const MAX_STEPS: usize = 8;
const MAX_STEP_TEXT_CHARS: usize = 60;
const MAX_SELECTION_WORDS: usize = 3;

/// Where a quoted text was: the number of the text, between two of these.
const MARK: char = '§';

macro_rules! quoted {
    () => {
        r"§(\d+)§"
    };
}
macro_rules! in_folder {
    () => {
        r"(?:in|from|inside|within|of|on|under)\s+(?:my\s+|the\s+)?(downloads?|documents|docs|pictures|desktop)(?:\s+folder)?"
    };
}
/// The words that the names of the files have.
macro_rules! containing {
    () => {
        concat!(
            r"(?:\s+(?:containing|that\s+contain|which\s+contain|that\s+have|having|with|named|called)\s+",
            quoted!(),
            r"(?:\s+in\s+(?:the\s+|their\s+)?(?:file\s*)?names?)?)?"
        )
    };
}

patterns! {
    // The files, the folder and what follows: the steps, after a colon, a comma or a space.
    TARGET = concat!(
        r"^(?:all\s+)?(?:(?:of\s+)?(?:the|my|these|those|all\s+the|all\s+my)\s+)?([a-z0-9.]+(?:\s+files?)?)",
        containing!(),
        r"\s+",
        in_folder!(),
        containing!(),
        r"(?:\s*[:;,–-]\s*|\s+)?(.*)$"
    );
    RENAME_FIRST = r"^(?:(?:bulk|batch|mass)\s+)?rename\s+(.*)$";
    // What to do, said before "the names of" the files.
    OPS_FIRST = r"^(.+?)\s+(?:in|of)\s+(?:the\s+)?(?:file\s*)?names?\s+of\s+(.+)$";
    // Without one of these words, "rename this to that" is about one file.
    MANY = r"\b(?:files|photos|pictures|images|documents|docs|pdfs|videos|songs|music|names|everything|downloads?|desktop)\b";
    ANY_FOLDER = r"\b(?:downloads?|documents|docs|pictures|desktop)\b";
    FILES_AFTER = r"\s+files?$";
}

/// The request with each text in double quotes taken out and a mark where it was, and the texts; None when a quote is
/// not closed.
fn take_quotes(raw: &str) -> Option<(String, Vec<&str>)> {
    if raw.contains(MARK) {
        return None;
    }
    let pieces: Vec<&str> = raw.split(['"', '\u{201c}', '\u{201d}']).collect();
    // An odd number of quotes leaves one open.
    if pieces.len().is_multiple_of(2) {
        return None;
    }
    let mut shape = pieces[0].to_string();
    for (at, pair) in pieces[1..].chunks(2).enumerate() {
        shape.push_str(&format!(" {MARK}{at}{MARK} {}", pair[1]));
    }
    Some((shape, pieces.into_iter().skip(1).step_by(2).collect()))
}

fn text_at<'a>(texts: &[&'a str], at: Option<&str>) -> Option<&'a str> {
    texts.get(at?.parse::<usize>().ok()?).copied()
}

/// The extensions that a request may name: those of the known kinds of file (`fileKinds.ts`), without the dot.
const EXTENSIONS: &[&str] = &[
    "doc", "docx", "odt", "rtf", "txt", "md", "pdf", "xls", "xlsx", "ods", "csv", "tsv", "ppt",
    "pptx", "odp", "key", "png", "jpg", "jpeg", "gif", "bmp", "webp", "heic", "tif", "tiff", "svg",
    "mp4", "mov", "mkv", "avi", "wmv", "webm", "m4v", "mp3", "wav", "flac", "m4a", "aac", "ogg",
    "wma", "zip", "7z", "rar", "tar", "gz", "tgz", "exe", "msi", "msix", "appx",
];

fn kind_of(noun: &str) -> Option<&'static str> {
    Some(match noun {
        "photo" | "photos" | "picture" | "pictures" | "image" | "images" | "pic" | "pics" => {
            "image"
        }
        "document" | "documents" | "doc" | "docs" => "document",
        "spreadsheet" | "spreadsheets" | "sheet" | "sheets" => "spreadsheet",
        "presentation" | "presentations" | "slide" | "slides" => "presentation",
        "video" | "videos" | "movie" | "movies" | "clip" | "clips" => "video",
        "music" | "song" | "songs" | "audio" | "track" | "tracks" => "audio",
        "archive" | "archives" | "zip" | "zips" => "archive",
        "installer" | "installers" | "setup" | "setups" => "installer",
        _ => return None,
    })
}

/// The kinds and the extensions of the files that a word or two say (`selectionOf`), or None when they say none.
fn selection_of(what: &str) -> Option<(Value, Value)> {
    if matches!(what, "file" | "files" | "everything") {
        return Some((json!([]), json!([])));
    }
    let noun = js::replace_first(&FILES_AFTER, what, "");
    if let Some(kind) = kind_of(&noun) {
        return Some((json!([kind]), json!([])));
    }
    // The app finds JavaScript's own `KIND_WORDS.constructor`, a kind that it can only write as null.
    if noun == "constructor" {
        return Some((json!([null]), json!([])));
    }
    let bare = noun.strip_prefix('.').unwrap_or(&noun);
    let extension = if EXTENSIONS.contains(&bare) {
        bare
    } else {
        bare.strip_suffix('s').unwrap_or(bare)
    };
    EXTENSIONS
        .contains(&extension)
        .then(|| (json!([]), json!([extension])))
}

/// One change to the names (`RenameStep`).
#[derive(Clone, Copy)]
enum Step<'a> {
    Replace {
        find: &'a str,
        with: &'a str,
    },
    Prefix(&'a str),
    Suffix(&'a str),
    Number {
        start: u32,
        digits: u32,
        name: Option<&'a str>,
        order: &'static str,
    },
    Case(&'static str),
    Spaces(&'static str),
    Date(&'static str),
}

impl Step<'_> {
    /// `RenameStepSchema`: a step that no name could be made of is not understood.
    fn is_valid(self) -> bool {
        match self {
            Step::Replace { find, with } => sized(find, 1) && seen(find) && piece(with, 0),
            Step::Prefix(text) | Step::Suffix(text) => piece(text, 1),
            Step::Number { digits, name, .. } => {
                (1..=6).contains(&digits) && name.is_none_or(|name| piece(name, 1))
            }
            Step::Case(_) | Step::Spaces(_) | Step::Date(_) => true,
        }
    }

    fn to_json(self) -> Value {
        match self {
            Step::Replace { find, with } => {
                json!({ "op": "replace", "find": find, "with": with })
            }
            Step::Prefix(text) => json!({ "op": "prefix", "text": text }),
            Step::Suffix(text) => json!({ "op": "suffix", "text": text }),
            Step::Number {
                start,
                digits,
                name,
                order,
            } => json!({
                "op": "number", "start": start, "digits": digits, "name": name, "order": order,
            }),
            Step::Case(to) => json!({ "op": "case", "to": to }),
            Step::Spaces(to) => json!({ "op": "spaces", "to": to }),
            Step::Date(at) => json!({ "op": "date", "at": at }),
        }
    }
}

fn sized(text: &str, min: usize) -> bool {
    (min..=MAX_STEP_TEXT_CHARS).contains(&text.chars().count())
}

/// Nothing that cannot be seen: no default-ignorable, format or control character.
fn seen(text: &str) -> bool {
    !text.chars().any(|c| c.is_control() || is_hidden(c))
}

/// A text that can be a part of a name: no character that a disk does not take, and no device (`fileNames.ts`).
fn piece(text: &str, min: usize) -> bool {
    // The app reads it as "a{text}a", and the only device whose name starts with "a" is "aux".
    let name = format!("a{text}a");
    let stem = name.split('.').next().unwrap_or_default();
    sized(text, min)
        && seen(text)
        && !text.contains(['<', '>', ':', '"', '/', '\\', '|', '?', '*'])
        && !stem.trim_end_matches(' ').eq_ignore_ascii_case("aux")
}

macro_rules! of_names {
    () => {
        r"(?:\s+(?:of|in|from)\s+(?:the\s+|each\s+|every\s+|all\s+the\s+)?(?:file\s*)?names?)?"
    };
}
macro_rules! at_start {
    () => {
        r"(?:at|to|on|in)\s+(?:the\s+)?(?:start|beginning|front)"
    };
}
macro_rules! at_end {
    () => {
        r"(?:at|to|on|in)\s+(?:the\s+)?end"
    };
}
macro_rules! add {
    () => {
        r"(?:add|put|insert|attach|stick|tack)"
    };
}
macro_rules! the_names {
    () => {
        r"(?:the\s+|each\s+)?(?:file\s*)?names?"
    };
}
macro_rules! a_case {
    () => {
        r"(lower\s*case|upper\s*case|title\s*case|small\s+letters|capital\s+letters|all\s+caps|capitali[sz]ed?)"
    };
}

#[derive(Clone, Copy)]
enum Clause {
    Replace,
    Remove,
    Prefix,
    Suffix,
    Case,
    Spaces,
    NoSpaces,
    Date,
}

/// What a clause of the steps may say, in order: the first that matches is the step.
static CLAUSES: LazyLock<Vec<(Clause, Regex)>> = LazyLock::new(|| {
    [
        (
            Clause::Replace,
            concat!(
                r"^(?:replace|change|swap|substitute)\s+",
                quoted!(),
                r"\s+(?:with|to|by|for|into)\s+",
                quoted!(),
                "$"
            ),
        ),
        (
            Clause::Remove,
            concat!(
                r"^(?:remove|delete|strip(?:\s+out)?|take\s+out|drop|get\s+rid\s+of)\s+",
                quoted!(),
                of_names!(),
                "$"
            ),
        ),
        (
            Clause::Prefix,
            concat!(
                r"^(?:",
                add!(),
                r"|prepend)\s+",
                quoted!(),
                r"\s+(?:",
                at_start!(),
                r"|before\s+",
                the_names!(),
                r"|in\s+front\s+of\s+",
                the_names!(),
                ")",
                of_names!(),
                "$"
            ),
        ),
        (
            Clause::Prefix,
            concat!(
                r"^(?:prefix|prepend)(?:\s+them|\s+",
                the_names!(),
                r")?(?:\s+with)?\s+",
                quoted!(),
                "$"
            ),
        ),
        (
            Clause::Suffix,
            concat!(
                r"^(?:",
                add!(),
                r"|append)\s+",
                quoted!(),
                r"\s+(?:",
                at_end!(),
                r"|after\s+",
                the_names!(),
                r"|behind\s+",
                the_names!(),
                ")",
                of_names!(),
                "$"
            ),
        ),
        (
            Clause::Suffix,
            concat!(
                r"^(?:suffix|append)(?:\s+them|\s+",
                the_names!(),
                r")?(?:\s+with)?\s+",
                quoted!(),
                "$"
            ),
        ),
        (
            Clause::Case,
            concat!(
                r"^(?:make|change|convert|turn|set|put)(?:\s+(?:them|it|",
                the_names!(),
                r"|all\s+the\s+names|the\s+letters))?\s+(?:(?:to|into|in)\s+)?",
                a_case!(),
                "$"
            ),
        ),
        (
            Clause::Case,
            concat!(
                r"^(?:(?:to|into)\s+)?",
                a_case!(),
                r"(?:\s+(?:them|",
                the_names!(),
                r"|all\s+the\s+names))?$"
            ),
        ),
        (
            Clause::Spaces,
            r"^(?:replace|change|turn|convert|swap)\s+(?:all\s+)?(?:the\s+)?spaces\s+(?:with|to|by|into|for)\s+(?:an?\s+)?(underscores?|hyphens?|dash(?:es)?)$",
        ),
        (
            Clause::NoSpaces,
            r"^(?:remove|delete|strip|take\s+out|get\s+rid\s+of)\s+(?:all\s+)?(?:the\s+)?spaces$",
        ),
        (
            Clause::Date,
            concat!(
                "^(",
                add!(),
                r"|append|prepend)\s+(?:the\s+)?(?:(?:last\s+)?(?:modified|changed|edited)\s+)?(?:date|day)(?:\s+(?:modified|changed|edited))?(?:\s+(",
                at_start!(),
                "|",
                at_end!(),
                "))?",
                of_names!(),
                "$"
            ),
        ),
    ]
    .into_iter()
    .map(|(clause, pattern)| (clause, js::regex(pattern)))
    .collect()
});

patterns! {
    AT_END = concat!("^", at_end!(), "$");
    // "to "Holiday"": that name and a number.
    AS_A_NAME = concat!(r"^(?:to|as|like)\s+", quoted!(), "$");
    NUMBER_VERB = r"^(?:number|numbering|sequence|add\s+(?:a\s+)?(?:numbers?|counters?|sequence\s+numbers?)|put\s+(?:a\s+)?numbers?|give)\b";
    NUMBER_NAME = concat!(r"\b(?:as|called|named|like|using|with\s+the\s+name)\s+", quoted!());
    NUMBER_START = r"\b(?:starting\s+(?:at|from|with)|starting|start\s+(?:at|from)|from|beginning\s+(?:at|with))\s+(\d{1,6})\b";
    NUMBER_DIGITS = r"\b(?:with\s+|using\s+|of\s+)?(\d)\s+digits?\b";
    BY_DATE = r"\b(?:oldest\s+first|by\s+(?:the\s+)?(?:date|time|age)|in\s+(?:the\s+)?order\s+of\s+(?:the\s+)?(?:date|age))\b";
    BY_NAME = r"\b(?:by\s+(?:the\s+)?name|in\s+(?:the\s+)?order\s+of\s+(?:the\s+)?names?|alphabetically)\b";
    NUMBER_FILLER = r"\b(?:them|these|those|the|files?|each|every|all|of|one|ones|a|an|with|numbers?|digits?|in\s+order|and|please|up)\b";
    // What is said of the extension is nothing that a step does: the extension is never changed.
    BEFORE_EXTENSION = r",?\s*before\s+the\s+(?:file\s+)?extensions?";
    LEADING = r"^(?:[:;,.–-]\s*|(?:and|then|so\s+that|so|by|using|where|while|just)\s+)+";
    SEPARATORS = r"\s*[,;]\s*(?:(?:and\s+then|and|then)\s+)?|\s+(?:and\s+then|and\s+also|and|then|also|plus|after\s+that|next)\s+";
}

/// Takes the first match of a pattern out of `rest`, and gives what its group took.
fn take(rest: &mut String, pattern: &Regex) -> Option<Option<String>> {
    let group = js::captures(pattern, rest)?
        .get(1)
        .copied()
        .flatten()
        .map(str::to_string);
    *rest = js::replace_first(pattern, rest, " ");
    Some(group)
}

/// What the words after "number" say: the first number, the digits, the name and the order; None when they say something
/// else as well.
fn numbering<'a>(clause: &str, texts: &[&'a str]) -> Option<Step<'a>> {
    if !js::test(&NUMBER_VERB, clause) {
        return None;
    }
    let mut rest = js::replace_first(&NUMBER_VERB, clause, "");
    let name = take(&mut rest, &NUMBER_NAME).and_then(|at| text_at(texts, at.as_deref()));
    let start = take(&mut rest, &NUMBER_START)
        .flatten()
        .and_then(|n| n.parse().ok())
        .unwrap_or(1);
    let digits = take(&mut rest, &NUMBER_DIGITS)
        .flatten()
        .and_then(|n| n.parse().ok())
        .unwrap_or(1);
    let by_date = take(&mut rest, &BY_DATE).is_some();
    let by_name = take(&mut rest, &BY_NAME).is_some();
    let order = if by_date && !by_name { "date" } else { "name" };
    // What is left of the words must say nothing more.
    js::replace_all(&NUMBER_FILLER, &rest, " ")
        .chars()
        .all(js::is_space)
        .then_some(Step::Number {
            start,
            digits,
            name,
            order,
        })
}

/// The way of writing letters that some words say (`caseOf`).
fn case_of(words: &str) -> Option<&'static str> {
    let way = |said: &str| match said {
        "lowercase" | "small letters" => Some("lower"),
        "uppercase" | "capital letters" | "all caps" => Some("upper"),
        "titlecase" | "capitalize" | "capitalise" | "capitalized" | "capitalised" => Some("title"),
        _ => None,
    };
    let said = js::single_spaces(words);
    way(&said).or_else(|| way(&format!("{}case", said.strip_suffix(" case")?)))
}

/// A clause of the steps as a step, or None when it is not one that is known.
fn step_of<'a>(clause: &str, texts: &[&'a str]) -> Option<Step<'a>> {
    if let Some(counted) = numbering(clause, texts) {
        return Some(counted);
    }
    if let Some(named) = js::captures(&AS_A_NAME, clause) {
        return Some(Step::Number {
            start: 1,
            digits: 1,
            name: Some(text_at(texts, named[1])?),
            order: "name",
        });
    }
    let (kind, found) = CLAUSES
        .iter()
        .find_map(|(kind, pattern)| Some((*kind, js::captures(pattern, clause)?)))?;
    let text = |group: usize| text_at(texts, found[group]);
    Some(match kind {
        Clause::Replace => Step::Replace {
            find: text(1)?,
            with: text(2)?,
        },
        Clause::Remove => Step::Replace {
            find: text(1)?,
            with: "",
        },
        Clause::Prefix => Step::Prefix(text(1)?),
        Clause::Suffix => Step::Suffix(text(1)?),
        Clause::Case => Step::Case(case_of(found[1]?)?),
        Clause::Spaces if found[1]?.starts_with('u') => Step::Spaces("underscore"),
        Clause::Spaces => Step::Spaces("hyphen"),
        Clause::NoSpaces => Step::Spaces("none"),
        Clause::Date => {
            let at_end = match found[2] {
                Some(place) => js::test(&AT_END, place),
                None => found[1] == Some("append"),
            };
            Step::Date(if at_end { "end" } else { "start" })
        }
    })
}

/// "by replacing ..." says as much as "replace ...".
fn imperative(word: &str) -> &str {
    match word {
        "replacing" => "replace",
        "changing" => "change",
        "adding" => "add",
        "putting" => "put",
        "removing" => "remove",
        "deleting" => "delete",
        "stripping" => "strip",
        "numbering" => "number",
        "making" => "make",
        "converting" => "convert",
        "turning" => "turn",
        "taking" => "take",
        "prefixing" => "prefix",
        "appending" => "append",
        "inserting" => "insert",
        "swapping" => "swap",
        other => other,
    }
}

/// A name for the files and a numbering of them side by side are one step ("to "Holiday" and number them"). Apart, it is
/// not said which comes first, and the request is not taken.
fn merged(mut steps: Vec<Step<'_>>) -> Option<Vec<Step<'_>>> {
    let numbered: Vec<_> = steps
        .iter()
        .enumerate()
        .filter_map(|(at, step)| match step {
            Step::Number { name, .. } => Some((at, *name)),
            _ => None,
        })
        .collect();
    match numbered[..] {
        [] | [_] => Some(steps),
        [(from, first), (to, second)] if to == from + 1 => {
            let (named, plain) = match (first, second) {
                (Some(name), None) => (name, to),
                (None, Some(name)) => (name, from),
                _ => return None,
            };
            let mut step = steps[plain];
            if let Step::Number { name, .. } = &mut step {
                *name = Some(named);
            }
            steps.splice(from..=to, [step]);
            Some(steps)
        }
        _ => None,
    }
}

/// The steps that the words after the folder say, or None when there are none or some are not understood.
fn steps_of<'a>(tail: &str, texts: &[&'a str]) -> Option<Vec<Step<'a>>> {
    let words = js::replace_all(&BEFORE_EXTENSION, tail, "");
    let words = js::replace_first(&LEADING, &words, "");
    let clauses: Vec<&str> = js::split(&SEPARATORS, js_trim(&words))
        .into_iter()
        .map(js_trim)
        .filter(|clause| !clause.is_empty())
        .collect();
    if clauses.is_empty() || clauses.len() > MAX_STEPS {
        return None;
    }
    let steps = clauses
        .into_iter()
        .map(|clause| {
            let (first, rest) = clause.split_at(clause.find(' ').unwrap_or(clause.len()));
            let said = format!("{}{rest}", imperative(first));
            step_of(&said, texts).filter(|step| step.is_valid())
        })
        .collect::<Option<Vec<_>>>()?;
    merged(steps)
}

/// The folder, the files and the steps that a request asks for (`readRenameWords`), or None when it is no request to
/// rename files. One that begins with "rename", is about many files and cannot be read says what was not understood.
fn rename_words(raw: &str) -> Option<Value> {
    let quotes = take_quotes(raw);
    let lowered = normalize(quotes.as_ref().map_or(raw, |(shape, _)| shape)).text;
    let rename_first = js::captures(&RENAME_FIRST, &lowered).and_then(|found| found[1]);
    let body = match rename_first {
        Some(rest) => rest.to_string(),
        None => {
            let found = js::captures(&OPS_FIRST, &lowered)?;
            format!("{} {}", found[2]?, found[1]?)
        }
    };
    let unclear = |problem: &str, folder: Option<&str>| {
        (rename_first.is_some() && js::test(&MANY, &body)).then(|| {
            let mut slots = json!({ "ok": false, "problem": problem });
            if let Some(folder) = folder {
                slots["folder"] = json!(folder);
            }
            slots
        })
    };
    let Some((_, texts)) = &quotes else {
        return unclear("quotes", None);
    };
    let Some(found) = js::captures(&TARGET, &body) else {
        // With a folder named in what could not be read, it is the files that were not understood.
        let problem = if js::test(&ANY_FOLDER, &body) {
            "selection"
        } else {
            "folder"
        };
        return unclear(problem, None);
    };
    let Some(folder) = found[3].and_then(folder_of) else {
        return unclear("folder", None);
    };
    let Some((kinds, extensions)) = selection_of(found[1]?) else {
        return unclear("selection", Some(folder));
    };
    let words: Vec<&str> = [found[2], found[4]]
        .into_iter()
        .filter_map(|at| text_at(texts, at))
        .filter(|word| !word.is_empty())
        .take(MAX_SELECTION_WORDS)
        .collect();
    let Some(steps) = steps_of(found[5].unwrap_or_default(), texts) else {
        return unclear("steps", Some(folder));
    };
    Some(json!({
        "ok": true,
        "folder": folder,
        "selection": { "kinds": kinds, "extensions": extensions, "words": words },
        "steps": steps.into_iter().map(Step::to_json).collect::<Vec<_>>(),
    }))
}

pub(super) fn rename_files(input: &Input, _: &Context) -> Option<Found> {
    let slots = rename_words(&input.raw)?;
    let score = if slots["ok"] == true { 0.96 } else { 0.9 };
    Some(Found { score, slots })
}
