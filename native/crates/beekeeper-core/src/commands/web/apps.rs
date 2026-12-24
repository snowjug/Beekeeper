//! Open and close an app (`apps-web/open-app.ts`, `close-app.ts`), with what they read of a name: the known apps and
//! sites (`apps`), "my browser" (`memory/typed.ts`) and the Windows settings pages that are not apps
//! (`system-control/settings-pages.ts`).

use serde_json::{Value, json};

use super::domain::parse_website;
use super::js::{self, patterns};
use crate::apps::{is_known_app, known_site, match_aliases, query_variants};
use crate::commands::words::{match_leading_verb, match_phrase, reads_exactly, strip_articles};
use crate::commands::{Context, Found, Input, Turn};
use crate::text::as_read;

const OPEN_VERBS: [&str; 8] = [
    "open", "launch", "start", "run", "fire up", "boot up", "bring up", "load",
];
const GO_VERBS: [&str; 2] = ["go to", "take me to"];
/// Words that stand for something said earlier, not for an app.
const NOT_AN_APP: [&str; 10] = [
    "it",
    "that",
    "this",
    "something",
    "anything",
    "everything",
    "one",
    "again",
    "over",
    "all",
];
const BEEKEEPER_SETTINGS: [&str; 5] = [
    "settings",
    "preferences",
    "app settings",
    "beekeeper settings",
    "assistant settings",
];
/// Words that may precede an address: "open the website bbc.co.uk".
const ADDRESS_WORDS: [&str; 10] = [
    "the", "a", "website", "web", "site", "page", "webpage", "url", "link", "address",
];
/// How long a question that offered a few apps is waited on.
const QUESTION_WINDOW_MS: i64 = 10 * 60_000;

const CLOSE_VERBS: [&str; 9] = [
    "close",
    "quit",
    "exit",
    "kill",
    "terminate",
    "end",
    "force quit",
    "force close",
    "shut down",
];
/// What these words stand for is not an app.
const NOT_TO_CLOSE: &[&str] = &[
    "it",
    "that",
    "this",
    "them",
    "me",
    "you",
    "yourself",
    "everything",
    "all",
    "all windows",
    "all apps",
    "all programs",
    "window",
    "windows",
    "this window",
    "that window",
    "current window",
    "tab",
    "tabs",
    "this tab",
    "current tab",
    "popup",
    "dialog",
    "app",
    "program",
    "application",
    "this app",
    "that app",
    "current app",
    "current",
    "active",
    "focused",
    "foreground",
    "other",
    "beekeeper",
    "assistant",
    "bar",
    "lid",
    "door",
];
/// "shut down my PC" is the power command, not an app.
const COMPUTER_WORDS: [&str; 13] = [
    "pc",
    "computer",
    "laptop",
    "machine",
    "system",
    "desktop",
    "device",
    "notebook",
    "workstation",
    "tablet",
    "now",
    "down",
    "everything",
];

/// What people call each Windows settings page.
const SETTINGS_PAGES: &[&str] = &[
    "wifi",
    "wi fi",
    "wi-fi",
    "wireless",
    "wireless network",
    "wifi network",
    "network",
    "internet",
    "wlan",
    "network and internet",
    "bluetooth",
    "blue tooth",
    "bluetooth and devices",
    "bluetooth devices",
    "display",
    "screen",
    "monitor",
    "brightness",
    "resolution",
    "screen resolution",
    "sound",
    "audio",
    "volume",
    "speaker",
    "speakers",
    "sound and audio",
];

patterns! {
    UP = r"^up\s+";
    DOWN = r"^down\s+";
    A_TASK = r"^task\s+(?!manager$|mgr$)\S";
    TASK = r"^task\s+";
    WINDOW_WORD = r"\s+(?:window|windows|process)$";
    APP_WORD = r"\s+(?:app|application|program)$";
    SETTINGS_APP = r"^(?:settings|preferences|dashboard)\s+(?:app|application|program)$";
    PATH_MARK = r"[\\/:]";
    BROWSER_REQUEST = r"^(?:(?:my|the) )?(?:(?:default web|default|main|favou?rite|preferred|usual|web|internet) )?browser[.!?]?$";
    WITH_SUFFIX = r"^(?:(?:open|show(?:\s+me)?|go\s+to|take\s+me\s+to|launch|view|bring\s+up|pull\s+up|check|adjust|manage|configure|access|change|see)\s+)?(?:(?:the|my|windows|system|pc)\s+)*(.+?)\s+(?:settings|setting|options|preferences|page|panel)$";
    BARE = r"^(?:open|show(?:\s+me)?|go\s+to|launch|view)\s+(?:the\s+|my\s+)?(wi-?fi|wi\s+fi|bluetooth)$";
    SPACES = r"\s+";
}

