//! The ported matchers against the TypeScript engine on the generated cases: a sentence that the app reads as a ported
//! command gives the same slots, and every other sentence gives nothing (never a different command).
//!
//! BK_ONLY="timer,alarm" checks only the sentences that either side reads as one of those commands.

use std::collections::HashSet;

use beekeeper_core::actions;
use beekeeper_core::commands::{self, Context, matchers};
use chrono::Utc;
use serde_json::{Value, json};

/// Numbers are equal by value (the app writes 1 where Rust may write 1.0).
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(a), Value::Number(b)) => a.as_f64() == b.as_f64(),
        (Value::Array(a), Value::Array(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(a, b)| same(a, b))
        }
        (Value::Object(a), Value::Object(b)) => {
            a.len() == b.len() && a.iter().all(|(k, v)| b.get(k).is_some_and(|w| same(v, w)))
        }
        _ => a == b,
    }
}

#[test]
fn requests_are_read_as_the_app_reads_them() {
    let file: Value =
        serde_json::from_str(include_str!("../generated/command-cases.json")).unwrap();
    let now = file["now"].as_i64().unwrap();
    let ported: HashSet<&str> = matchers().map(|(id, _)| id).collect();
    let only: Option<Vec<String>> = std::env::var("BK_ONLY")
        .ok()
        .map(|list| list.split(',').map(str::to_string).collect());
    let mut checked = 0;
    let mut wrong = Vec::new();
    for case in file["cases"].as_array().unwrap() {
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
            // [command, slots, whether read-only mode refuses it]
            let ours = commands::parse(text, &context).map_or(Value::Null, |intent| {
                let changes = actions::changes(intent.id, &intent.slots);
                json!([intent.id, intent.slots, changes])
            });
            let app_id = app.get(0).and_then(Value::as_str);
            if let Some(only) = &only {
                let named = |id: Option<&str>| id.is_some_and(|id| only.iter().any(|o| o == id));
                if !named(app_id) && !named(ours.get(0).and_then(Value::as_str)) {
                    continue;
                }
            }
            checked += 1;
            let expected = match app_id {
                Some(id) if ported.contains(id) => app.clone(),
                _ => Value::Null,
            };
            if !same(&ours, &expected) {
                wrong.push(format!(
                    "{text:?}{}: app {app} / rust {ours}",
                    if is_heard { " (heard)" } else { "" }
                ));
            }
        }
    }
    assert!(checked > 0);
    let shown = wrong
        .iter()
        .take(40)
        .cloned()
        .collect::<Vec<_>>()
        .join("\n");
    assert!(
        wrong.is_empty(),
        "{} of {checked} wrong:\n{shown}",
        wrong.len()
    );
}
