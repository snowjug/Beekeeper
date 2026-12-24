//! "search for cats and close Discord": the search, and the step that it goes on to (`searchAndStep`, `searchOnly` of
//! `assistantService.ts`).

use serde_json::{Value, json};

use super::{Outcome, Run, answer};
use crate::apps::rank_apps;
use crate::commands::normalize::normalize;
use crate::commands::this_pc::{keeps_said, mask_quotes};
use crate::commands::web::js::{self, patterns};
use crate::commands::web::split_step;
use crate::commands::{self, Context, Intent};
use crate::processes::match_processes;

/// The commands that only search the web, which a step said after them does not belong to.
const SEARCHES_THE_WEB: [&str; 2] = ["web-search", "youtube"];
/// Commands whose words stay on this PC (`KEPT_FROM_MODELS`): a step of theirs is never searched for.
const KEPT_FROM_MODELS: [&str; 13] = [
    "alarm",
    "clipboard-history",
    "find-duplicates",
    "found-file",
    "notes",
    "organize-files",
    "reminder",
    "rename-files",
    "search-everything",
    "search-files",
    "suggest-organization",
    "summarize-document",
    "undo-file-changes",
];
/// From this score a command is meant after a search, one that asks for what it is missing ("set a timer") too; a guess
/// at an app's name scores less.
const MEANT_STEP: f64 = 0.7;
/// From this score an installed app is the one that was named.
const APP_MATCH: f64 = 0.75;

patterns! {
    // A step whose object is what the search found ("email them to sam"): the search and that step are one request.
    OF_WHAT_WAS_FOUND = r"(?i)^[\w-]+(?:\s+(?:me|us))?(?:\s+(?:all|both|some|a\s+copy)(?:\s+of)?)?(?:\s+(?:about|to|with|on))?\s+(?:it|them|those|these|(?:that|this)(?!\s+(?:window|app|tab|pc|computer|screen|timer|alarm|reminder|note|stopwatch|volume|brightness|sound|music|song|video|track)\b)|the\s+(?:(?:first|second|third|top|best|last)\s+)?(?:results?|ones?|links?|pages?))\b";
    // A search of how something is done.
    HOW_TO = r"(?i)\bhow\s+(?:to|(?:do|can|could|should|would)\s+(?:i|you|we))\b";
}

/// A search and the step that it goes on to.
pub(super) struct Compound {
    search: Intent,
    pub step: Intent,
    /// The words of a step that is not done, nor searched for.
    unrun: Option<String>,
}

impl Compound {
    /// Whether the step is meant: a guess at an app's name only when an app that runs or is installed has it.
    pub fn is_meant(&self, run: &Run) -> bool {
        self.unrun.is_some() || self.step.score >= MEANT_STEP || names_an_app(&self.step, run)
    }
}

/// A step that only adds something here (a note, a reminder, a timer, an alarm), and deletes, clears or stops nothing:
/// it is done wherever it stands.
fn adds_here(step: &Intent) -> bool {
    let action = step.slots.get("action");
    match step.id {
        "notes" => action.and_then(Value::as_str) == Some("add"),
        "timer" => action.and_then(Value::as_str) == Some("start"),
        // The other actions of reminders and alarms say which one ("list", "cancel").
        "reminder" | "alarm" => action.is_none(),
        _ => false,
    }
}

