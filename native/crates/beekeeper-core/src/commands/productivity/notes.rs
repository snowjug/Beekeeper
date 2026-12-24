//! `src/main/commands/productivity/notes.ts`.

use std::sync::LazyLock;

use fancy_regex::Regex;
use serde_json::{Value, json};

use super::shared::{pending_question, restore_case};
use super::steps::step_follows;
use crate::commands::time::{is_match, regex, word_at};
use crate::commands::words::{match_leading_verb, reads_exactly, strip_articles};
use crate::commands::{Context, Found, Input};

const ADD_VERBS: &[&str] = &[
    "take", "make", "add", "create", "write", "save", "jot", "new", "start",
];
const DOWN_VERBS: &[&str] = &["write", "jot", "note", "put", "scribble"];
const LIST_VERBS: &[&str] = &[
    "show", "list", "view", "read", "see", "display", "check", "get", "fetch", "find", "search",
    "look up", "look for",
];
const DELETE_VERBS: &[&str] = &[
    "delete", "remove", "erase", "discard", "trash", "drop", "undo", "scratch", "forget", "clear",
    "wipe", "empty", "purge",
];

const SINGULAR_NOUNS: &[&str] = &["note", "memo", "noet"];
const PLURAL_NOUNS: &[&str] = &["notes", "memos", "noets"];
const DEMONSTRATIVES: &[&str] = &["this", "that", "it"];
/// "notes app": a program, not the saved notes.
const APP_WORDS: &[&str] = &[
    "app",
    "apps",
    "application",
    "applications",
    "program",
    "software",
];
const DETERMINERS: &[&str] = &["a", "an", "another", "new", "quick", "short", "my", "the"];
const QUERY_MARKERS: &[&str] = &[
    "for",
    "about",
    "on",
    "regarding",
    "containing",
    "with",
    "mentioning",
    "matching",
    "saying",
    "having",
    "including",
    "that",
];
const QUERY_NOISE: &[&str] = &[
    "mention", "mentions", "say", "says", "contain", "contains", "include", "includes", "with",
    "about", "for", "the", "a", "an",
];
const QUESTION_STARTS: &[&str] = &[
    "what", "whats", "what's", "which", "do", "have", "any", "are", "is", "how",
];
const QUESTION_CUES: &[&str] = &["my", "i", "have", "any", "got", "there"];
const BARE_WORDS: &[&str] = &["my", "the", "all", "your", "our", "me"];
const DELETE_FILLER: &[&str] = &[
    "my", "the", "that", "this", "your", "our", "a", "an", "of", "last", "latest", "recent",
    "most", "previous", "newest", "final", "saved", "one", "it",
];
const ALL_WORDS: &[&str] = &["all", "every", "everything"];
const CONFIRM_ANSWERS: &[&str] = &[
    "yes",
    "yeah",
    "yep",
    "yup",
    "sure",
    "confirm",
    "do it",
    "go ahead",
    "delete them",
    "delete all",
    "yes delete",
    "yes delete them",
    "yes delete all",
    "yes delete all notes",
];

static CONFIRM_CLEAR: LazyLock<Regex> = LazyLock::new(|| {
    regex(r"^confirm (?:delete|clear|remove|erase|wipe)(?: all)?(?: of)?(?: my| the)? notes$")
});
static ADD_TO_NOTES: LazyLock<Regex> = LazyLock::new(|| {
    regex(r"^(?:add|put|save) (.+?) (?:to|in|into) (?:my |the |your )?(?:notes?|memos?)$")
});
static FIND_IN_NOTES: LazyLock<Regex> = LazyLock::new(|| {
    regex(
        r"^(?:find|search(?: for)?|look (?:for|up)|show(?: me)?|get) (?:for )?(.+?) in (?:my |the |all |your )*(?:notes?|memos?)$",
    )
});

fn bare(token: &str) -> &str {
    token.trim_end_matches([':', ';', ','])
}

fn is_note_word(token: &str) -> bool {
    let word = bare(token);
    SINGULAR_NOUNS.contains(&word) || PLURAL_NOUNS.contains(&word)
}

/// The first group of a match.
fn captured<'t>(pattern: &Regex, text: &'t str) -> Option<&'t str> {
    Some(pattern.captures(text).ok()??.get(1)?.as_str())
}

fn found(score: f64, slots: Value) -> Option<Found> {
    Some(Found { score, slots })
}

fn add(score: f64, text: String) -> Option<Found> {
    found(score, json!({ "action": "add", "text": text }))
}

/// The words of a note after the introduction, without "to self", "that", "of" and the like.
fn note_body(input: &Input, from: usize) -> String {
    let mut body: Vec<&str> = input
        .tokens
        .iter()
        .skip(from)
        .map(String::as_str)
        .filter(|token| !bare(token).is_empty())
        .collect();
    if body.first() == Some(&"to") && body.get(1).is_some_and(|t| bare(t) == "self") {
        body.drain(..2);
    }
    let lead = body
        .iter()
        .take_while(|&&t| matches!(t, "that" | "of" | "down" | "to"))
        .count();
    restore_case(&input.raw, &body[lead..].join(" "))
}

