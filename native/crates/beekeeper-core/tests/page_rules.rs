use beekeeper_core::failure::{failure_from_window, log_scope};
use beekeeper_core::security::own_page;

#[test]
fn a_pages_scope_is_written_only_when_listed() {
    assert_eq!(log_scope("settings:update"), "settings");
    assert_eq!(log_scope("unhandledrejection"), "unhandledrejection");
    assert_eq!(log_scope("not-a-real-secret4937"), "page");
    assert_eq!(log_scope("my password"), "page");
}

#[test]
fn a_line_of_listed_words_is_kept_without_its_places() {
    assert_eq!(
        failure_from_window("TypeError").as_deref(),
        Some("TypeError")
    );
    assert_eq!(
        failure_from_window(
            "MicError (kind denied) | at start (app.js:1:2) | at async run (b.js:3:4)"
        )
        .as_deref(),
        Some("MicError (kind denied)")
    );
    assert_eq!(
        failure_from_window("Error (ENOENT, status 404, reason offline)").as_deref(),
        Some("Error (ENOENT, status 404, reason offline)")
    );
}

#[test]
fn a_message_a_name_or_a_secret_shaped_word_is_not_a_line() {
    for text in [
        "Could not find Priya's file",
        "Pin4937Exception",
        "Error (1234567890)",
        "Error (kind pin4937)",
        "Error (status 999)",
        "Error (status 40)",
        "Error: the password is hunter2",
        "TypeError (ENOENT",
        "TypeError | token=abcdef",
        "TypeError | at a | at b | at c | at d",
        "TypeError (ENOENT, EPERM, EIO, EBUSY, EAGAIN)",
    ] {
        assert_eq!(failure_from_window(text), None, "{text:?}");
    }
}

#[test]
fn a_window_stays_on_the_apps_own_pages() {
    assert!(own_page("tauri", Some("localhost"), false));
    assert!(own_page("http", Some("tauri.localhost"), true));
    for (scheme, host, windows) in [
        ("https", Some("example.com"), true),
        ("https", Some("example.com"), false),
        ("http", Some("tauri.localhost"), false),
        ("http", Some("tauri.localhost.example.com"), true),
        ("tauri", Some("example.com"), false),
        ("file", None, false),
        ("data", None, true),
        ("about", None, true),
    ] {
        assert!(
            !own_page(scheme, host, windows),
            "{scheme} {host:?} {windows}"
        );
    }
}
