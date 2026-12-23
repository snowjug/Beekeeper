//! Closing apps (`commands/apps-web/close-app.ts`): the windows of the program are asked to close, as their close
//! button asks; one that does not is ended only after a yes.

use serde_json::{Value, json};

use super::{Outcome, Pending, Run};
use crate::apps::display_name;
use crate::processes::{RunningProcess, match_processes};

pub(super) fn close_app(slots: &Value, run: &Run) -> Outcome {
    let query = slots["query"].as_str().unwrap_or_default();
    let name = display_name(query);
    let action = format!("close {name}");
    let windows = match run.platform.open_windows() {
        Ok(windows) => windows,
        Err(error) => return run.failure(&action, &error),
    };
    let found = match_processes(query, &windows, std::process::id());
    if found.matches.is_empty() {
        if found.protected.is_some() {
            let title = format!("{name} is part of the system");
            return Outcome {
                cards: vec![run.status("warning", "app", &title, Some("I won't close it."))],
                speech: Some(format!("{title}, so I won't close it.")),
                ..Outcome::default()
            };
        }
        let title = format!("{name} isn't running");
        let card = run.status("neutral", "app", &title, Some("It has no open window."));
        return Outcome {
            cards: vec![card],
            speech: Some(format!("{title}.")),
            ..Outcome::default()
        };
    }
    // Listing the windows takes a while.
    if let Some(refused) = run.refused_now() {
        return refused;
    }
    let remaining = match run.platform.close_windows(&found.matches) {
        Ok(remaining) => remaining,
        Err(error) => return run.failure(&action, &error),
    };
    let still: Vec<RunningProcess> = found
        .matches
        .into_iter()
        .filter(|program| remaining.contains(&program.pid))
        .collect();
    if still.is_empty() {
        let title = format!("Closed {name}");
        return run.reply(
            run.status("success", "app", &title, None),
            format!("{title}."),
            1500,
        );
    }
    let confirm_id = (run.new_id)();
    let card = run.card(
        "confirm",
        json!({
            "confirmId": confirm_id,
            "action": "force-close",
            "title": format!("{name} didn't close"),
            "detail": "It may be asking you to save your work. Force closing loses it.",
            "confirmLabel": "Force close",
            "danger": true,
        }),
    );
    super::lock(run.confirms).ask(
        confirm_id,
        run.context.now,
        Pending::ForceClose {
            name: name.clone(),
            targets: still,
        },
    );
    Outcome {
        cards: vec![card],
        speech: Some(format!("{name} didn't close. Force close it?")),
        pin: true,
        ..Outcome::default()
    }
}
