//! `commands/system-control/screenshot.ts`: a picture of the screen under the pointer, saved in Pictures/Beekeeper.

use serde_json::{Value, json};

use super::{Outcome, Run};

pub(super) fn screenshot(slots: &Value, run: &Run) -> Outcome {
    if slots["part"] == true {
        // A picture of the whole screen would keep what is beside the part that was asked for.
        let title = "I can only take the whole screen";
        let card = run.card(
            "status",
            json!({
                "tone": "neutral",
                "icon": "screenshot",
                "title": title,
                "actions": [{ "type": "command", "label": "Whole screen", "text": "take a screenshot" }],
            }),
        );
        return Outcome {
            cards: vec![card],
            speech: Some(format!("{title}.")),
            ..Outcome::default()
        };
    }
    if let Some(refused) = run.refused_now() {
        return refused;
    }
    // Covering sensitive programs is not ported yet, so no picture that would have to be covered is taken.
    if run.cover_captures {
        let title = "No screenshot was taken";
        let detail = "\"Black out sensitive programs\" is on in Settings > Guardian, and this version cannot cover them yet.";
        let card = run.status("warning", "screenshot", title, Some(detail));
        return Outcome {
            cards: vec![card],
            speech: Some(format!("{title}: I cannot cover sensitive programs yet.")),
            ..Outcome::default()
        };
    }
    let picture = match run.platform.capture_screen() {
        Ok(picture) => picture,
        Err(error) => return run.failure("take a screenshot", &error),
    };
    // Read-only mode may have been switched on, or the request stopped, while the screen was taken: nothing is written.
    if let Some(refused) = run.refused_now() {
        return refused;
    }
    let taken = run.context.zone.local(run.context.now);
    let stem = format!("Screenshot {}", taken.format("%Y-%m-%d %H-%M-%S"));
    let path = match run.platform.save_picture(&stem, &picture.png) {
        Ok(path) => path,
        Err(error) => return run.failure("take a screenshot", &error),
    };
    // Stopped while it was written: nothing of it is kept, and what cannot be taken away is said.
    if run.ticket.ended() {
        return match run.platform.remove_picture(&path) {
            Ok(()) => Outcome::default(),
            Err(_) => {
                // The bar drops the answer of a stopped request, so it is said outside it too.
                run.platform.notify("A screenshot was left behind", &path);
                Outcome {
                    cards: vec![run.status(
                        "warning",
                        "screenshot",
                        "A screenshot was left behind",
                        Some(&path),
                    )],
                    ..Outcome::default()
                }
            }
        };
    }
    run.platform.preview_picture(&picture, &path);
    let card = run.card(
        "screenshot",
        json!({
            "path": path,
            "width": picture.width,
            "height": picture.height,
            "copyText": path,
            "actions": [
                { "type": "path", "label": "Open", "path": path, "mode": "open" },
                { "type": "path", "label": "Show in folder", "path": path, "mode": "reveal" },
            ],
        }),
    );
    Outcome {
        cards: vec![card],
        speech: Some("Screenshot saved.".into()),
        ..Outcome::default()
    }
}
