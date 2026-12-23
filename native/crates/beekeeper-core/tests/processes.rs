//! Which programs a name means, against the TypeScript on the windows of a made-up PC.

use beekeeper_core::commands::words::exactly;
use beekeeper_core::processes::{RunningProcess, match_processes};
use serde_json::{Value, json};

/// A folder of Linux is a window of its file manager, and closing that closes every folder window.
#[test]
fn a_folder_closes_no_file_manager() {
    let windows = [
        RunningProcess {
            pid: 30,
            name: "nautilus".to_string(),
            title: "Downloads".to_string(),
        },
        RunningProcess {
            pid: 30,
            name: "nautilus".to_string(),
            title: "Documents".to_string(),
        },
    ];
    let found = match_processes("downloads", &windows, 1);
    assert!(found.matches.is_empty());
    assert_eq!(found.protected.as_deref(), Some("nautilus"));
}

#[test]
fn the_finder_is_known_as_part_of_the_system() {
    // It is switched to like other system programs, and never closed.
    let windows = [RunningProcess {
        pid: 7,
        name: "Finder".to_string(),
        title: "Finder".to_string(),
    }];
    let found = match_processes("finder", &windows, 4242);
    assert!(found.matches.is_empty(), "{found:?}");
    assert_eq!(found.protected.as_deref(), Some("Finder"));
}

#[test]
fn what_is_said_aloud_closes_by_real_names_alone() {
    let window = |pid, name: &str, title: &str| RunningProcess {
        pid,
        name: name.to_string(),
        title: title.to_string(),
    };
    let windows = [
        window(10, "chrome", "Payroll"),
        window(21, "notepad++", "new 1 - Notepad++"),
        window(20, "notepad", "Untitled - Notepad"),
    ];
    let pids = |query: &str, heard: bool| {
        let found = exactly(heard, || match_processes(query, &windows, 4242));
        found.matches.iter().map(|m| m.pid).collect::<Vec<_>>()
    };
    // "crow" is no Chrome, and a page's title no browser, to close what was heard.
    assert_eq!(pids("crow", true), Vec::<u32>::new());
    assert_eq!(pids("payroll", true), Vec::<u32>::new());
    assert_eq!(pids("crow", false), [10]);
    assert_eq!(pids("notepad", false), [20]);
}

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
