//! App names against the TypeScript on a made-up PC: keys, noise, ranking and what opening comes to.

use beekeeper_core::apps::{
    self, AppKind, Decision, InstalledApp, decide_launch, merge_apps, rank_apps,
};
use serde_json::{Value, json};

fn kind(text: &str) -> AppKind {
    serde_json::from_value(json!(text)).unwrap()
}

#[test]
fn names_find_apps_as_the_app_finds_them() {
    let file: Value = serde_json::from_str(include_str!("../generated/app-cases.json")).unwrap();
    let installed: Vec<InstalledApp> = file["apps"]
        .as_array()
        .unwrap()
        .iter()
        .map(|app| {
            let mut installed = InstalledApp::new(
                app[0].as_str().unwrap(),
                kind(app[1].as_str().unwrap()),
                app[2].as_str().unwrap(),
            );
            installed.twin = app[3] == true;
            installed
        })
        .collect();
    let mut wrong = Vec::new();
    for case in file["keys"].as_array().unwrap() {
        let name = case[0].as_str().unwrap();
        let ours = json!([
            name,
            apps::normalize_app_name(name),
            apps::is_noise_name(name)
        ]);
        if ours != *case {
            wrong.push(format!("{ours} / {case}"));
        }
    }
    for case in file["queries"].as_array().unwrap() {
        let query = case[0].as_str().unwrap();
        let matches = rank_apps(query, &installed, 5);
        let ranked: Vec<(&str, f64)> = matches
            .iter()
            .map(|m| (m.app.key.as_str(), m.score))
            .collect();
        let expected: Vec<(&str, f64)> = case[1]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| (m[0].as_str().unwrap(), m[1].as_f64().unwrap()))
            .collect();
        let same = ranked.len() == expected.len()
            && ranked
                .iter()
                .zip(&expected)
                .all(|(a, b)| a.0 == b.0 && (a.1 - b.1).abs() < 1e-9);
        let (decision, chosen) = match decide_launch(query, &matches) {
            Decision::Launch(m) => ("launch", json!(m.app.key)),
            Decision::Site(site) => ("site", json!(site.title)),
            Decision::Choose(choices) => (
                "choose",
                json!(
                    choices
                        .iter()
                        .map(|m| m.app.key.as_str())
                        .collect::<Vec<_>>()
                ),
            ),
            Decision::Nothing => ("none", Value::Null),
        };
        if !same || decision != case[2] || chosen != case[3] {
            wrong.push(format!(
                "{query:?}: rust {ranked:?} {decision} {chosen} / app {expected:?} {} {}",
                case[2], case[3]
            ));
        }
    }
    assert!(
        wrong.is_empty(),
        "{} wrong:\n{}",
        wrong.len(),
        wrong.join("\n")
    );
}

#[test]
fn merging_keeps_one_app_a_name_and_marks_a_twin() {
    let app = |name: &str, kind: AppKind, target: &str| InstalledApp::new(name, kind, target);
    let merged = merge_apps([
        app("Calculator", AppKind::Builtin, "calc.exe"),
        app("Chrome", AppKind::Shortcut, "a.lnk"),
        app("Chrome", AppKind::Shortcut, "b.lnk"),
        app("Calculator", AppKind::Packaged, "Calc!App"),
        app("***", AppKind::Shortcut, "c.lnk"),
    ]);
    let kept: Vec<(&str, &str, bool)> = merged
        .iter()
        .map(|a| (a.key.as_str(), a.target.as_str(), a.twin))
        .collect();
    assert_eq!(
        kept,
        [("calculator", "calc.exe", false), ("chrome", "a.lnk", true)]
    );
}
