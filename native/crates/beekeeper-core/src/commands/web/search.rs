//! Web and YouTube searches (`apps-web/web-search.ts`, `youtube.ts`, `tidyQuery` of `cards.ts`).

use serde_json::json;

use super::js::{self, patterns};
use crate::commands::words::match_leading_verb;
use crate::commands::{Context, Found, Input};

/// The length of the longest search, in the UTF-16 units that the app counts.
const MAX_QUERY_UNITS: usize = 200;

patterns! {
    // "google best pizza", "bing weather paris", "google search for cats".
    ENGINE_FIRST = r"^(google|bing)\s+(?:search\s+)?(?:for\s+|about\s+)?(.+)$";
    // "search for cats", "look up electron docs", "search the web for x", "find x on google".
    VERB_FIRST = r"^(?:(?:do|run|perform)\s+a\s+)?(?:(?:web|internet|online)\s+)?(search|look\s?up|find)\s+(.+)$";
    LEADING_ENGINE = r"^(?:(?:on|in|using|with|via|through)\s+)?(?:the\s+)?(web|internet|net|online|google|bing|youtube)(?:\s+(?:for|about))?\s+(.+)$";
    ONLY_AN_ENGINE = r"^(?:the\s+)?(?:web|internet|net|online|google|bing)$";
    TRAILING_ENGINE = r"^(.+?)\s+(?:(?:on|in|using|with|via|through)\s+(?:the\s+)?(web|internet|net|google|bing|youtube)|online)$";
    // Searching these is a job for other commands (notes, screen search, definitions).
    NOT_A_WEB_QUERY = r"^(?:for|about|up|the|a|an|me|something|anything|this|that|it|these|those|the screen|my screen|screen|the image|this image|what'?s on (?:my )?screen)$|^(?:(?:my|the)\s+)?(?:notes?|reminders?|timers?|alarms?|history)(?:\s|$)";
    DEFINITION_QUERY = r"^(?:the\s+)?(?:meaning|definitions?)\s+of\b";
    LEADING_PREPOSITION = r"^(?:for|about|up)\s+";

    // "play despacito on youtube", "watch cat videos on youtube".
    PLAY_ON_YOUTUBE = r"^(?:play|watch|put on|stream|show me|show)\s+(.+?)\s+(?:on|in|from|via|using|at)\s+youtube$";
    // "search for cats on youtube", "look up lofi on youtube".
    SEARCH_ON_YOUTUBE = r"^(?:search|find|look\s?up)\s+(?:for\s+)?(.+?)\s+(?:on|in|from|via|using|at)\s+youtube$";
    // "search youtube for cats", "find on youtube cats".
    SEARCH_YOUTUBE = r"^(?:search|find|look\s?up)\s+(?:on\s+|in\s+)?youtube(?:\s+for)?\s+(.+)$";
    // "youtube lofi beats", "youtube search cats".
    YOUTUBE_FIRST = r"^youtube\s+(?:search\s+)?(?:for\s+)?(.+)$";
    FILLER = r"^(?:some|a|an|the|any)\s+";
    // "open youtube and search for cats", "go to youtube and play despacito".
    OPEN_THEN = r"^(?:open|go\s+to|launch|take\s+me\s+to)\s+you\s?tube\s+(?:and\s+(?:then\s+)?|then\s+)?(?:search|look\s?up|find|play|watch|put\s+on)\s+(?:(?:for|up)\s+)?(.+)$";
    // "open google and search for cats", "open chrome and search cats": the search is made, in the default browser.
    BROWSER_THEN = r"^(?:open|go\s+to|launch|start|take\s+me\s+to)\s+(google|bing|google\s+chrome|chrome|microsoft\s+edge|edge|firefox|(?:(?:the|my)\s+)?browser)\s+(?:and\s+(?:then\s+)?|then\s+)(?:search|look\s?up|find|google)\s+(?:(?:for|up)\s+)?(.+)$";
    // A request that goes on to another step ("search for cats and email them to sam", "… cats. save it") is not only a
    // search.
    MORE_STEPS = r"(?:\b(?:and|then)\s+|[.?!;]\s+)(?:(?:then|please|and)\s+)?(?:open|copy|send|e-?mail|save|tell|show|read|download|click|summari[sz]e|attach|share|print|delete)\b";
    ON_YOUTUBE = r"^(?:on\s+)?youtube\b";
}

