use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use beekeeper_core::actions::{Battery, ErrorKind, MediaAction, MediaOutcome, SystemError, Volume};
use beekeeper_core::apps::{AppKind, InstalledApp, merge_apps};
use beekeeper_core::processes::RunningProcess;

use crate::process::{run, start};
use crate::{Front, SystemPlatform, apps, parse, step, unsupported};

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

/// Runs AppleScript about the open programs; macOS may ask once for the permission to.
fn about_programs(lines: &str) -> Result<String, SystemError> {
    let ran = run("/usr/bin/osascript", &["-e", lines], TIMEOUT)?;
    if ran.success {
        Ok(ran.stdout)
    } else {
        Err(SystemError::new(
            ErrorKind::Failed,
            "macOS did not allow it (System Settings > Privacy & Security > Automation).",
        ))
    }
}

/// The programs with a window or in the Dock. The Finder is never closed.
pub(crate) fn open_windows(_: &SystemPlatform) -> Result<Vec<RunningProcess>, SystemError> {
    let out = about_programs(
        "tell application \"System Events\"\n\
         set found to \"\"\n\
         repeat with p in (every process whose background only is false)\n\
         set found to found & (unix id of p) & tab & (name of p) & linefeed\n\
         end repeat\n\
         return found\n\
         end tell",
    )?;
    Ok(out
        .lines()
        .filter_map(|line| {
            let (pid, name) = line.split_once('\t')?;
            let pid = pid.trim().parse().ok()?;
            let name = name.trim().to_string();
            (name != "Finder" && !name.is_empty()).then(|| RunningProcess {
                pid,
                title: name.clone(),
                name,
            })
        })
        .collect())
}

/// Asks each program to quit, as its menu does (it may ask to save first), and waits a moment. By bundle id: a
/// program's name is not always the app's ("Code" is Visual Studio Code), and an unknown name opens a chooser.
pub(crate) fn close_windows(
    platform: &SystemPlatform,
    programs: &[RunningProcess],
) -> Result<Vec<u32>, SystemError> {
    for program in programs {
        about_programs(&format!(
            "tell application \"System Events\" to set found to bundle identifier of (first process whose unix id \
             is {})\n\
             ignoring application responses\ntell application id found to quit\nend ignoring",
            program.pid
        ))?;
    }
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        std::thread::sleep(Duration::from_millis(300));
        let open = open_windows(platform)?;
        let left: Vec<u32> = programs
            .iter()
            .map(|program| program.pid)
            .filter(|pid| open.iter().any(|window| window.pid == *pid))
            .collect();
        if left.is_empty() || Instant::now() >= deadline {
            return Ok(left);
        }
    }
}

pub(crate) fn end_process(program: &RunningProcess) -> Result<(), SystemError> {
    let still = about_programs(&format!(
        "tell application \"System Events\"\n\
         set found to \"\"\n\
         repeat with p in (every process whose unix id is {})\n\
         set found to name of p\n\
         end repeat\n\
         return found\n\
         end tell",
        program.pid
    ))?;
    // Gone, or the pid is another program's now.
    if still.trim() != program.name {
        return Ok(());
    }
    let killed = run("/bin/kill", &["-KILL", &program.pid.to_string()], TIMEOUT)?;
    if killed.success {
        Ok(())
    } else {
        Err(SystemError::new(
            ErrorKind::Failed,
            format!("{} could not be ended.", program.name),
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

/// macOS has no one session of what plays: the players that take commands are asked, when they run.
pub(crate) fn control_media(
    _: &SystemPlatform,
    action: MediaAction,
) -> Result<MediaOutcome, SystemError> {
    for player in ["Spotify", "Music"] {
        if !run("/usr/bin/pgrep", &["-x", player], TIMEOUT)?.success {
            continue;
        }
        let command = match (action, player) {
            (MediaAction::Play, _) => "play",
            (MediaAction::Pause, _) | (MediaAction::Stop, "Spotify") => "pause",
            (MediaAction::Stop, _) => "stop",
            (MediaAction::Next, _) => "next track",
            (MediaAction::Previous, _) => "previous track",
        };
        let script = format!("tell application \"{player}\" to {command}");
        let ran = run("/usr/bin/osascript", &["-e", &script], TIMEOUT)?;
        return Ok(if ran.success {
            MediaOutcome::Done
        } else {
            MediaOutcome::Refused
        });
    }
    Ok(MediaOutcome::Nothing)
}

/// Closing "this window" isn't on macOS yet: asking for it at each opening of the bar would make it late.
pub(crate) fn front_window() -> Option<Front> {
    None
}

pub(crate) fn close_front(_: &Front) -> Result<(), SystemError> {
    Err(unsupported("Closing this window isn't here on macOS yet."))
}

pub(crate) fn activate(_: &SystemPlatform, program: &RunningProcess) -> Result<(), SystemError> {
    about_programs(&format!(
        "tell application \"System Events\" to set frontmost of (first process whose unix id is {}) to true",
        program.pid
    ))
    .map(|_| ())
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
