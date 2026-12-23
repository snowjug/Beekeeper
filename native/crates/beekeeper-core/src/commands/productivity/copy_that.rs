//! "Copy that": the last answer (`productivity/copyThat.ts`).

use serde_json::json;

use crate::commands::{Context, Found, Input, words};

/// What can be copied: the previous answer.
const TARGET_WORDS: [&str; 10] = [
    "that",
    "this",
    "it",
    "answer",
    "result",
    "response",
    "reply",
    "text",
    "output",
    "clipboard",
];
const FILLER_WORDS: [&str; 14] = [
    "the", "last", "latest", "previous", "recent", "whole", "entire", "full", "your", "my", "a",
    "to", "into", "again",
];
const DEMONSTRATIVES: [&str; 3] = ["that", "this", "it"];

pub(super) fn copy_that(input: &Input, _: &Context) -> Option<Found> {
    let verb = words::match_leading_verb(&input.text, &["copy"])?;
    let rest: Vec<&str> = verb
        .rest
        .split(' ')
        .filter(|word| !word.is_empty())
        .collect();
    let score = match rest[..] {
        [] => 0.7,
        [word] if DEMONSTRATIVES.contains(&word) => 1.0,
        _ if rest
            .iter()
            .all(|word| TARGET_WORDS.contains(word) || FILLER_WORDS.contains(word))
            && rest.iter().any(|word| TARGET_WORDS.contains(word)) =>
        {
            0.95
        }
        _ => return None,
    };
    Some(Found {
        score,
        slots: json!({}),
    })
}
