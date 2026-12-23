use std::path::{Path, PathBuf};
use std::time::Duration;

use beekeeper_core::actions::{Battery, ErrorKind, SystemError, Volume};
use beekeeper_core::apps::{AppKind, InstalledApp, merge_apps};

use crate::process::{run, start};
use crate::{SystemPlatform, apps, parse, step, unsupported};

const TIMEOUT: Duration = Duration::from_secs(10);

pub(crate) fn open_url(url: &str) -> bool {
    start("/usr/bin/open", &[url])
}

/// The application bundles of the Mac and of the user, and the Finder.
pub(crate) fn installed_apps(_: &Path) -> (Vec<InstalledApp>, bool) {
    let mut folders = vec![
        PathBuf::from("/Applications"),
        PathBuf::from("/System/Applications"),
    ];
    if let Some(home) = std::env::var_os("HOME") {
        folders.push(PathBuf::from(home).join("Applications"));
    }
    let finder = InstalledApp::new(
        "Finder",
        AppKind::Shortcut,
        "/System/Library/CoreServices/Finder.app",
    );
    let found = std::iter::once(finder).chain(apps::bundles(&folders));
    (merge_apps(found), true)
}

pub(crate) fn launch(app: &InstalledApp) -> Result<(), SystemError> {
    if start("/usr/bin/open", &[&app.target]) {
        Ok(())
    } else {
        Err(SystemError::new(
            ErrorKind::Failed,
            format!("macOS could not open {}.", app.name),
        ))
    }
}

fn script(lines: &str) -> Result<String, SystemError> {
    let ran = run("/usr/bin/osascript", &["-e", lines], TIMEOUT)?;
    if ran.success {
        Ok(ran.stdout)
    } else {
        Err(SystemError::new(
            ErrorKind::Failed,
            "The sound settings could not be changed.",
        ))
    }
}

pub(crate) fn volume(_: &SystemPlatform) -> Result<Volume, SystemError> {
    let out = script(
        "set s to get volume settings\nreturn (output volume of s as string) & \" \" & (output muted of s as string)",
    )?;
    parse::osascript_volume(&out)
        .ok_or_else(|| unsupported("This audio output has no volume of its own."))
}

pub(crate) fn set_volume(platform: &SystemPlatform, percent: u8) -> Result<Volume, SystemError> {
    let unmute = if percent > 0 {
        " without output muted"
    } else {
        ""
    };
    script(&format!("set volume output volume {percent}{unmute}"))?;
    volume(platform)
}

pub(crate) fn adjust_volume(platform: &SystemPlatform, delta: i16) -> Result<Volume, SystemError> {
    let (percent, unmute) = step(volume(platform)?, delta);
    let unmute = if unmute { " without output muted" } else { "" };
    script(&format!("set volume output volume {percent}{unmute}"))?;
    volume(platform)
}

pub(crate) fn set_muted(platform: &SystemPlatform, muted: bool) -> Result<Volume, SystemError> {
    let with = if muted { "with" } else { "without" };
    script(&format!("set volume {with} output muted"))?;
    volume(platform)
}

/// macOS has no tool of its own for the brightness of its screens.
pub(crate) fn brightness(_: &SystemPlatform) -> Result<Option<u8>, SystemError> {
    Ok(None)
}

pub(crate) fn set_brightness(_: &SystemPlatform, _: u8) -> Result<u8, SystemError> {
    Err(unsupported(
        "This display does not support brightness control.",
    ))
}

pub(crate) fn battery(_: &SystemPlatform) -> Result<Battery, SystemError> {
    let ran = run("/usr/bin/pmset", &["-g", "batt"], TIMEOUT)?;
    Ok(parse::pmset(&ran.stdout))
}

/// Sleeping the display locks the Mac when it asks for a password at once, which is its setting by default.
pub(crate) fn lock() -> Result<(), SystemError> {
    let ran = run("/usr/bin/pmset", &["displaysleepnow"], TIMEOUT)?;
    if ran.success {
        Ok(())
    } else {
        Err(unsupported("The screen could not be locked."))
    }
}
