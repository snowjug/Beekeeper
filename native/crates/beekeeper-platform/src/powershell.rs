//! The Electron app's PowerShell helpers (`resources/scripts`), embedded, and their one-line JSON replies
//! (`system/powershell.ts`).

use std::path::Path;

use beekeeper_core::actions::{ErrorKind, SystemError};
use serde_json::Value;

/// The helpers that the Rust app runs, written beside each other (each dot-sources `_common.ps1`).
pub const HELPERS: [(&str, &str); 9] = [
    (
        "_common.ps1",
        include_str!("../../../../resources/scripts/_common.ps1"),
    ),
    (
        "theme.ps1",
        include_str!("../../../../resources/scripts/theme.ps1"),
    ),
    (
        "_windows.ps1",
        include_str!("../../../../resources/scripts/_windows.ps1"),
    ),
    (
        "audio.ps1",
        include_str!("../../../../resources/scripts/audio.ps1"),
    ),
    (
        "brightness.ps1",
        include_str!("../../../../resources/scripts/brightness.ps1"),
    ),
    (
        "close-windows.ps1",
        include_str!("../../../../resources/scripts/close-windows.ps1"),
    ),
    (
        "media-session.ps1",
        include_str!("../../../../resources/scripts/media-session.ps1"),
    ),
    (
        "uwp-apps.ps1",
        include_str!("../../../../resources/scripts/uwp-apps.ps1"),
    ),
    (
        "windows.ps1",
        include_str!("../../../../resources/scripts/windows.ps1"),
    ),
];

/// Writes the helpers where they are run from, where they differ from these.
pub fn write_helpers(dir: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    for (name, text) in HELPERS {
        let path = dir.join(name);
        if std::fs::read_to_string(&path).ok().as_deref() != Some(text) {
            std::fs::write(path, text)?;
        }
    }
    Ok(())
}

/// The `data` of the helper's reply, or the failure that it reported.
pub fn reply(helper: &str, stdout: &str) -> Result<Value, SystemError> {
    let unexpected = || {
        SystemError::new(
            ErrorKind::Failed,
            format!("The \"{helper}\" helper returned an unexpected reply."),
        )
    };
    let line = stdout
        .trim_start_matches('\u{feff}')
        .lines()
        .map(str::trim)
        .rfind(|line| line.starts_with('{'))
        .ok_or_else(unexpected)?;
    let mut reply: Value = serde_json::from_str(line).map_err(|_| unexpected())?;
    match reply["ok"].as_bool() {
        Some(true) => Ok(reply["data"].take()),
        Some(false) => {
            let kind = match reply["code"].as_str() {
                Some("unsupported") => ErrorKind::Unsupported,
                Some("not-found") => ErrorKind::NotFound,
                Some("timeout") => ErrorKind::Timeout,
                Some("invalid-argument") => ErrorKind::InvalidArgument,
                _ => ErrorKind::Failed,
            };
            let message = reply["message"]
                .as_str()
                .filter(|message| !message.is_empty())
                .map_or_else(
                    || format!("The \"{helper}\" helper failed."),
                    str::to_string,
                );
            Err(SystemError::new(kind, message))
        }
        None => Err(unexpected()),
    }
}
