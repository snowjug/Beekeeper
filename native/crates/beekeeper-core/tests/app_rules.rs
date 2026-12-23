//! The bridge's rules, the settings and the shortcuts.

use beekeeper_core::hotkeys::Accelerator;
use beekeeper_core::{ipc, settings};
use serde_json::json;

#[test]
fn each_window_may_call_and_receive_only_its_own_channels() {
    assert!(ipc::can_invoke("assistant", "assistant:submit"));
    assert!(!ipc::can_invoke("settings", "assistant:submit"));
    assert!(!ipc::can_invoke("assistant", "ai:setKey"));
    assert!(!ipc::can_invoke("assistant", "made:up"));
    assert!(ipc::can_receive("assistant", "assistant:show"));
    assert!(!ipc::can_receive("settings", "assistant:show"));
    let events = ipc::events_of("assistant");
    assert!(
        events
            .iter()
            .any(|(channel, _)| *channel == "assistant:show")
    );
    assert!(
        events
            .iter()
            .all(|(channel, _)| ipc::can_receive("assistant", channel))
    );
}

#[test]
fn a_window_is_given_only_the_settings_that_its_page_reads() {
    let all = settings::merged(None);
    let view = settings::view_for("assistant", &all, |key| key == "speechKey");
    assert_eq!(view["voice"]["ttsEnabled"], all["voice"]["ttsEnabled"]);
    assert!(view["voice"].get("wakePhrase").is_none());
    assert!(view.get("general").is_none());
    assert_eq!(
        view["keysSaved"],
        json!({ "speechKey": true, "elevenLabsKey": false })
    );
    assert_eq!(settings::view_for("settings", &all, |_| false), all);
}

#[test]
fn the_users_file_is_laid_over_the_defaults_and_a_value_of_another_kind_is_left_out() {
    let user = json!({
        "voice": { "wakeWord": true, "ttsRate": "fast", "unknownThing": 1 },
        "hotkeys": { "assistant": "Ctrl+Alt+B" },
        "made-up": {},
    });
    let merged = settings::merged(Some(&user));
    let defaults = settings::defaults();
    assert_eq!(merged["voice"]["wakeWord"], json!(true));
    assert_eq!(merged["voice"]["ttsRate"], defaults["voice"]["ttsRate"]);
    assert!(merged["voice"].get("unknownThing").is_none());
    assert_eq!(merged["hotkeys"]["assistant"], json!("Ctrl+Alt+B"));
    assert_eq!(merged["hotkeys"]["circle"], defaults["hotkeys"]["circle"]);
    assert!(merged.get("made-up").is_none());
    assert_eq!(settings::merged(Some(&json!("broken"))), defaults);
}

#[test]
fn shortcuts_are_read_as_the_app_reads_them() {
    for (input, shown) in [
        ("ctrl+shift+space", Some("Ctrl+Shift+Space")),
        ("\u{feff}Ctrl+Space", Some("Ctrl+Space")),
        ("\u{85}Ctrl+Space", None),
        ("Shift+Ctrl+a", Some("Ctrl+Shift+A")),
        ("alt+shift+c", Some("Alt+Shift+C")),
        ("win+f5", Some("Win+F5")),
        ("cmd+;", Some("Win+;")),
        ("ctrl+f25", None),
        ("ctrl+f05", None),
        ("space", None),
        ("ctrl+shift", None),
        ("ctrl+a+b", None),
        ("ctrl++a", None),
        ("", None),
    ] {
        assert_eq!(
            Accelerator::parse(input).map(|a| a.shown()).as_deref(),
            shown,
            "{input:?}"
        );
    }
    assert!(Accelerator::parse("shift+a").unwrap().is_typing_combo());
    assert!(!Accelerator::parse("ctrl+a").unwrap().is_typing_combo());
    assert!(!Accelerator::parse("shift+space").unwrap().is_typing_combo());
}
