//! Volume, brightness, lock and stop (`commands/system-control`, `commands/assistant/stop.ts`), shutting down, the
//! Recycle Bin and the settings pages.

use serde_json::{Value, json};

use super::{ErrorKind, Outcome, Pending, PowerAction, Run, SettingsPage, Volume};

fn number(slots: &Value, name: &str) -> i16 {
    slots[name]
        .as_f64()
        .unwrap_or(0.0)
        .round()
        .clamp(-100.0, 100.0) as i16
}

/// The change that a "step" asks for.
fn delta(slots: &Value) -> i16 {
    let amount = number(slots, "amount");
    if slots["direction"] == "down" {
        -amount
    } else {
        amount
    }
}

fn percent(slots: &Value) -> u8 {
    number(slots, "percent").clamp(0, 100) as u8
}

pub(super) fn volume(slots: &Value, run: &Run) -> Outcome {
    let action = slots["action"].as_str().unwrap_or("get");
    if action != "get"
        && let Some(refused) = run.refused_now()
    {
        return refused;
    }
    let result = match action {
        "step" => run.platform.adjust_volume(delta(slots)),
        "set" => run.platform.set_volume(percent(slots)),
        "mute" => run.platform.set_muted(true),
        "unmute" => run.platform.set_muted(false),
        _ => run.platform.volume(),
    };
    let Volume {
        percent: level,
        muted,
    } = match result {
        Ok(state) => state,
        Err(error) => {
            let what = if action == "get" { "read" } else { "change" };
            return run.failure(&format!("{what} the volume"), &error);
        }
    };
    let title = if muted {
        "Muted".to_string()
    } else {
        format!("Volume {level}%")
    };
    let detail = if muted {
        Some(format!("The volume is at {level}%"))
    } else {
        (action == "unmute").then(|| "Sound is back on".to_string())
    };
    let speech = match (muted, action) {
        (true, _) => "Muted.".to_string(),
        (false, "unmute") => format!("Unmuted. Volume {level} percent."),
        _ => format!("Volume {level} percent."),
    };
    let card = run.card(
        "status",
        json!({
            "tone": if action == "get" { "neutral" } else { "success" },
            "icon": if muted || level == 0 { "mute" } else { "volume" },
            "title": title,
            "detail": detail,
        }),
    );
    Outcome {
        cards: vec![card],
        speech: Some(speech),
        auto_close_ms: Some(2500),
        ..Outcome::default()
    }
}

fn no_brightness(run: &Run) -> Outcome {
    Outcome {
        cards: vec![run.status(
            "warning",
            "brightness",
            "Brightness can't be changed here",
            Some("Use your monitor's buttons."),
        )],
        speech: Some("This display doesn't support brightness control.".into()),
        ..Outcome::default()
    }
}

pub(super) fn brightness(slots: &Value, run: &Run) -> Outcome {
    let action = slots["action"].as_str().unwrap_or("get");
    if action != "get"
        && let Some(refused) = run.refused_now()
    {
        return refused;
    }
    let result = match action {
        "get" => run.platform.brightness(),
        "set" => run.platform.set_brightness(percent(slots)).map(Some),
        _ => match run.platform.brightness() {
            Ok(Some(current)) => {
                // Reading it takes a while.
                if let Some(refused) = run.refused_now() {
                    return refused;
                }
                let level = (i16::from(current) + delta(slots)).clamp(0, 100) as u8;
                run.platform.set_brightness(level).map(Some)
            }
            read => read,
        },
    };
    let level = match result {
        Ok(Some(level)) => level,
        Ok(None) => return no_brightness(run),
        Err(error) if error.kind == ErrorKind::Unsupported => return no_brightness(run),
        Err(error) => {
            let what = if action == "get" { "read" } else { "change" };
            return run.failure(&format!("{what} the brightness"), &error);
        }
    };
    let card = run.status(
        if action == "get" {
            "neutral"
        } else {
            "success"
        },
        "brightness",
        &format!("Brightness {level}%"),
        None,
    );
    Outcome {
        cards: vec![card],
        speech: Some(format!("Brightness {level} percent.")),
        auto_close_ms: Some(2500),
        ..Outcome::default()
    }
}