/// Whitespace collapsed, and no longer than a search may be.
fn tidy_query(text: &str) -> String {
    let mut units = 0;
    js::single_spaces(text)
        .trim_matches(' ')
        .chars()
        .take_while(|c| {
            units += c.len_utf16();
            units <= MAX_QUERY_UNITS
        })
        .collect()
}

struct Search {
    engine: &'static str,
    query: String,
    score: f64,
}

fn engine_of(word: &str) -> Option<&'static str> {
    match word {
        "google" => Some("google"),
        "bing" => Some("bing"),
        _ => None,
    }
}

fn finish(engine: Option<&'static str>, query: &str, score: f64) -> Option<Search> {
    let query = tidy_query(query);
    if query.is_empty() || js::test(&NOT_A_WEB_QUERY, &query) {
        return None;
    }
    // Another command (define) is the better home for "look up the meaning of ...".
    let score = if js::test(&DEFINITION_QUERY, &query) {
        score.min(0.55)
    } else {
        score
    };
    Some(Search {
        engine: engine.unwrap_or("bing"),
        query,
        score,
    })
}

fn parse_search(text: &str) -> Option<Search> {
    if let Some(then) = js::captures(&BROWSER_THEN, text) {
        let (browser, query) = (then[1].unwrap_or_default(), then[2].unwrap_or_default());
        if js::test(&MORE_STEPS, query) || js::test(&ON_YOUTUBE, query) {
            return None;
        }
        // The browser named says which search it usually makes; "my browser" says nothing.
        let engine = if browser.contains("bing") || browser.contains("edge") {
            Some("bing")
        } else if browser.contains("browser") {
            None
        } else {
            Some("google")
        };
        return finish(engine, query, 0.95);
    }
    if let Some(first) = js::captures(&ENGINE_FIRST, text) {
        return finish(
            first[1].and_then(engine_of),
            first[2].unwrap_or_default(),
            0.95,
        );
    }
    let found = js::captures(&VERB_FIRST, text)?;
    let verb = found[1].unwrap_or_default();
    let mut rest = found[2].unwrap_or_default();
    let mut engine = None;
    let mut explicit = false;

    if let Some(leading) = js::captures(&LEADING_ENGINE, rest) {
        if leading[1] == Some("youtube") {
            return None;
        }
        engine = leading[1].and_then(engine_of);
        explicit = true;
        rest = leading[2].unwrap_or_default();
    } else if js::test(&ONLY_AN_ENGINE, rest) {
        return None;
    }

    if let Some(trailing) = js::captures(&TRAILING_ENGINE, rest) {
        if trailing[2] == Some("youtube") {
            return None;
        }
        engine = engine.or_else(|| trailing[2].and_then(engine_of));
        explicit = true;
        rest = trailing[1].unwrap_or_default();
    }

    if verb == "find" && !explicit {
        return None;
    }
    let score = if explicit {
        0.95
    } else if verb == "search" {
        0.9
    } else {
        0.85
    };
    finish(
        engine,
        &js::replace_first(&LEADING_PREPOSITION, rest, ""),
        score,
    )
}

pub fn web_search(input: &Input, _context: &Context) -> Option<Found> {
    let search = parse_search(&input.text).or_else(|| {
        // "serach for cats": a typo in the verb is forgiven, with less confidence.
        let fixed = match_leading_verb(&input.text, &["search"]).filter(|fixed| !fixed.exact)?;
        let mut retry = parse_search(format!("search {}", fixed.rest).trim())?;
        retry.score = retry.score.min(0.8);
        Some(retry)
    })?;
    Some(Found {
        score: search.score,
        slots: json!({ "engine": search.engine, "query": search.query }),
    })
}

pub fn youtube(input: &Input, _context: &Context) -> Option<Found> {
    let opened = js::captures(&OPEN_THEN, &input.text).and_then(|found| found[1]);
    if opened.is_some_and(|query| js::test(&MORE_STEPS, query)) {
        return None;
    }
    [
        &OPEN_THEN,
        &PLAY_ON_YOUTUBE,
        &SEARCH_ON_YOUTUBE,
        &SEARCH_YOUTUBE,
        &YOUTUBE_FIRST,
    ]
    .into_iter()
    .find_map(|pattern| {
        let found = js::captures(pattern, &input.text)?[1]?;
        let query = tidy_query(&js::replace_first(&FILLER, found, ""));
        (!query.is_empty()).then(|| Found {
            score: 0.95,
            slots: json!({ "query": query }),
        })
    })
}
