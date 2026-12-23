//! Open and close an app (`apps-web/open-app.ts`, `close-app.ts`), with what they read of a name: the known apps
//! (`system/appAliases.ts`), sites (`sites.ts`), "my browser" (`memory/typed.ts`) and the Windows settings pages that
//! are not apps (`system-control/settings-pages.ts`).

use icu_normalizer::{ComposingNormalizerBorrowed, DecomposingNormalizerBorrowed};
use serde_json::{Value, json};

use super::domain::parse_website;
use super::js::{self, patterns};
use crate::commands::words::{fuzzy_equals, match_leading_verb, match_phrase, strip_articles};
use crate::commands::{Context, Found, Input, Turn};
use crate::text::as_read;

const OPEN_VERBS: [&str; 8] = [
    "open", "launch", "start", "run", "fire up", "boot up", "bring up", "load",
];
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

/// The phrases that people call each app of the alias table by.
const APP_PHRASES: &[&[&str]] = &[
    &[
        "vs code",
        "vscode",
        "visual studio code",
        "code",
        "v s code",
        "visual code",
    ],
    &[
        "explorer",
        "file explorer",
        "files",
        "file manager",
        "windows explorer",
        "my files",
    ],
    &["task manager", "taskmanager", "task mgr", "taskmgr"],
    &[
        "settings",
        "windows settings",
        "system settings",
        "pc settings",
    ],
    &["calculator", "calc", "windows calculator"],
    &["notepad", "note pad", "text editor"],
    &["edge", "microsoft edge", "ms edge"],
    &[
        "chrome",
        "google chrome",
        "crome",
        "chrom",
        "krome",
        "crow",
        "chrome browser",
    ],
    &["firefox", "mozilla firefox", "fire fox"],
    &["teams", "microsoft teams", "ms teams", "team", "tims"],
    &["outlook", "microsoft outlook", "ms outlook"],
    &[
        "spotify",
        "spotify music",
        "spotty fi",
        "spot a fi",
        "spotifi",
    ],
    &["word", "ms word", "microsoft word"],
    &["excel", "ms excel", "microsoft excel"],
    &[
        "powerpoint",
        "power point",
        "ms powerpoint",
        "microsoft powerpoint",
        "ppt",
    ],
    &["onenote", "one note", "microsoft onenote"],
    &["terminal", "windows terminal", "wt"],
    &["cmd", "command prompt", "command line", "console"],
    &["powershell", "power shell", "windows powershell"],
    &["paint", "ms paint", "mspaint", "microsoft paint"],
    &[
        "snipping tool",
        "snip",
        "snipping",
        "snip and sketch",
        "screen snip",
    ],
    &["control panel", "control"],
    &["store", "microsoft store", "app store", "windows store"],
    &["regedit", "registry editor"],
    &[
        "downloads",
        "downloads folder",
        "download folder",
        "my downloads",
    ],
    &[
        "documents",
        "documents folder",
        "docs folder",
        "my documents",
    ],
    &[
        "pictures",
        "pictures folder",
        "picture folder",
        "photos folder",
        "my pictures",
    ],
    &["desktop", "desktop folder"],
    &["music", "music folder"],
    &["videos", "videos folder", "video folder"],
    &[
        "this pc",
        "my pc",
        "computer",
        "my computer",
        "this computer",
    ],
    &["recycle bin", "trash", "bin"],
];

/// The spoken names of the sites that "open <name>" opens when no installed app has the name.
const SITE_NAMES: &[&str] = &[
    "youtube",
    "you tube",
    "gmail",
    "google mail",
    "github",
    "git hub",
    "reddit",
    "x",
    "twitter",
    "x twitter",
    "facebook",
    "instagram",
    "insta",
    "netflix",
    "amazon",
    "linkedin",
    "linked in",
    "wikipedia",
    "wiki",
    "stack overflow",
    "stackoverflow",
    "chatgpt",
    "chat gpt",
    "outlook web",
    "outlook web app",
    "outlook online",
    "outlook on the web",
    "google",
    "bing",
    "google maps",
    "google drive",
    "google docs",
    "google calendar",
    "google translate",
    "twitch",
    "tiktok",
    "tik tok",
    "pinterest",
    "hacker news",
    "duckduckgo",
    "duck duck go",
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
    APP_WORD = r"\s+(?:app|application|program|window|windows|process)$";
    PATH_MARK = r"[\\/:]";
    NOT_IN_NAMES = r"[^\p{L}\p{M}\p{N}]+";
    GENERIC_SUFFIX = r"\s+(?:app|application|program|software|browser|client)$";
    SITE_SUFFIX = r"\s+(?:website|web site|site|web)$";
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

fn normalize_app_name(name: &str) -> String {
    let plain: String = DecomposingNormalizerBorrowed::new_nfkd()
        .normalize(name)
        .chars()
        .filter(|c| !('\u{300}'..='\u{36f}').contains(c))
        .collect();
    let written = ComposingNormalizerBorrowed::new_nfc()
        .normalize(&plain)
        .to_lowercase()
        .replace("++", " plus plus ")
        .replace('#', " sharp ")
        .replace('&', " and ");
    js::replace_all(&NOT_IN_NAMES, &written, " ")
        .trim()
        .to_string()
}

/// "the Calculator app" -> ["calculator app", "calculator"].
fn query_variants(raw: &str) -> Vec<String> {
    let name = normalize_app_name(raw);
    let literal = strip_articles(&name);
    if literal.is_empty() {
        return Vec::new();
    }
    let bare = js::replace_first(&GENERIC_SUFFIX, literal, "");
    let mut variants = vec![literal.to_string()];
    if !bare.is_empty() && bare != literal {
        variants.push(bare);
    }
    variants
}

/// Whether the name is one that an app of the alias table is called by, or a typo of one.
fn is_known_app(query: &str) -> bool {
    let variants = query_variants(query);
    APP_PHRASES
        .iter()
        .copied()
        .flatten()
        .any(|phrase| variants.iter().any(|variant| fuzzy_equals(variant, phrase)))
}

fn is_known_site(query: &str) -> bool {
    let spaced = js::single_spaces(&query.trim().to_lowercase());
    let text = strip_articles(&spaced);
    !text.is_empty()
        && (match_phrase(text, SITE_NAMES).is_some()
            || match_phrase(&js::replace_first(&SITE_SUFFIX, text, ""), SITE_NAMES).is_some())
}

fn is_browser_request(query: &str) -> bool {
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

pub fn open_app(input: &Input, context: &Context) -> Option<Found> {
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
    let certain = is_known_app(&query) || is_known_site(&query) || is_browser_request(&query);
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
    let query = js::replace_first(&APP_WORD, &query, "");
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
    Some(Found {
        score,
        slots: json!({ "query": query }),
    })
}
