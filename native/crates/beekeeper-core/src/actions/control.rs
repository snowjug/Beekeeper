//! What plays (`commands/system-control/media.ts`) and the windows (`commands/tools/windowControl.ts`): "close this
//! window" is the window that was in front when the bar was opened; "switch to …" brings a program's window forward.

use serde_json::{Value, json};

use super::{MediaAction, MediaOutcome, Outcome, Run};
use crate::processes::{RunningProcess, match_processes};

pub(super) fn media(slots: &Value, run: &Run) -> Outcome {
    let (action, title) = match slots["action"].as_str() {
        Some("play") => (MediaAction::Play, "Playing"),
        Some("pause") => (MediaAction::Pause, "Paused"),
        Some("stop") => (MediaAction::Stop, "Stopped"),
        Some("next") => (MediaAction::Next, "Next"),
        Some("previous") => (MediaAction::Previous, "Previous"),
        _ => return run.crashed(),
    };
    if let Some(refused) = run.refused_now() {
        return refused;
    }
    // Nothing is said: it would talk over what plays.
    let (card, auto_close_ms) = match run.platform.control_media(action) {
        Err(error) => return run.failure("do that", &error),
        Ok(MediaOutcome::Done) => (run.status("success", "check", title, None), 1000),
        Ok(MediaOutcome::Nothing) => (
            run.status("neutral", "youtube", "Nothing is playing", None),
            2500,
        ),
        Ok(MediaOutcome::Refused) => (
            run.status("warning", "youtube", "The player did not take it", None),
            2500,
        ),
    };
    Outcome {
        cards: vec![card],
        auto_close_ms: Some(auto_close_ms),
        ..Outcome::default()
    }
}

/// Why nothing was done, in a few words.
fn refused(run: &Run, why: &str) -> Outcome {
    Outcome {
        cards: vec![run.status("warning", "app", why, None)],
        speech: Some(why.to_string()),
        ..Outcome::default()
    }
}

pub(super) fn window_control(slots: &Value, run: &Run) -> Outcome {
    if let Some(refused) = run.refused_now() {
        return refused;
    }
    if slots["action"] == "close" {
        return match run.platform.close_noted() {
            Ok(app) => {
                let title = format!("Closing {app}");
                let card = run.status("success", "app", &title, None);
                run.reply(card, title, 1500)
            }
            Err(error) => refused(run, &error.message),
        };
    }
    switch_to(slots["name"].as_str().unwrap_or_default(), run)
}

fn switch_to(name: &str, run: &Run) -> Outcome {
    let Ok(windows) = run.platform.open_windows() else {
        return refused(run, "I cannot see your windows.");
    };
    let Some(target) = target(name, &windows) else {
        let card = run.card(
            "status",
            json!({
                "tone": "neutral",
                "icon": "app",
                "title": format!("{name} is not open"),
                "actions": [{ "type": "command", "label": "Open", "text": format!("open {name}") }],
            }),
        );
        return Outcome {
            cards: vec![card],
            ..Outcome::default()
        };
    };
    // Listing the windows takes a while.
    if let Some(refused) = run.refused_now() {
        return refused;
    }
    if let Err(error) = run.platform.activate(&target) {
        return refused(run, &error.message);
    }
    // The user is going to that window: the bar goes away at once.
    Outcome {
        cards: vec![run.status("success", "app", &target.name, None)],
        close_now: true,
        ..Outcome::default()
    }
}

/// A window of the program that the name means; the system's own programs (the file manager) may be gone to too.
fn target(name: &str, windows: &[RunningProcess]) -> Option<RunningProcess> {
    let found = match_processes(name, windows, std::process::id());
    found.matches.into_iter().next().or_else(|| {
        let protected = found.protected?;
        windows
            .iter()
            .find(|window| window.name == protected && window.pid != std::process::id())
            .cloned()
    })
}
