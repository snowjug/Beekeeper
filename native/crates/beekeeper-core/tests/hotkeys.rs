//! The global shortcuts that the app registers and what each does.

use beekeeper_core::hotkeys::{SHORTCUTS, shortcut_of, takes_screenshot};
use beekeeper_core::settings;
use serde_json::json;

#[test]
fn the_capture_shortcut_is_registered_and_takes_a_screenshot_without_the_bar() {
    let settings = settings::defaults();
    let registered: Vec<String> = SHORTCUTS
        .iter()
        .filter_map(|name| shortcut_of(&settings, name))
        .map(|accelerator| accelerator.for_system())
        .collect();
    for wanted in ["Control+Shift+Space", "Alt+Shift+S"] {
        assert!(registered.iter().any(|a| a == wanted), "{wanted}");
    }
    let screenshot = |pressed: &str| takes_screenshot(&settings, |a| a == pressed);
    assert!(screenshot("Alt+Shift+S"));
    assert!(!screenshot("Control+Shift+Space"));

    // One accelerator for both: the assistant's is registered first and keeps it.
    let same = json!({ "hotkeys": { "assistant": "Alt+Shift+S", "capture": "Alt+Shift+S" } });
    assert!(!takes_screenshot(&same, |a| a == "Alt+Shift+S"));
}
