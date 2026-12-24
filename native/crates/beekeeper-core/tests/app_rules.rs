//! The bridge's rules, the settings and the shortcuts.

use std::path::PathBuf;

use beekeeper_core::hotkeys::Accelerator;
use beekeeper_core::{ipc, schema, settings};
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
    let all = settings::defaults();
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
fn a_change_from_a_page_is_taken_where_every_value_fits_its_field() {
    let current = settings::read_stored(Some(&json!({ "voice": { "ttsEnabled": false } })));
    let change = json!({ "voice": { "wakeWord": true, "nothing": 1 },
        "onboarding": { "completed": true } });
    let next = settings::patched(&current, &change).expect("a change");
    assert_eq!(next["voice"]["wakeWord"], true);
    assert_eq!(next["voice"]["ttsEnabled"], false);
    assert_eq!(next["voice"].get("nothing"), None);
    assert_eq!(next["onboarding"]["completed"], true);
    for change in [
        json!({ "voice": { "wakeWord": "yes" } }),
        json!({ "voice": { "ttsRate": 9 } }),
        json!({ "voice": null }),
        json!({ "hotkeys": { "assistant": "Alt+A" } }),
        json!({ "nothing": {} }),
        json!({ "ai": { "openAiEndpoint": "http://example.com" } }),
    ] {
        assert!(settings::patched(&current, &change).is_err(), "{change}");
    }
}

#[test]
fn a_microphone_chosen_in_the_electron_app_is_left_to_the_system() {
    let stored =
        json!({ "voice": { "micDeviceId": "an-id-of-the-electron-page", "language": "hi" } });
    let read = settings::for_native(settings::read_stored(Some(&stored)));
    // Neither the assistant's page nor what dictation sends to its pill names a device that these pages cannot open.
    let view = settings::view_for("assistant", &read, |_| false);
    assert_eq!(view["voice"]["micDeviceId"], "default");
    assert_eq!(read["voice"]["micDeviceId"], "default");
    assert_eq!(read["voice"]["language"], "hi");
}

#[test]
fn the_electron_apps_data_is_where_beekeeper_user_data_says() {
    let app_data = PathBuf::from("/home/u/.config");
    let at = |chosen: Option<&str>| {
        settings::electron_data(chosen.map(Into::into), Some(app_data.clone()))
    };
    assert_eq!(at(Some("/mnt/share/bee")), Some("/mnt/share/bee".into()));
    for unset in [None, Some("")] {
        assert_eq!(at(unset), Some(app_data.join("Beekeeper")), "{unset:?}");
    }
    assert_eq!(settings::electron_data(None, None), None);
}

#[test]
fn a_stored_file_is_read_as_the_app_reads_it() {
    let cases: Vec<serde_json::Value> =
        serde_json::from_str(include_str!("../generated/settings-cases.json")).unwrap();
    assert!(cases.len() > 20);
    for case in cases {
        let mut expected = settings::defaults();
        for (section, value) in case["read"].as_object().unwrap() {
            expected[section] = value.clone();
        }
        assert_eq!(
            settings::read_stored(Some(&case["stored"])),
            expected,
            "{}",
            case["stored"]
        );
    }
}

#[test]
fn every_pattern_of_the_settings_schema_is_read_by_the_engine() {
    fn walk(node: &serde_json::Value, seen: &mut usize) {
        if let Some(pattern) = schema::pattern(node) {
            assert!(pattern.is_ok(), "{node}");
            *seen += 1;
        }
        for child in node.as_object().into_iter().flat_map(|o| o.values()) {
            walk(child, seen);
        }
        for child in node.as_array().into_iter().flatten() {
            walk(child, seen);
        }
    }
    let mut seen = 0;
    let written = include_str!("../generated/settings-schema.json");
    walk(&serde_json::from_str(written).unwrap(), &mut seen);
    assert!(seen > 10);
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