/// Whether the text asks for a Windows settings page ("open wifi settings"), which is no app.
fn asks_settings_page(text: &str) -> bool {
    if let Some(found) = js::captures(&WITH_SUFFIX, text)
        && let Some(phrase) = found[1]
        && match_phrase(phrase, SETTINGS_PAGES).is_some()
    {
        return true;
    }
    js::captures(&BARE, text)
        .and_then(|found| found[1])
        .is_some_and(|bare| {
            SETTINGS_PAGES.contains(&js::replace_first(&SPACES, bare, " ").as_str())
        })
}

/// Whether "my browser" or the like was said.
pub(crate) fn is_browser_request(query: &str) -> bool {
    let plain = js::single_spaces(&as_read(query)).trim().to_lowercase();
    js::test(&BROWSER_REQUEST, &plain)
}

/// Web addresses, URLs and file paths are never app names.
fn looks_like_address(query: &str) -> bool {
    if js::test(&PATH_MARK, query) {
        return true;
    }
    let mut words: Vec<&str> = query.split(' ').collect();
    let last = words.pop().unwrap_or_default();
    parse_website(last).is_some() && words.iter().all(|word| ADDRESS_WORDS.contains(word))
}

fn clean_open_query(rest: &str) -> String {
    js::replace_first(&UP, strip_articles(rest), "")
        .trim()
        .to_string()
}

/// `last.commandId !== 'open-app' && last.context?.['handedOnBy'] !== last.commandId`, the other way about.
fn asked_by_open_app(last: &Turn) -> bool {
    last.command_id.as_deref() == Some("open-app")
        || last
            .context
            .get("handedOnBy")
            .is_some_and(|by| match &last.command_id {
                Some(id) => by.as_str() == Some(id),
                None => by.is_null(),
            })
}

/// The slots of a request, which may be the answer to the last question: the previous turn offered a few apps for some
/// words, a short while ago, and this one names one of them (which is what the buttons say: "open" and the app's key).
fn after_question(query: &str, said: &str, context: &Context) -> Value {
    let plain = json!({ "query": query });
    let Some(last) = context.turns.last() else {
        return plain;
    };
    if context.now - last.at > QUESTION_WINDOW_MS || !asked_by_open_app(last) {
        return plain;
    }
    let offered = last.context.get("chooseFrom");
    let (Some(asked), Some(keys)) = (
        offered
            .and_then(|offered| offered.get("query"))
            .and_then(Value::as_str),
        offered
            .and_then(|offered| offered.get("keys"))
            .and_then(Value::as_array),
    ) else {
        return plain;
    };
    let names: Vec<&str> = keys.iter().filter_map(Value::as_str).collect();
    let same: Vec<&str> = names
        .iter()
        .copied()
        .filter(|key| clean_open_query(key) == query)
        .collect();
    let pick = if same.is_empty() {
        None
    } else if names.contains(&said) {
        Some(said)
    } else if same.len() == 1 {
        Some(same[0])
    } else {
        None
    };
    match pick {
        Some(pick) => json!({ "query": query, "from": asked, "pick": pick }),
        None => plain,
    }
}

/// A button of a question ("open" and an offered app's key) is that choice, before any rule about names and any other
/// command reads the words: "open settings" may name the Settings app that was offered. A button of an earlier question,
/// which other requests followed, still means what it offered while that is recent.
pub(crate) fn offered_choice(input: &Input, context: &Context) -> Option<Found> {
    let said = match_leading_verb(&input.text, &OPEN_VERBS)?.rest;
    let query = clean_open_query(&said);
    let slots = after_question(&query, &said, context);
    if slots["pick"] == said.as_str() {
        return Some(Found { score: 1.0, slots });
    }
    let asked = offer_of(&said, context)?
        .context
        .get("chooseFrom")?
        .get("query")?
        .clone();
    Some(Found {
        score: 1.0,
        slots: json!({ "query": query, "from": asked, "pick": said }),
    })
}