fn parse_add(input: &Input) -> Option<Found> {
    let Input { text, tokens, .. } = input;

    if let Some(said) = captured(&ADD_TO_NOTES, text)
        && !is_note_word(said)
    {
        return add(0.9, restore_case(&input.raw, said));
    }

    if let Some(verb) = match_leading_verb(text, ADD_VERBS) {
        let mut index = 1;
        while DETERMINERS.contains(&word_at(tokens, index)) {
            index += 1;
        }
        if is_note_word(word_at(tokens, index)) {
            let body = note_body(input, index + 1);
            let score = if body.is_empty() {
                0.7
            } else if verb.exact {
                0.95
            } else {
                0.9
            };
            return add(score, body);
        }
    }

    if match_leading_verb(text, DOWN_VERBS).is_some() {
        let pointer = if DEMONSTRATIVES.contains(&word_at(tokens, 1)) {
            2
        } else {
            1
        };
        if bare(word_at(tokens, pointer)) == "down" {
            let body = note_body(input, pointer + 1);
            return add(if body.is_empty() { 0.6 } else { 0.93 }, body);
        }
    }

    if bare(word_at(tokens, 0)) == "note" {
        let body = note_body(input, 1);
        return add(if body.is_empty() { 0.55 } else { 0.8 }, body);
    }
    None
}

fn parse_delete(text: &str) -> Option<Found> {
    let verb = match_leading_verb(text, DELETE_VERBS)?;
    let rest: Vec<&str> = verb.rest.split(' ').filter(|t| !t.is_empty()).collect();
    let noun_at = rest.iter().position(|t| is_note_word(t))?;
    let others: Vec<&str> = rest
        .iter()
        .enumerate()
        .filter(|&(index, _)| index != noun_at)
        .map(|(_, &token)| token)
        .collect();
    let wants_all =
        others.iter().any(|t| ALL_WORDS.contains(t)) || PLURAL_NOUNS.contains(&rest[noun_at]);
    if others
        .iter()
        .any(|t| !DELETE_FILLER.contains(t) && !ALL_WORDS.contains(t))
    {
        return None;
    }
    if wants_all {
        found(0.95, json!({ "action": "clear", "confirmed": false }))
    } else if reads_exactly() {
        // Said aloud, a delete asks first.
        found(0.97, json!({ "action": "delete-last", "ask": true }))
    } else {
        found(0.97, json!({ "action": "delete-last" }))
    }
}

fn parse_list(text: &str, tokens: &[String]) -> Option<Found> {
    let noun_at = tokens.iter().position(|t| is_note_word(t))?;

    // Read before the veto below: what is looked for in "find back then in my notes" is words of a search.
    if let Some(query) = captured(&FIND_IN_NOTES, text)
        && !is_note_word(query)
    {
        // "show me the recipe then find milk in my notes" says two things: only a guess.
        let score = if step_follows(text) { 0.8 } else { 0.95 };
        return found(score, json!({ "action": "list", "query": query }));
    }
    // "read the file, then save a note": the note is what a later step makes, not what is listed.
    if tokens[..noun_at].iter().any(|t| bare(t) == "then") {
        return None;
    }

    let verb = match_leading_verb(text, LIST_VERBS);
    let first = word_at(tokens, 0);
    let question = QUESTION_STARTS.contains(&first)
        && tokens.iter().any(|t| QUESTION_CUES.contains(&t.as_str()));
    let topic = PLURAL_NOUNS.contains(&bare(first)) && QUERY_MARKERS.contains(&word_at(tokens, 1));
    let only_notes = PLURAL_NOUNS.contains(&bare(&tokens[noun_at]))
        && tokens
            .iter()
            .enumerate()
            .all(|(index, t)| index == noun_at || BARE_WORDS.contains(&t.as_str()));
    if verb.is_none() && !question && !topic && !only_notes {
        return None;
    }

    let after = &tokens[noun_at + 1..];
    if !after.is_empty() && after.iter().all(|t| APP_WORDS.contains(&t.as_str())) {
        return None;
    }
    let marker_at = after
        .iter()
        .position(|t| QUERY_MARKERS.contains(&t.as_str()));
    let searching = verb.as_ref().is_some_and(|v| {
        ["find", "search", "look"]
            .iter()
            .any(|s| v.verb.starts_with(s))
    });
    let words = match marker_at {
        Some(at) => &after[at + 1..],
        None if searching => after,
        None => &[],
    };
    let noise = words
        .iter()
        .take_while(|t| QUERY_NOISE.contains(&t.as_str()))
        .count();
    let joined = words[noise..].join(" ");
    let query = strip_articles(&joined);

    let score = if verb.is_some() {
        0.95
    } else if question || topic {
        0.9
    } else {
        0.8
    };
    let mut slots = json!({ "action": "list" });
    if !query.is_empty() {
        slots["query"] = Value::from(query);
    }
    found(score, slots)
}

/// Answers to "What should the note say?" and to "Delete all notes?".
fn match_answer(input: &Input, context: &Context) -> Option<Found> {
    if pending_question(context, "notes", "note-text").is_some() {
        // An answer that is only politeness ("okay", "thank you") is the note as it was said.
        let body = if input.text.is_empty() {
            input.raw.trim().to_string()
        } else {
            note_body(input, 0)
        };
        return if body.is_empty() {
            None
        } else {
            add(0.5, body)
        };
    }
    if pending_question(context, "notes", "notes-clear").is_some()
        && CONFIRM_ANSWERS.contains(&input.text.as_str())
    {
        return found(0.6, json!({ "action": "clear", "confirmed": true }));
    }
    None
}

pub(super) fn match_notes(input: &Input, context: &Context) -> Option<Found> {
    let Input { text, tokens, .. } = input;
    if text.is_empty() {
        return match_answer(input, context);
    }
    if is_match(&CONFIRM_CLEAR, text) {
        return found(1.0, json!({ "action": "clear", "confirmed": true }));
    }
    parse_delete(text)
        .or_else(|| parse_add(input))
        .or_else(|| parse_list(text, tokens))
        .or_else(|| match_answer(input, context))
}
