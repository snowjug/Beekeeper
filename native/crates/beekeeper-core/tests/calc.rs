//! Calculate and convert against the app (generated/calc-cases.json, written by gen/contract.ts): what each sentence is
//! read as, typed and heard, and the cards and words that it, or slots given as they are, come to.

use std::collections::HashSet;
use std::sync::Mutex;

use beekeeper_core::actions::{
    Battery, Platform, Run, Stops, SystemError, Volume, WeatherCache, answer,
};
use beekeeper_core::commands::{self, Context, Intent, matchers, normalize::normalize};
use chrono::Utc;
use serde_json::{Value, json};

/// Sums and conversions ask nothing of the computer.
struct NoPlatform;

impl Platform for NoPlatform {
    fn open_url(&self, _: &str) -> bool {
        unreachable!()
    }
    fn volume(&self) -> Result<Volume, SystemError> {
        unreachable!()
    }
    fn set_volume(&self, _: u8) -> Result<Volume, SystemError> {
        unreachable!()
    }
    fn adjust_volume(&self, _: i16) -> Result<Volume, SystemError> {
        unreachable!()
    }
    fn set_muted(&self, _: bool) -> Result<Volume, SystemError> {
        unreachable!()
    }
    fn brightness(&self) -> Result<Option<u8>, SystemError> {
        unreachable!()
    }
    fn set_brightness(&self, _: u8) -> Result<u8, SystemError> {
        unreachable!()
    }
    fn battery(&self) -> Result<Battery, SystemError> {
        unreachable!()
    }
    fn lock(&self) -> Result<(), SystemError> {
        unreachable!()
    }
}

/// Numbers are equal by value: the app writes 1 where Rust writes 1.0, and reading long ones back may round the last bit.
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(a), Value::Number(b)) => {
            let (a, b) = (a.as_f64().unwrap(), b.as_f64().unwrap());
            a == b || (a - b).abs() <= a.abs() * 1e-15
        }
        (Value::Array(a), Value::Array(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(a, b)| same(a, b))
        }
        (Value::Object(a), Value::Object(b)) => {
            a.len() == b.len() && a.iter().all(|(k, v)| b.get(k).is_some_and(|w| same(v, w)))
        }
        _ => a == b,
    }
}

/// The cards and speech of a command, as the app's `run` gives them.
fn answered(id: &'static str, slots: &Value, now: i64) -> (Value, Value) {
    let context = Context {
        now,
        zone: &Utc,
        heard: false,
        turns: &[],
    };
    let intent = Intent {
        id,
        score: 1.0,
        slots: slots.clone(),
        input: normalize(""),
    };
    let run = Run {
        context: &context,
        zone_name: "UTC",
        read_only: &|| true,
        local_only: false,
        cover_captures: false,
        platform: &NoPlatform,
        new_id: &|| "id".to_string(),
        general: &Value::Null,
        weather: &Mutex::new(WeatherCache::default()),
        timers: &Mutex::default(),
        notes: &Mutex::default(),
        confirms: &Mutex::default(),
        ticket: &Stops::default().request(),
        last_answer: None,
    };
    let outcome = answer("", Some(&intent), &run);
    (json!(outcome.cards), json!(outcome.speech))
}

fn cases() -> Value {
    serde_json::from_str(include_str!("../generated/calc-cases.json")).unwrap()
}

fn assert_none_wrong(wrong: &[String], checked: usize) {
    assert!(checked > 0);
    let shown = wrong
        .iter()
        .take(30)
        .cloned()
        .collect::<Vec<_>>()
        .join("\n");
    assert!(
        wrong.is_empty(),
        "{} of {checked} wrong:\n{shown}",
        wrong.len()
    );
}

#[test]
fn sentences_are_read_and_answered_as_the_app_does() {
    let file = cases();
    let now = file["now"].as_i64().unwrap();
    let ported: HashSet<&str> = matchers().map(|(id, _)| id).collect();
    let mut checked = 0;
    let mut wrong = Vec::new();
    for case in file["sentences"].as_array().unwrap() {
        let text = case[0].as_str().unwrap();
        let typed = &case[1];
        let heard = case.get(2).unwrap_or(typed);
        for (is_heard, app) in [(false, typed), (true, heard)] {
            let context = Context {
                now,
                zone: &Utc,
                heard: is_heard,
                turns: &[],
            };
            // [command, slots], and for calculate and convert their cards and speech.
            let ours = commands::parse(text, &context).map_or(Value::Null, |intent| {
                if ["calculate", "convert"].contains(&intent.id) {
                    let (cards, speech) = answered(intent.id, &intent.slots, now);
                    json!([intent.id, intent.slots, cards, speech])
                } else {
                    json!([intent.id, intent.slots])
                }
            });
            let expected = match app.get(0).and_then(Value::as_str) {
                Some(id) if ported.contains(id) => app.clone(),
                _ => Value::Null,
            };
            checked += 1;
            if !same(&ours, &expected) {
                wrong.push(format!(
                    "{text:?}{}: app {app} / rust {ours}",
                    if is_heard { " (heard)" } else { "" }
                ));
            }
        }
    }
    assert_none_wrong(&wrong, checked);
}

#[test]
fn slots_are_answered_as_the_app_answers_them() {
    let file = cases();
    let now = file["now"].as_i64().unwrap();
    let mut checked = 0;
    let mut wrong = Vec::new();
    for case in file["slots"].as_array().unwrap() {
        let id = if case[0] == "calculate" {
            "calculate"
        } else {
            "convert"
        };
        let mut slots = case[1].clone();
        if let Some(value) = slots["value"].as_str() {
            slots["value"] = json!(value.parse::<f64>().unwrap());
        }
        let (cards, speech) = answered(id, &slots, now);
        checked += 1;
        if !same(&cards, &case[2]) || !same(&speech, &case[3]) {
            wrong.push(format!(
                "{id} {}: app {} {} / rust {cards} {speech}",
                case[1], case[2], case[3]
            ));
        }
    }
    assert_none_wrong(&wrong, checked);
}
