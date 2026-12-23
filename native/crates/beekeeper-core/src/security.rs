//! What the windows may do.

use crate::text::js_trim;

const MAX_URL: usize = 2048;

/// The app's `parseSafeExternalUrl`: an http(s) address with a host and no user or password, as the browser is given it.
pub fn safe_url(input: &str) -> Option<String> {
    let trimmed = js_trim(input);
    if trimmed.is_empty()
        || trimmed.encode_utf16().count() > MAX_URL
        || trimmed.chars().any(|c| c.is_ascii_control())
    {
        return None;
    }
    let url = url::Url::parse(trimmed).ok()?;
    let web = matches!(url.scheme(), "http" | "https");
    let host = url.host_str().is_some_and(|host| !host.is_empty());
    let plain = url.username().is_empty() && url.password().is_none_or(str::is_empty);
    (web && host && plain).then(|| url.into())
}

/// Whether a window may go to this address: only the app's own pages, which Tauri serves as tauri://localhost, and as
/// http://tauri.localhost on Windows. (Elsewhere tauri.localhost is just a name that another program can answer for.)
pub fn own_page(scheme: &str, host: Option<&str>, windows: bool) -> bool {
    match (scheme, host) {
        ("tauri", Some("localhost")) => !windows,
        ("http" | "https", Some("tauri.localhost")) => windows,
        _ => false,
    }
}