/// The latest recent question that offered an app of this key.
pub(crate) fn offer_of<'t>(key: &str, context: &Context<'t>) -> Option<&'t Turn> {
    context.turns.iter().rev().find(|turn| {
        context.now - turn.at <= QUESTION_WINDOW_MS
            && asked_by_open_app(turn)
            && turn
                .context
                .get("chooseFrom")
                .and_then(|offered| offered.get("keys"))
                .and_then(Value::as_array)
                .is_some_and(|keys| keys.iter().any(|offered| offered == key))
    })
}

pub fn open_app(input: &Input, context: &Context) -> Option<Found> {
    // "Calculator" said on its own is the app, not a sum.
    if input.text == "calculator" || input.text == "calc" {
        return Some(Found {
            score: 0.8,
            slots: json!({ "query": "calculator" }),
        });
    }
    // "go to downloads" goes to a folder; "go to sleep" and "go to youtube" are for others.
    if let Some(going) = match_leading_verb(&input.text, &GO_VERBS)
        && going.exact
    {
        let place = clean_open_query(&going.rest);
        let is_place = match_aliases(&query_variants(&place), true)
            .iter()
            .any(|(alias, _)| alias.place);
        return is_place.then(|| Found {
            score: 0.93,
            slots: json!({ "query": place }),
        });
    }
    let verb = match_leading_verb(&input.text, &OPEN_VERBS)?;
    let query = clean_open_query(&verb.rest);
    if query.is_empty() || query.split(' ').count() > 4 || NOT_AN_APP.contains(&query.as_str()) {
        return None;
    }
    // Other commands own these: Windows settings pages, Beekeeper's settings and websites.
    if asks_settings_page(&input.text) || BEEKEEPER_SETTINGS.contains(&query.as_str()) {
        return None;
    }
    if looks_like_address(&query) {
        return None;
    }
    // "my browser" names no app: it is the browser that the user told about.
    let certain =
        is_known_app(&query) || known_site(&query).is_some() || is_browser_request(&query);
    let words = query.split(' ').count();
    let score = if !verb.exact {
        certain.then_some(0.85)?
    } else if certain {
        0.93
    } else if !matches!(verb.verb, "start" | "run") {
        0.62
    } else {
        // "start" and "run" with an unknown name only count for short names ("start discord").
        (words <= 3).then_some(0.52)?
    };
    Some(Found {
        score,
        slots: after_question(&query, &verb.rest, context),
    })
}

fn clean_close_query(rest: &str) -> String {
    let mut query = js::replace_first(&DOWN, strip_articles(rest), "");
    if js::test(&A_TASK, &query) {
        query = js::replace_first(&TASK, &query, "");
    }
    let mut query = js::replace_first(&WINDOW_WORD, &query, "");
    // "The settings app" (a "dashboard app" or a "preferences app") is an app, as "open the settings app" opens it, so it
    // keeps its "app".
    if !js::test(&SETTINGS_APP, &query) {
        query = js::replace_first(&APP_WORD, &query, "");
    }
    strip_articles(&query).trim().to_string()
}

pub fn close_app(input: &Input, _context: &Context) -> Option<Found> {
    let verb = match_leading_verb(&input.text, &CLOSE_VERBS)?;
    let query = clean_close_query(&verb.rest);
    if query.is_empty() || query.split(' ').count() > 4 || NOT_TO_CLOSE.contains(&query.as_str()) {
        return None;
    }
    if verb.verb == "shut down" && COMPUTER_WORDS.contains(&query.as_str()) {
        return None;
    }
    let known = is_known_app(&query);
    let score = if !verb.exact {
        // Typos are only forgiven for the everyday verbs: "edit notepad" must never close Notepad.
        (known && matches!(verb.verb, "close" | "quit")).then_some(0.85)?
    } else if known {
        0.93
    } else if matches!(verb.verb, "kill" | "terminate" | "end" | "exit") {
        0.58
    } else {
        0.62
    };
    // Said aloud, only an app of exactly that name is closed.
    let slots = if reads_exactly() {
        json!({ "query": query, "heard": true })
    } else {
        json!({ "query": query })
    };
    Some(Found { score, slots })
}