pub(super) fn recycle_bin(run: &Run) -> Outcome {
    run.ask_first(
        Pending::EmptyBin,
        "empty-recycle-bin",
        "Empty the Recycle Bin?",
        Some("Everything in it is deleted for good."),
        "Empty Recycle Bin",
        "Empty the Recycle Bin for good?".to_string(),
    )
}

/// Asked first; after the yes there are seconds left to cancel.
pub(super) fn power(slots: &Value, run: &Run) -> Outcome {
    let action = match slots["action"].as_str() {
        Some("shutdown") => PowerAction::Shutdown,
        Some("restart") => PowerAction::Restart,
        _ => PowerAction::Sleep,
    };
    let words = action.words();
    run.ask_first(
        Pending::Power(action),
        words.action,
        words.question,
        Some(&words.detail()),
        words.label,
        words.speech.to_string(),
    )
}

pub(super) fn settings_page(slots: &Value, run: &Run) -> Outcome {
    if let Some(refused) = run.refused_now() {
        return refused;
    }
    let (page, label, icon) = match slots["page"].as_str() {
        Some("wifi") => (SettingsPage::Wifi, "Wi-Fi", "wifi"),
        Some("bluetooth") => (SettingsPage::Bluetooth, "Bluetooth", "bluetooth"),
        Some("display") => (SettingsPage::Display, "Display", "display"),
        _ => (SettingsPage::Sound, "Sound", "sound"),
    };
    if let Err(error) = run.platform.open_settings_page(page) {
        return run.failure(&format!("open the {label} settings"), &error);
    }
    let title = format!("Opening {label} settings");
    let card = run.status("success", icon, &title, None);
    run.reply(card, format!("{title}."), 1500)
}

pub(super) fn dictate(run: &Run) -> Outcome {
    if let Some(refused) = run.refused_now() {
        return refused;
    }
    if !run.platform.start_dictation() {
        return Outcome {
            cards: vec![run.status("neutral", "info", "Not in this version yet", None)],
            ..Outcome::default()
        };
    }
    Outcome {
        cards: vec![run.status(
            "neutral",
            "mic",
            "Dictation",
            Some("Speak; press Esc to stop."),
        )],
        close_now: true,
        ..Outcome::default()
    }
}

pub(super) fn dark_mode(slots: &Value, run: &Run) -> Outcome {
    if let Some(refused) = run.refused_now() {
        return refused;
    }
    let wanted = match slots["mode"].as_str() {
        Some("dark") => Some(true),
        Some("light") => Some(false),
        _ => None,
    };
    let dark = match run.platform.set_dark_mode(wanted) {
        Ok(dark) => dark,
        Err(error) => return run.failure("change the theme", &error),
    };
    let name = if dark { "Dark" } else { "Light" };
    Outcome {
        cards: vec![run.status("success", "moon", &format!("{name} mode on"), None)],
        speech: Some(format!("{name} mode on.")),
        auto_close_ms: Some(1800),
        ..Outcome::default()
    }
}

pub(super) fn lock(run: &Run) -> Outcome {
    if let Some(refused) = run.refused_now() {
        return refused;
    }
    if let Err(error) = run.platform.lock() {
        return run.failure("lock your PC", &error);
    }
    Outcome {
        cards: vec![run.status("success", "lock", "Locking your PC", None)],
        speech: Some("Locking your PC.".into()),
        auto_close_ms: Some(1000),
        ..Outcome::default()
    }
}

/// The bar closes, and with it what it says and hears.
pub(super) fn stop() -> Outcome {
    Outcome {
        close_now: true,
        ..Outcome::default()
    }
}
