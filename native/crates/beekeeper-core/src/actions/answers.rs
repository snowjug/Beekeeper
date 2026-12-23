//! "Repeat that" and "copy that": the last answer, said again or put on the clipboard (`repeat.ts`, `copyThat.ts`).

use serde_json::json;

use super::notes::snippet;
use super::{Outcome, Run};

/// The most of an answer that is said again.
const MAX_SPOKEN_CHARS: usize = 3000;
const PREVIEW_CHARS: usize = 100;

pub(super) fn repeat(run: &Run) -> Outcome {
    let said: String = run
        .last_answer
        .as_deref()
        .unwrap_or_default()
        .chars()
        .take(MAX_SPOKEN_CHARS)
        .collect();
    if said.trim().is_empty() {
        return Outcome {
            cards: vec![run.status(
                "neutral",
                "info",
                "Nothing to repeat yet",
                Some("Ask me something first."),
            )],
            speech: Some("I haven't said anything yet.".into()),
            ..Outcome::default()
        };
    }
    // The page cleans what it says of its markup.
    Outcome {
        cards: vec![run.status("neutral", "volume", "Saying that again", None)],
        speech: Some(said),
        ..Outcome::default()
    }
}

pub(super) fn copy_that(run: &Run) -> Outcome {
    if let Some(refused) = run.refused_now() {
        return refused;
    }
    let Some(answer) = run.last_answer.as_deref().filter(|a| !a.trim().is_empty()) else {
        let card = run.status(
            "neutral",
            "copy",
            "Nothing to copy yet",
            Some("Ask me something first, then say \"copy that\"."),
        );
        return run.reply(card, "There is nothing to copy yet.", 2500);
    };
    if !run.platform.copy_text(answer) {
        let card = run.status(
            "error",
            "error",
            "I couldn't copy that",
            Some("The clipboard is not available right now. Try again in a moment."),
        );
        return run.reply(card, "I couldn't copy that.", 4000);
    }
    let mut card = run.status(
        "success",
        "copy",
        "Copied to clipboard",
        Some(&snippet(answer, PREVIEW_CHARS)),
    );
    // The history keeps no word of what was copied.
    card["summary"] = json!("Copied the last answer");
    run.reply(card, "Copied to clipboard", 1200)
}
