//! "what is 15% of 80", "5 times 7" (`src/main/commands/info/calculate.ts`).

use serde_json::json;

use super::math::{self, Kind, Read};
use crate::commands::web::js::{self, patterns};
use crate::commands::words::match_leading_verb;
use crate::commands::{Context, Found, Input};

/// Long verbs forgive typos ("calcualte"); the short ones of `EXACT_VERB` do not.
const FUZZY_VERBS: [&str; 3] = ["calculate", "compute", "evaluate"];

patterns! {
    EXACT_VERB = r"^(?:calc|solve|work out|figure out)\s+(.+)$";
    QUESTION_PREFIX = r"^(?:what is|what's|whats|what are|how much is|how much are|what does)\s+(.+)$";
    FILLER_PREFIX = r"^(?:the\s+)?(?:(?:result|answer|value|sum|product) of\s+|answer to\s+)?";
    TRAILING_EQUALS = r"\s*(?:=|equals?)$";
    DATE_LIKE = r"^\d{4}-\d{1,2}-\d{1,2}$";
}

/// What a verb or a question leaves of a request.
struct Sum {
    source: String,
    score: f64,
    /// A verb asked for a calculation: a broken one is explained and a lone number answered.
    explicit: bool,
}

fn without_equals(text: &str) -> String {
    js::replace_first(&TRAILING_EQUALS, text, "")
}

fn asked(text: &str) -> Option<Sum> {
    let sum = |rest: &str, score, explicit| Sum {
        source: without_equals(&js::replace_first(&FILLER_PREFIX, rest, "")),
        score,
        explicit,
    };
    if let Some(verb) = match_leading_verb(text, &FUZZY_VERBS) {
        return Some(sum(&verb.rest, if verb.exact { 0.95 } else { 0.85 }, true));
    }
    let rest = |pattern| js::captures(pattern, text).and_then(|groups| groups[1]);
    if let Some(rest) = rest(&EXACT_VERB) {
        return Some(sum(rest, 0.95, true));
    }
    rest(&QUESTION_PREFIX).map(|rest| sum(rest, 0.95, false))
}

pub(super) fn calculate(input: &Input, _: &Context) -> Option<Found> {
    let text = without_equals(&input.text);
    let found = |source: &str, score| {
        Some(Found {
            score,
            slots: json!({ "source": source }),
        })
    };
    if let Some(sum) = asked(&text) {
        return match math::evaluate(&sum.source) {
            // "calculate 2 +" is a calculation gone wrong and gets an explanation; "calculate the tip" and "what is
            // the weather" are not maths and belong to others.
            Read::SyntaxError { unrecognized } => {
                if sum.explicit && !unrecognized {
                    found(&sum.source, 0.7)
                } else {
                    None
                }
            }
            // Only a verb makes a lone number worth answering.
            Read::Value {
                kind: Kind::Literal,
                ..
            } if !sum.explicit => None,
            _ => found(&sum.source, sum.score),
        };
    }
    if js::test(&DATE_LIKE, &text) {
        return None;
    }
    match math::evaluate(&text) {
        Read::Value {
            kind: Kind::Operation,
            ..
        }
        | Read::Failed {
            kind: Kind::Operation,
            ..
        } => found(&text, 0.9),
        _ => None,
    }
}