/// The search and its step, when the words are both and the step is a command. A step that only adds something here
/// (a note, a reminder) is always done. Any other step is left in the search after a how-to and only "and" ("how to set
/// a timer and lock my computer"), or when it speaks of what was found; one whose words stay on this PC is then not
/// done, and not searched for either.
pub(super) fn search_and_step(
    text: &str,
    intent: Option<&Intent>,
    context: &Context,
) -> Option<Compound> {
    // A search, and then a step; "search … take a note …" is read as a look in the notes too, and is such a sentence.
    let looks_in_notes = |intent: &Intent| intent.id == "notes" && intent.slots["action"] == "list";
    if intent
        .is_some_and(|intent| !SEARCHES_THE_WEB.contains(&intent.id) && !looks_in_notes(intent))
    {
        return None;
    }
    let split = split_step(text)?;
    if keeps_said(text) {
        return None;
    }
    let search = commands::parse(split.head, context)?;
    let step = commands::parse(split.step, context)?;
    if !SEARCHES_THE_WEB.contains(&search.id) || SEARCHES_THE_WEB.contains(&step.id) {
        return None;
    }
    let refers = js::test(&OF_WHAT_WAS_FOUND, &normalize(split.step).text);
    // A quoted title ("How to Train Your Dragon") asks no how.
    let how_to = split.bare && js::test(&HOW_TO, &mask_quotes(&normalize(split.head).text));
    let one_request = !adds_here(&step) && (how_to || refers);
    // A timer's words stay here too: it may be given a name.
    if one_request && !KEPT_FROM_MODELS.contains(&step.id) && step.id != "timer" {
        return None;
    }
    Some(Compound {
        search,
        step,
        unrun: one_request.then(|| split.step.to_string()),
    })
}

/// A program's name without spaces, marks and case: "Acme Tool" runs as "acmetool".
fn bare(name: &str) -> String {
    name.to_lowercase()
        .chars()
        .filter(|&c| !(c.is_whitespace() || matches!(c, '.' | '_' | '-')))
        .collect()
}

/// Whether a guess at an app's name means an app that runs or is installed.
fn names_an_app(step: &Intent, run: &Run) -> bool {
    if !matches!(step.id, "close-app" | "open-app") {
        return false;
    }
    let Some(query) = step.slots.get("query").and_then(Value::as_str) else {
        return false;
    };
    // A program that runs can be closed, listed in the Start menu or not, but only by its own name.
    if step.id == "close-app"
        && run.platform.open_windows().is_ok_and(|windows| {
            match_processes(query, &windows, std::process::id())
                .matches
                .iter()
                .any(|one| bare(&one.name) == bare(query))
        })
    {
        return true;
    }
    run.platform.installed_apps().is_ok_and(|apps| {
        rank_apps(query, &apps, 1)
            .first()
            .is_some_and(|best| best.score >= APP_MATCH)
    })
}

pub(super) fn search_then_step(text: &str, compound: &Compound, run: &Run) -> Outcome {
    let found = answer(text, Some(&compound.search), run);
    if run.ticket.ended() {
        return found;
    }
    if let Some(rest) = &compound.unrun {
        return only_searched(found, rest, run);
    }
    let done = answer(text, Some(&compound.step), run);
    let speech: Vec<String> = [found.speech, done.speech].into_iter().flatten().collect();
    let mut cards = found.cards;
    cards.extend(done.cards);
    Outcome {
        cards,
        speech: (!speech.is_empty()).then(|| speech.join(" ")),
        pin: found.pin || done.pin,
        auto_close_ms: done.auto_close_ms,
        close_now: done.close_now,
        context: done.context,
    }
}

/// The search, with a card that says the rest of the sentence was not done.
fn only_searched(mut found: Outcome, rest: &str, run: &Run) -> Outcome {
    found.cards.push(run.card(
        "status",
        json!({
            "tone": "warning",
            "icon": "warning",
            "title": "I only searched",
            "detail": format!("I did not do \"{rest}\". Ask for it on its own."),
        }),
    ));
    found.pin = true;
    found
}

/// "open google and search for cats and email them to sam", with nothing here to take the whole: the search is made
/// with its own words, and the rest is said not to be done. None when the words are no search that goes on to more.
pub(super) fn search_only(text: &str, run: &Run) -> Option<Outcome> {
    let split = split_step(text)?;
    let search = commands::parse(split.head, run.context)?;
    if !SEARCHES_THE_WEB.contains(&search.id) {
        return None;
    }
    let found = answer(split.head, Some(&search), run);
    Some(only_searched(found, split.step, run))
}
