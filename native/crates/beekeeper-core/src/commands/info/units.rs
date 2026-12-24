//! The units that are converted (`src/main/commands/lib/units.ts`, its table generated), how one is found by name, and
//! how a request to convert is read.

use std::sync::LazyLock;

use serde::{Deserialize, Serialize};

use crate::commands::web::js::{self, patterns};
use crate::commands::words::{find_number, format_value, fuzzy_word, to_precision};
use crate::text::js_trim;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Category {
    Length,
    Weight,
    Temperature,
    Data,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Unit {
    pub id: String,
    pub category: Category,
    /// Size of one unit in its category's base unit (metre, gram, byte); unused for temperature.
    factor: f64,
    singular: String,
    pub plural: String,
    symbol: String,
    /// Data sizes and temperatures read better as "2 GB" and "100°F" than as long names.
    use_symbol: bool,
    aliases: Vec<String>,
}

static UNITS: LazyLock<Vec<Unit>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../generated/units.json"))
        .expect("generated/units.json is written by gen/generate.mjs")
});

pub fn unit(id: &str) -> Option<&'static Unit> {
    UNITS.iter().find(|unit| unit.id == id)
}

/// A unit by name, symbol or common misspelling ("kilometres", "lbs", "celcius"); false when it took a typo to find.
pub fn find_unit(phrase: &str) -> Option<(&'static Unit, bool)> {
    let phrase = js_trim(phrase);
    let key = js::single_spaces(phrase.strip_suffix('.').unwrap_or(phrase));
    if key.is_empty() {
        return None;
    }
    let named = |name: &str| {
        UNITS
            .iter()
            .find(|unit| unit.aliases.iter().any(|alias| alias == name))
    };
    if let Some(unit) = named(&key).or_else(|| key.strip_suffix('s').and_then(named)) {
        return Some((unit, true));
    }
    if key.contains(' ') {
        return None;
    }
    // Typos are forgiven in the longer names only.
    UNITS
        .iter()
        .flat_map(|unit| unit.aliases.iter().map(move |alias| (unit, alias)))
        .find(|(_, alias)| alias.len() >= 5 && fuzzy_word(&key, alias))
        .map(|(unit, _)| (unit, false))
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Converted {
    Value(f64),
    /// The units measure different things.
    Incompatible,
    BelowAbsoluteZero,
}

pub fn convert(value: f64, from: &Unit, to: &Unit) -> Converted {
    if from.category != to.category {
        return Converted::Incompatible;
    }
    if from.category == Category::Temperature {
        let celsius = match from.id.as_str() {
            "f" => ((value - 32.0) * 5.0) / 9.0,
            "k" => value - 273.15,
            _ => value,
        };
        if celsius < -273.15 - 1e-9 {
            return Converted::BelowAbsoluteZero;
        }
        let converted = match to.id.as_str() {
            "f" => (celsius * 9.0) / 5.0 + 32.0,
            "k" => celsius + 273.15,
            _ => celsius,
        };
        return Converted::Value(to_precision(converted, 12));
    }
    Converted::Value(to_precision((value * from.factor) / to.factor, 12))
}

/// "3.1069 miles", "100°F", "2 GB"; when `spoken` the unit is always written out in words.
pub fn format_quantity(value: f64, unit: &Unit, fraction_digits: usize, spoken: bool) -> String {
    let text = format_value(value, fraction_digits);
    if !spoken {
        if unit.category == Category::Temperature {
            return format!("{text}{}", unit.symbol);
        }
        if unit.use_symbol {
            return format!("{text} {}", unit.symbol);
        }
    }
    let name = if text == "1" {
        &unit.singular
    } else {
        &unit.plural
    };
    format!("{text} {name}")
}

pub struct Request {
    pub value: f64,
    pub from: &'static Unit,
    pub to: &'static Unit,
    /// False when a unit was recognised through typo tolerance.
    pub exact: bool,
}

patterns! {
    HOW_MANY = r"^how many (.+?) (?:(?:are|is) )?(?:there )?(?:in|per|is|are|equals?) (.+)$";
    CONVERT_VERB = r"^(?:(?:convert|change|turn|translate|express|work out)\s+(?:me\s+)?|(?:what is|what's|whats|what are|how much is|how much are|how much|calculate|tell me|give me|show me)\s+)";
    EXPLICIT_CONVERT = r"^(?:convert|change|turn|translate|express)";
}

const CONNECTORS: [&str; 7] = ["to", "into", "in", "as", "equals", "equal", "="];

/// "5 km", "a mile", "half an inch", "minus ten celsius": the value, its unit and whether the unit was spelled right.
fn quantity(tokens: &[String], require_number: bool) -> Option<(f64, &'static Unit, bool)> {
    let negative = matches!(
        tokens.first().map(String::as_str),
        Some("minus" | "negative")
    );
    let mut at = usize::from(negative);
    let article = |at: usize| matches!(tokens.get(at).map(String::as_str), Some("a" | "an"));
    let mut value = 1.0;
    if let Some(number) = find_number(tokens, at).filter(|number| number.start == at) {
        value = number.value;
        at = number.end;
    } else if article(at) {
        at += 1;
    } else if tokens.get(at).is_some_and(|token| token == "half") {
        value = 0.5;
        at += 1;
        if article(at) {
            at += 1;
        }
    } else if require_number {
        return None;
    }
    let (unit, exact) = find_unit(&tokens.get(at..).unwrap_or_default().join(" "))?;
    let sign = if negative { -1.0 } else { 1.0 };
    Some((sign * value, unit, exact))
}

fn words(text: &str) -> Vec<String> {
    text.split(' ').map(str::to_string).collect()
}

/// "5km" as "5 km".
fn spaced(text: &str) -> String {
    let mut spaced = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        spaced.push(c);
        if c.is_ascii_digit()
            && chars
                .peek()
                .is_some_and(|&next| next.is_ascii_lowercase() || next == '°')
        {
            spaced.push(' ');
        }
    }
    spaced
}

/// "convert 5 km to miles", "10 pounds in kg", "how many feet in a mile", "5km to mi", of lower-case text.
pub fn parse_conversion(text: &str) -> Option<Request> {
    let text = spaced(text);
    if let Some(groups) = js::captures(&HOW_MANY, &text) {
        let (to, target_exact) = find_unit(groups[1]?)?;
        let (value, from, source_exact) = quantity(&words(groups[2]?), false)?;
        return Some(Request {
            value,
            from,
            to,
            exact: target_exact && source_exact,
        });
    }

    let verb_end = js::find_from(&CONVERT_VERB, &text, 0).map(|(_, end)| end);
    let explicit = verb_end.is_some_and(|end| js::test(&EXPLICIT_CONVERT, &text[..end]));
    let tokens = words(&text[verb_end.unwrap_or(0)..]);
    (1..tokens.len().saturating_sub(1))
        .filter(|&split| CONNECTORS.contains(&tokens[split].as_str()))
        .find_map(|split| {
            let (value, from, source_exact) = quantity(&tokens[..split], !explicit)?;
            let (to, target_exact) = find_unit(&tokens[split + 1..].join(" "))?;
            Some(Request {
                value,
                from,
                to,
                exact: source_exact && target_exact,
            })
        })
}
