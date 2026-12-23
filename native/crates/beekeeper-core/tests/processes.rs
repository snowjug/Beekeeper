//! Which programs a name means, against the TypeScript on the windows of a made-up PC.

use beekeeper_core::processes::{RunningProcess, match_processes};
use serde_json::{Value, json};

#[test]
fn names_mean_the_programs_that_the_app_takes_them_for() {
    let file: Value =
        serde_json::from_str(include_str!("../generated/process-cases.json")).unwrap();
    let windows: Vec<RunningProcess> = serde_json::from_value(file["windows"].clone()).unwrap();
    let mut wrong = Vec::new();
    for case in file["queries"].as_array().unwrap() {
        let query = case[0].as_str().unwrap();
        let found = match_processes(query, &windows, 4242);
        let pids: Vec<u32> = found.matches.iter().map(|m| m.pid).collect();
        let ours = json!([query, pids, found.protected]);
        if ours != *case {
            wrong.push(format!("{ours} / {case}"));
        }
    }
    assert!(
        wrong.is_empty(),
        "{} wrong:\n{}",
        wrong.len(),
        wrong.join("\n")
    );
}
