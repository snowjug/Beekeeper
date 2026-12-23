//! The settings as the pages of the app read them. The defaults and what each window is given are generated from the
//! TypeScript (`gen/`); the user's file is laid over the defaults, a value of another kind than the default's being left out.

use std::sync::LazyLock;

use serde::Deserialize;
use serde_json::{Map, Value};

static DEFAULTS: LazyLock<Value> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../generated/settings-defaults.json"))
        .expect("generated/settings-defaults.json is written by gen/generate.mjs")
});

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Views {
    fields: std::collections::BTreeMap<String, std::collections::BTreeMap<String, Vec<String>>>,
    keys_saved: std::collections::BTreeMap<String, Vec<String>>,
}

static VIEWS: LazyLock<Views> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../generated/settings-views.json"))
        .expect("generated/settings-views.json is written by gen/generate.mjs")
});

pub fn defaults() -> Value {
    DEFAULTS.clone()
}

fn same_kind(a: &Value, b: &Value) -> bool {
    matches!(
        (a, b),
        (Value::Bool(_), Value::Bool(_))
            | (Value::Number(_), Value::Number(_))
            | (Value::String(_), Value::String(_))
            | (Value::Array(_), Value::Array(_))
            | (Value::Object(_), Value::Object(_))
    )
}

fn laid_over(default: &Value, user: &Value) -> Value {
    match (default, user) {
        // A map that is empty by default (names to values) is the user's as it is.
        (Value::Object(base), Value::Object(given)) if base.is_empty() => {
            Value::Object(given.clone())
        }
        (Value::Object(base), Value::Object(given)) => Value::Object(
            base.iter()
                .map(|(key, value)| {
                    let next = given
                        .get(key)
                        .map_or_else(|| value.clone(), |theirs| laid_over(value, theirs));
                    (key.clone(), next)
                })
                .collect(),
        ),
        (Value::Null, theirs) => theirs.clone(),
        (ours, theirs) if same_kind(ours, theirs) => theirs.clone(),
        (ours, _) => ours.clone(),
    }
}

/// The settings with what the user's file (if it could be read) says.
pub fn merged(user: Option<&Value>) -> Value {
    user.map_or_else(defaults, |file| laid_over(&DEFAULTS, file))
}

/// What the window of `role` is given: the settings window all of it, every other window the fields that its page reads.
pub fn view_for(role: &str, settings: &Value, key_saved: impl Fn(&str) -> bool) -> Value {
    if role == "settings" {
        return settings.clone();
    }
    let mut view = Map::new();
    if let Some(sections) = VIEWS.fields.get(role) {
        for (section, fields) in sections {
            let chosen: Map<String, Value> = fields
                .iter()
                .filter_map(|field| {
                    let value = settings.get(section)?.get(field)?;
                    Some((field.clone(), value.clone()))
                })
                .collect();
            view.insert(section.clone(), Value::Object(chosen));
        }
    }
    if let Some(keys) = VIEWS.keys_saved.get(role) {
        let saved = keys
            .iter()
            .map(|key| (key.clone(), Value::Bool(key_saved(key))))
            .collect();
        view.insert("keysSaved".into(), Value::Object(saved));
    }
    Value::Object(view)
}
