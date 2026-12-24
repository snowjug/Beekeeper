use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use beekeeper_core::actions::{
    Battery, ErrorKind, MediaAction, MediaOutcome, Picture, PowerAction, SettingsPage, SystemError,
    Volume,
};
use beekeeper_core::apps::{AppKind, InstalledApp};
use beekeeper_core::processes::RunningProcess;
use beekeeper_core::scroll::service::ScrollSystem;
use core_graphics::display::{CGDisplay, CGRect};
use core_graphics::event::CGEvent;
use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};

use crate::process::{run, start};
use crate::typing::TypingSystem;
use crate::{Front, SystemPlatform, apps, parse, screen, step, unsupported};

const TIMEOUT: Duration = Duration::from_secs(10);

pub(crate) fn open_url(url: &str) -> bool {
    start("/usr/bin/open", &[url])
}

pub(crate) fn open_file(path: &Path) -> bool {
    path.to_str()
        .is_some_and(|path| start("/usr/bin/open", &[path]))
}

pub(crate) fn reveal(path: &Path) -> bool {
    path.to_str()
        .is_some_and(|path| start("/usr/bin/open", &["-R", path]))
}

pub(crate) fn scroll_system() -> Result<Box<dyn ScrollSystem>, SystemError> {
    Err(unsupported("Scroll capture isn't on macOS yet."))
}

pub(crate) fn typing_system() -> Option<Box<dyn TypingSystem>> {
    None
}

/// The screen under the pointer, by `screencapture` (which needs the Screen Recording permission).
pub(crate) fn capture() -> Result<Picture, SystemError> {
    let area = pointer_screen().ok_or_else(screen::not_captured)?;
    let file = std::env::temp_dir().join(format!("beekeeper-screen-{}.png", std::process::id()));
    let region = format!(
        "-R{},{},{},{}",
        area.origin.x, area.origin.y, area.size.width, area.size.height
    );
    let target = file.to_str().ok_or_else(screen::not_captured)?;
    let taken = run(
        "/usr/sbin/screencapture",
        &["-x", "-t", "png", &region, target],
        TIMEOUT,
    );
    let png = std::fs::read(&file);
    let _ = std::fs::remove_file(&file);
    if !taken?.success {
        return Err(screen::not_captured());
    }
    let png = png.map_err(|_| screen::not_captured())?;
    let (width, height) = screen::png_size(&png).ok_or_else(screen::not_captured)?;
    Ok(Picture {
        png,
        width,
        height,
        shows: None,
        asked: 0,
    })
}

/// Where the screen under the pointer is, in the global points that `screencapture -R` takes.
fn pointer_screen() -> Option<CGRect> {
    let source = CGEventSource::new(CGEventSourceStateID::CombinedSessionState).ok()?;
    let at = CGEvent::new(source).ok()?.location();
    let holds = |area: &CGRect| {
        (area.origin.x..area.origin.x + area.size.width).contains(&at.x)
            && (area.origin.y..area.origin.y + area.size.height).contains(&at.y)
    };
    let under = CGDisplay::active_displays()
        .ok()?
        .into_iter()
        .map(|display| CGDisplay::new(display).bounds())
        .find(holds);
    Some(under.unwrap_or_else(|| CGDisplay::main().bounds()))
}

/// The application bundles of the Mac and of the user, and the Finder.
pub(crate) fn installed_apps(
    _: &Path,
) -> (Vec<InstalledApp>, Result<Vec<InstalledApp>, SystemError>) {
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
    (found.collect(), Ok(Vec::new()))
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

pub(crate) fn set_dark_mode(_: &SystemPlatform, dark: Option<bool>) -> Result<bool, SystemError> {
    let to = match dark {
        Some(true) => "true",
        Some(false) => "false",
        None => "not dark mode",
    };
    let now = about_programs(&format!(
        "tell application \"System Events\" to tell appearance preferences\n\
         set dark mode to {to}\n\
         return dark mode\n\
         end tell"
    ))?;
    Ok(now.trim() == "true")
}

/// The programs with a window or in the Dock, the Finder too, which `processes::is_protected` keeps from being closed.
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
            (!name.is_empty()).then(|| RunningProcess {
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

/// macOS has no one session of what plays: the players that take commands are asked, when they run, and the one that
/// plays is commanded.
pub(crate) fn control_media(
    _: &SystemPlatform,
    action: MediaAction,
) -> Result<MediaOutcome, SystemError> {
    let tell = |player: &str, command: &str| {
        let script = format!("tell application \"{player}\" to {command}");
        run("/usr/bin/osascript", &["-e", &script], TIMEOUT)
    };
    let mut players = Vec::new();
    for player in ["Spotify", "Music"] {
        if run("/usr/bin/pgrep", &["-x", player], TIMEOUT)?.success {
            players.push((player, tell(player, "player state as string")?.stdout));
        }
    }
    let Some(player) = parse::playing_player(&players) else {
        return Ok(MediaOutcome::Nothing);
    };
    let command = match (action, player) {
        (MediaAction::Play, _) => "play",
        (MediaAction::Pause, _) | (MediaAction::Stop, "Spotify") => "pause",
        (MediaAction::Stop, _) => "stop",
        (MediaAction::Next, _) => "next track",
        (MediaAction::Previous, _) => "previous track",
    };
    Ok(if tell(player, command)?.success {
        MediaOutcome::Done
    } else {
        MediaOutcome::Refused
    })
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

pub(crate) fn empty_bin() -> Result<(), SystemError> {
    tell(
        "Finder",
        "empty the trash",
        "The Trash could not be emptied.",
    )
}

pub(crate) fn power(action: PowerAction) -> Result<(), SystemError> {
    let verb = match action {
        PowerAction::Shutdown => "shut down",
        PowerAction::Restart => "restart",
        PowerAction::Sleep => "sleep",
    };
    tell("System Events", verb, "macOS refused.")
}

fn tell(app: &str, what: &str, refused: &str) -> Result<(), SystemError> {
    let script = format!("tell application \"{app}\" to {what}");
    if run("/usr/bin/osascript", &["-e", &script], TIMEOUT)?.success {
        Ok(())
    } else {
        Err(unsupported(refused))
    }
}

pub(crate) fn open_settings_page(page: SettingsPage) -> Result<(), SystemError> {
    let pane = match page {
        SettingsPage::Wifi => "com.apple.wifi-settings-extension",
        SettingsPage::Bluetooth => "com.apple.BluetoothSettings",
        SettingsPage::Display => "com.apple.Displays-Settings.extension",
        SettingsPage::Sound => "com.apple.Sound-Settings.extension",
    };
    let address = format!("x-apple.systempreferences:{pane}");
    launch(&InstalledApp::new("Settings", AppKind::Builtin, &address))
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
