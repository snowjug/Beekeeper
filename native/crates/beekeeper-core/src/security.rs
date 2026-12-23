//! What the windows may do.

/// Whether a window may go to this address: only the app's own pages, which Tauri serves as tauri://localhost, and as
/// http://tauri.localhost on Windows. (Elsewhere tauri.localhost is just a name that another program can answer for.)
pub fn own_page(scheme: &str, host: Option<&str>, windows: bool) -> bool {
    match (scheme, host) {
        ("tauri", Some("localhost")) => !windows,
        ("http" | "https", Some("tauri.localhost")) => windows,
        _ => false,
    }
}
