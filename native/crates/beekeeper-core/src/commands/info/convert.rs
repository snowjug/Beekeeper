//! "convert 5 km to miles", "how many feet in a mile" (`src/main/commands/info/convert.ts`).

use serde_json::json;

use super::units::parse_conversion;
use crate::commands::words::fuzzy_word;
use crate::commands::{Context, Found, Input};

pub(super) fn convert(input: &Input, _: &Context) -> Option<Found> {
    let mut text = input.text.clone();
    let mut corrected = false;
    if let Some((first, rest)) = input.tokens.split_first()
        && first != "convert"
        && fuzzy_word(first, "convert")
    {
        text = [&["convert".to_string()], rest].concat().join(" ");
        corrected = true;
    }
    let request = parse_conversion(&text)?;
    Some(Found {
        score: if corrected || !request.exact {
            0.85
        } else {
            0.95
        },
        slots: json!({ "value": request.value, "from": request.from.id, "to": request.to.id }),
    })
}
