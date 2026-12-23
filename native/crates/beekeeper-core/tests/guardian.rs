//! The guardian's "never" rules, against the Electron app's (generated/guardian-cases.json).

use beekeeper_core::apps::programs_of;
use beekeeper_core::guardian::off_limits;
use beekeeper_core::text::as_matched;
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
struct Cases {
    matched: Vec<(String, String)>,
    programs: Vec<(String, Vec<String>)>,
    rules: Vec<Value>,
    windows: Vec<(String, String, bool, bool)>,
}

fn cases() -> Cases {
    serde_json::from_str(include_str!("../generated/guardian-cases.json")).expect("the cases")
}

#[test]
fn matches_titles_and_names_programs_as_the_electron_app_does() {
    for (text, matched) in cases().matched {
        assert_eq!(as_matched(&text).to_lowercase(), matched, "{text:?}");
    }
    for (name, programs) in cases().programs {
        let mut got = programs_of(&name);
        got.sort();
        assert_eq!(got, programs, "{name:?}");
    }
}

#[test]
fn keeps_off_the_windows_that_the_electron_app_keeps_off() {
    let cases = cases();
    let settings = json!({ "guardian": { "appRules": cases.rules } });
    for (app, title, cut, off) in cases.windows {
        assert_eq!(
            off_limits(&settings, &app, &title, cut),
            off,
            "{app} {title:?} {cut}"
        );
    }
}
