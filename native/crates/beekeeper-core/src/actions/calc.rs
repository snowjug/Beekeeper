//! Sums and unit conversions (`commands/info/calculate.ts`, `convert.ts`).

use serde_json::{Value, json};

use super::{Outcome, Run};
use crate::commands::info::math::{self, Failure, Read};
use crate::commands::info::units::{self, Category, Converted};
use crate::commands::words::format_value;

/// How the functions of an expression are read aloud.
const SPOKEN_FUNCTIONS: [(&str, &str); 11] = [
    ("sqrt", "the square root of "),
    ("cbrt", "the cube root of "),
    ("abs", "the absolute value of "),
    ("round", "round "),
    ("floor", "floor "),
    ("ceil", "ceiling "),
    ("sin", "sine of "),
    ("cos", "cosine of "),
    ("tan", "tangent of "),
    ("log", "log of "),
    ("ln", "the natural log of "),
];

/// The signs of an expression read aloud, in the order they are replaced.
const SPOKEN_SIGNS: [(&str, &str); 13] = [
    (" × ", " times "),
    (" ÷ ", " divided by "),
    (" − ", " minus "),
    ("−", "minus "),
    (" + ", " plus "),
    ("^", " to the power of "),
    ("%", " percent"),
    ("²", " squared"),
    ("³", " cubed"),
    ("°", " degrees"),
    ("π", "pi"),
    ("(", " "),
    (")", " "),
];

/// "15% × 2400" becomes "15 percent times 2400".
fn spoken(expression: &str) -> String {
    let mut spoken = expression.to_string();
    for (name, words) in SPOKEN_FUNCTIONS {
        spoken = spoken.replace(&format!("{name}("), &format!("{words}("));
    }
    for (sign, words) in SPOKEN_SIGNS {
        spoken = spoken.replace(sign, words);
    }
    spoken.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn warning(run: &Run, icon: &str, title: &str, detail: &str, speech: impl Into<String>) -> Outcome {
    Outcome {
        cards: vec![run.status("warning", icon, title, Some(detail))],
        speech: Some(speech.into()),
        ..Outcome::default()
    }
}

fn answered(card: Value, speech: String) -> Outcome {
    Outcome {
        cards: vec![card],
        speech: Some(speech),
        ..Outcome::default()
    }
}

pub(super) fn calculate(slots: &Value, run: &Run) -> Outcome {
    let (value, expression) = match math::evaluate(slots["source"].as_str().unwrap_or_default()) {
        Read::SyntaxError { .. } => {
            let title = "I couldn't understand that calculation";
            return warning(
                run,
                "calculator",
                title,
                "Try something like \"calculate 15% of 2400\".",
                format!("{title}. Try something like calculate 15 percent of 2400."),
            );
        }
        Read::Failed {
            reason, expression, ..
        } => {
            let (title, speech) = match reason {
                Failure::DivisionByZero => ("I can't divide by zero", "I can't divide by zero."),
                Failure::Domain => (
                    "That doesn't have a real answer",
                    "That doesn't have a real answer.",
                ),
                Failure::Overflow => (
                    "That number is too large",
                    "That number is too large for me to work out.",
                ),
            };
            return warning(run, "calculator", title, &expression, speech);
        }
        Read::Value {
            value, expression, ..
        } => (value, expression),
    };
    let result = format_value(value, 6);
    let card = run.card(
        "calc",
        json!({
            "expression": expression,
            "resultText": result,
            "value": value,
            "copyText": result.replace(',', ""),
        }),
    );
    answered(card, format!("{} is {result}.", spoken(&expression)))
}

fn measure(category: Category) -> &'static str {
    match category {
        Category::Length => "length",
        Category::Weight => "weight",
        Category::Temperature => "temperature",
        Category::Data => "data size",
    }
}

pub(super) fn convert(slots: &Value, run: &Run) -> Outcome {
    let unit = |key: &str| slots[key].as_str().and_then(units::unit);
    let (Some(from), Some(to)) = (unit("from"), unit("to")) else {
        return run.crashed();
    };
    // JSON has no infinity: a number too large to hold comes as null.
    let value = slots["value"].as_f64().unwrap_or(f64::INFINITY);
    let converted = match units::convert(value, from, to) {
        Converted::Value(converted) => converted,
        Converted::Incompatible => {
            let title = format!("I can't convert {} to {}", from.plural, to.plural);
            let detail = format!(
                "{} measure {}, while {} measure {}.",
                from.plural,
                measure(from.category),
                to.plural,
                measure(to.category)
            );
            return warning(
                run,
                "convert",
                &title,
                &detail,
                format!("{title}. {detail}"),
            );
        }
        Converted::BelowAbsoluteZero => {
            return warning(
                run,
                "convert",
                "That's below absolute zero",
                "Nothing can be colder than 0 kelvin (−273.15°C).",
                "That's below absolute zero.",
            );
        }
    };
    let to_text = units::format_quantity(converted, to, 4, false);
    let card = run.card(
        "conversion",
        json!({
            "category": from.category,
            "fromText": units::format_quantity(value, from, 6, false),
            "toText": to_text,
            "copyText": to_text,
        }),
    );
    let speech = format!(
        "{} is {}.",
        units::format_quantity(value, from, 6, true),
        units::format_quantity(converted, to, 4, true)
    );
    answered(card, speech)
}
