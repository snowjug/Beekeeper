//! The daily briefing (`info/briefing.ts`).

use std::sync::LazyLock;

use serde_json::json;

use crate::commands::web::js::{self, Regex};
use crate::commands::{Context, Found, Input, words};

static PATTERNS: LazyLock<[Regex; 4]> = LazyLock::new(|| {
    [
        r"^good\s+(?:morning|afternoon|evening|day)(?:\s+beekeeper)?$",
        r"^(?:brief|catch)\s+me(?:\s+up)?$",
        r"^(?:give\s+me\s+)?(?:a\s+|my\s+|the\s+)?(?:daily\s+|morning\s+|day\s+)?(?:briefing|brief|rundown|summary|update)(?:\s+(?:for\s+)?(?:today|the\s+day))?$",
        r"^(?:what\s+does\s+my\s+day\s+look\s+like|how(?:'s|\s+is)\s+my\s+day\s+looking|what(?:'s|\s+is)\s+(?:on|happening|going\s+on)\s+today|what\s+do\s+i\s+have\s+(?:on\s+)?today)$",
    ]
    .map(js::regex)
});

const PHRASES: [&str; 6] = [
    "good morning",
    "brief me",
    "daily briefing",
    "morning briefing",
    "give me my briefing",
    "what does my day look like",
];

pub(super) fn briefing(input: &Input, _: &Context) -> Option<Found> {
    let score = if PATTERNS
        .iter()
        .any(|pattern| js::test(pattern, &input.text))
    {
        0.93
    } else {
        words::match_phrase(&input.text, &PHRASES)?;
        0.8
    };
    Some(Found {
        score,
        slots: json!({}),
    })
}
