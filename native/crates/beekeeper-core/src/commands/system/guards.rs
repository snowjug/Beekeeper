//! Commands ported as guards: each takes sentences that a command of this module would otherwise take.

use std::sync::LazyLock;

use fancy_regex::Regex;
use serde_json::json;

use super::{found, matches, regex};
use crate::commands::{Context, Found, Input, words};

/// What people call each Windows settings page.
const PAGE_PHRASES: [(&str, &[&str]); 4] = [
    (
        "wifi",
        &[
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
        ],
    ),
    (
        "bluetooth",
        &[
            "bluetooth",
            "blue tooth",
            "bluetooth and devices",
            "bluetooth devices",
        ],
    ),
    (
        "display",
        &[
            "display",
            "screen",
            "monitor",
            "brightness",
            "resolution",
            "screen resolution",
        ],
    ),
    (
        "sound",
        &[
            "sound",
            "audio",
            "volume",
            "speaker",
            "speakers",
            "sound and audio",
        ],
    ),
];

/// "wifi settings", "show me my display options".
static WITH_SUFFIX: LazyLock<Regex> = LazyLock::new(|| {
    regex(
        r"^(?:(?:open|show(?:\s+me)?|go\s+to|take\s+me\s+to|launch|view|bring\s+up|pull\s+up|check|adjust|manage|configure|access|change|see)\s+)?(?:(?:the|my|windows|system|pc)\s+)*(.+?)\s+(?:settings|setting|options|preferences|page|panel)$",
    )
});
/// "open wifi": only for pages that are not also everyday words.
static BARE: LazyLock<Regex> = LazyLock::new(|| {
    regex(
        r"^(?:open|show(?:\s+me)?|go\s+to|launch|view)\s+(?:the\s+|my\s+)?(wi-?fi|wi\s+fi|bluetooth)$",
    )
});
static SPACES: LazyLock<Regex> = LazyLock::new(|| regex(r"\s+"));
static ALL_PHRASES: LazyLock<Vec<&str>> = LazyLock::new(|| {
    PAGE_PHRASES
        .iter()
        .flat_map(|(_, phrases)| phrases.iter().copied())
        .collect()
});

fn page_of(phrase: &str) -> Option<&'static str> {
    PAGE_PHRASES
        .iter()
        .find(|(_, phrases)| phrases.contains(&phrase))
        .map(|(page, _)| *page)
}

fn named_part<'t>(pattern: &Regex, text: &'t str) -> Option<&'t str> {
    let found = pattern.captures(text).ok().flatten()?;
    found.get(1).map(|part| part.as_str())
}

/// "sound settings", "open the display settings" (`system-control/settings-pages.ts`).
pub(super) fn settings_pages(input: &Input, _: &Context) -> Option<Found> {
    let page = |score, page| found(score, json!({ "page": page }));
    if let Some(phrase) = named_part(&WITH_SUFFIX, &input.text)
        && let Some(known) = words::match_phrase(phrase, &ALL_PHRASES).and_then(page_of)
    {
        return Some(page(0.95, known));
    }
    let bare = named_part(&BARE, &input.text)?;
    page_of(&SPACES.replace(bare, " ")).map(|known| page(0.9, known))
}

/// "circle to search", "circle this", "search my screen" (`assistant/circle-to-search.ts`).
static CIRCLE_PATTERNS: LazyLock<[Regex; 4]> = LazyLock::new(|| {
    [
        r"^(?:(?:start|open|launch|run|activate|use|begin|trigger|turn on|fire up)\s+)?(?:the\s+)?circle(?:\s+to)?\s+search$",
        r"^circle\s+(?:this|that|it|something|(?:something\s+)?on\s+(?:my\s+|the\s+)?screen|the screen|my screen)$",
        r"^(?:search|scan|read|look at)\s+(?:(?:on|what's on)\s+)?(?:my|the|this)\s+(?:screen|display|monitor)$",
        r"^what(?:'s| is)\s+on\s+(?:my|the)\s+(?:screen|display|monitor)$",
    ]
    .map(regex)
});

pub(super) fn circle_to_search(input: &Input, _: &Context) -> Option<Found> {
    let (tokens, corrected) =
        words::correct_tokens(&input.tokens, &["circle", "search"], |at, _| at < 4);
    let text = tokens.join(" ");
    CIRCLE_PATTERNS
        .iter()
        .any(|pattern| matches(pattern, &text))
        .then(|| found(if corrected { 0.85 } else { 0.97 }, json!({})))
}
