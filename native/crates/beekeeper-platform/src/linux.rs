use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use beekeeper_core::actions::{
    Battery, ErrorKind, MediaAction, MediaOutcome, Picture, PowerAction, SettingsPage, SystemError,
    Volume,
};
use beekeeper_core::apps::InstalledApp;
use beekeeper_core::processes::RunningProcess;
use beekeeper_core::scroll::service::ScrollSystem;
use x11rb::connection::Connection;
use x11rb::protocol::randr::ConnectionExt as _;
use x11rb::protocol::xproto::{ConnectionExt as _, ImageFormat, ImageOrder};

use crate::process::{run, start};
use crate::typing::TypingSystem;
use crate::{
    Front, SystemPlatform, apps, parse, screen, step, unsupported, x11_scroll, x11_typing,
};

const TIMEOUT: Duration = Duration::from_secs(10);
const SINK: &str = "@DEFAULT_AUDIO_SINK@";

pub(crate) fn open_url(url: &str) -> bool {
    start("xdg-open", &[url])
}

pub(crate) fn open_file(path: &Path) -> bool {
    path.to_str().is_some_and(|path| start("xdg-open", &[path]))
}

/// Shows the folder of the file: there is no common way to mark the file in it.
pub(crate) fn reveal(path: &Path) -> bool {
    path.parent().is_some_and(open_file)
}

pub(crate) fn scroll_system() -> Result<Box<dyn ScrollSystem>, SystemError> {
    Ok(Box::new(x11_scroll::Desktop::new()?))
}

pub(crate) fn typing_system() -> Option<Box<dyn TypingSystem>> {
    x11_typing::X11Typing::new().map(|typing| Box::new(typing) as Box<dyn TypingSystem>)
}

/// The screen under the pointer, read from the X server.
pub(crate) fn capture() -> Result<Picture, SystemError> {
    // A Wayland session shows X programs an empty screen.
    if std::env::var_os("XDG_SESSION_TYPE").is_some_and(|kind| kind == "wayland") {
        return Err(unsupported("Screenshots need an X11 session for now."));
    }
    let (width, height, pixels) = x_pixels().ok_or_else(screen::not_captured)?;
    screen::from_bgrx(width, height, &pixels)
}

fn x_pixels() -> Option<(u32, u32, Vec<u8>)> {
    let (connection, number) = x11rb::connect(None).ok()?;
    let setup = connection.setup();
    let root = setup.roots.get(number)?;
    let pointer = connection.query_pointer(root.root).ok()?.reply().ok()?;
    let monitors = connection
        .randr_get_monitors(root.root, true)
        .ok()
        .and_then(|asked| asked.reply().ok())
        .map(|reply| reply.monitors)
        .unwrap_or_default();
    let (at_x, at_y) = (i32::from(pointer.root_x), i32::from(pointer.root_y));
    let under = monitors.iter().find(|monitor| {
        let (x, y) = (i32::from(monitor.x), i32::from(monitor.y));
        (x..x + i32::from(monitor.width)).contains(&at_x)
            && (y..y + i32::from(monitor.height)).contains(&at_y)
    });
    let (x, y, width, height) = under
        .or_else(|| monitors.iter().find(|monitor| monitor.primary))
        .map_or(
            (0, 0, root.width_in_pixels, root.height_in_pixels),
            |monitor| (monitor.x, monitor.y, monitor.width, monitor.height),
        );
    let image = connection
        .get_image(ImageFormat::Z_PIXMAP, root.root, x, y, width, height, !0)
        .ok()?
        .reply()
        .ok()?;
    // Four bytes a pixel, blue first, as a 24-bit screen of a little-endian server gives.
    let format = setup
        .pixmap_formats
        .iter()
        .find(|format| format.depth == image.depth)?;
    (format.bits_per_pixel == 32 && setup.image_byte_order == ImageOrder::LSB_FIRST)
        .then(|| (u32::from(width), u32::from(height), image.data))
}

/// The desktop entries of the user, then of the system (with Flatpak's and Snap's).
pub(crate) fn installed_apps(
    _: &Path,
) -> (Vec<InstalledApp>, Result<Vec<InstalledApp>, SystemError>) {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let user = std::env::var_os("XDG_DATA_HOME")
        .filter(|folder| !folder.is_empty())
        .map(PathBuf::from)
        .or_else(|| home.map(|home| home.join(".local/share")));
    let system = std::env::var("XDG_DATA_DIRS")
        .ok()
        .filter(|folders| !folders.is_empty())
        .unwrap_or_else(|| "/usr/local/share:/usr/share".into());
    let folders: Vec<PathBuf> = user
        .into_iter()
        .chain(
            system
                .split(':')
                .filter(|folder| !folder.is_empty())
                .map(PathBuf::from),
        )
        .chain(["/var/lib/flatpak/exports/share", "/var/lib/snapd/desktop"].map(PathBuf::from))
        .collect();
    (apps::desktop_entries(&folders), Ok(Vec::new()))
}

/// Opens a desktop entry as the desktop does (GLib).
pub(crate) fn launch(app: &InstalledApp) -> Result<(), SystemError> {
    if start("gio", &["launch", &app.target]) {
        Ok(())
    } else {
        Err(SystemError::new(
            ErrorKind::Failed,
            format!("{} did not start.", app.name),
        ))
    }
}

/// The windows of the desktop, as `wmctrl` lists them (X11), without the panels and the desktop.
fn window_list() -> Result<Vec<parse::WmWindow>, SystemError> {
    let ran = run("wmctrl", &["-l", "-p"], TIMEOUT)?;
    if !ran.success {
        return Err(SystemError::new(
            ErrorKind::Failed,
            "The open windows could not be listed.",
        ));
    }
    let mut windows = parse::wmctrl(&ran.stdout);
    // Without xprop they stay: the desktop's own programs are still left out.
    windows.retain(|window| {
        !window.sticky
            || !run(
                "xprop",
                &["-id", &window.id, "_NET_WM_WINDOW_TYPE"],
                TIMEOUT,
            )
            .is_ok_and(|ran| parse::is_dock_or_desktop(&ran.stdout))
    });
    Ok(windows)
}

/// The file of the program, else its (shortened) name.
pub(crate) fn program_name(pid: u32) -> Option<String> {
    let exe = std::fs::read_link(format!("/proc/{pid}/exe")).ok();
    exe.and_then(|path| {
        // An updated program's old file is "(deleted)".
        let name = path.file_name()?.to_str()?;
        Some(name.strip_suffix(" (deleted)").unwrap_or(name).to_string())
    })
    .or_else(|| {
        let comm = std::fs::read_to_string(format!("/proc/{pid}/comm")).ok()?;
        Some(comm.trim().to_string())
    })
}

/// The desktop's own programs, which are never closed.
const SHELL: [&str; 11] = [
    "gnome-shell",
    "plasmashell",
    "xfdesktop",
    "xfce4-panel",
    "mutter",
    "kwin_x11",
    "kwin_wayland",
    "cinnamon",
    "lxpanel",
    "mate-panel",
    "budgie-panel",
];

pub(crate) fn open_windows(_: &SystemPlatform) -> Result<Vec<RunningProcess>, SystemError> {
    Ok(window_list()?
        .into_iter()
        .filter_map(|window| {
            let name = program_name(window.pid)?;
            (!SHELL.contains(&name.as_str())).then_some(RunningProcess {
                pid: window.pid,
                name,
                title: window.title,
            })
        })
        .collect())
}

/// Closes each window of the programs as its close button does, and waits a moment.
pub(crate) fn close_windows(
    _: &SystemPlatform,
    programs: &[RunningProcess],
) -> Result<Vec<u32>, SystemError> {
    let wanted = |pid: u32| programs.iter().any(|program| program.pid == pid);
    for window in window_list()?
        .into_iter()
        .filter(|window| wanted(window.pid))
    {
        run("wmctrl", &["-i", "-c", &window.id], TIMEOUT)?;
    }
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        let mut left: Vec<u32> = window_list()?
            .into_iter()
            .map(|window| window.pid)
            .filter(|&pid| wanted(pid))
            .collect();
        left.sort_unstable();
        left.dedup();
        if left.is_empty() || Instant::now() >= deadline {
            return Ok(left);
        }
        std::thread::sleep(Duration::from_millis(150));
    }
}

/// Ends the process if it is still the program that was checked (pids are used again).
pub(crate) fn end_process(program: &RunningProcess) -> Result<(), SystemError> {
    if program_name(program.pid).as_deref() != Some(program.name.as_str()) {
        return Ok(());
    }
    output("kill", &["-KILL", &program.pid.to_string()]).map(|_| ())
}

fn output(program: &str, args: &[&str]) -> Result<String, SystemError> {
    let ran = run(program, args, TIMEOUT)?;
    if ran.success {
        Ok(ran.stdout)
    } else {
        Err(SystemError::new(
            ErrorKind::Failed,
            format!("{program} could not do that."),
        ))
    }
}

/// PipeWire's `wpctl`, else PulseAudio's `pactl`.
fn pipewire() -> bool {
    run("wpctl", &["get-volume", SINK], TIMEOUT).is_ok_and(|ran| ran.success)
}

fn no_volume() -> SystemError {
    unsupported("No audio output device is available.")
}

pub(crate) fn volume(_: &SystemPlatform) -> Result<Volume, SystemError> {
    if pipewire() {
        return parse::wpctl(&output("wpctl", &["get-volume", SINK])?).ok_or_else(no_volume);
    }
    let level = output("pactl", &["get-sink-volume", "@DEFAULT_SINK@"])?;
    let mute = output("pactl", &["get-sink-mute", "@DEFAULT_SINK@"])?;
    parse::pactl(&level, &mute).ok_or_else(no_volume)
}

fn set_level(percent: u8) -> Result<(), SystemError> {
    let level = format!("{percent}%");
    if pipewire() {
        output("wpctl", &["set-volume", SINK, &level])?;
    } else {
        output("pactl", &["set-sink-volume", "@DEFAULT_SINK@", &level])?;
    }
    Ok(())
}

fn mute(muted: bool) -> Result<(), SystemError> {
    let flag = if muted { "1" } else { "0" };
    if pipewire() {
        output("wpctl", &["set-mute", SINK, flag])?;
    } else {
        output("pactl", &["set-sink-mute", "@DEFAULT_SINK@", flag])?;
    }
    Ok(())
}

pub(crate) fn set_volume(platform: &SystemPlatform, percent: u8) -> Result<Volume, SystemError> {
    let before = volume(platform)?;
    set_level(percent)?;
    if before.muted && percent > 0 {
        mute(false)?;
    }
    volume(platform)
}

pub(crate) fn adjust_volume(platform: &SystemPlatform, delta: i16) -> Result<Volume, SystemError> {
    let (percent, unmute) = step(volume(platform)?, delta);
    set_level(percent)?;
    if unmute {
        mute(false)?;
    }
    volume(platform)
}

pub(crate) fn set_muted(platform: &SystemPlatform, muted: bool) -> Result<Volume, SystemError> {
    mute(muted)?;
    volume(platform)
}

fn read(path: &Path) -> Option<String> {
    std::fs::read_to_string(path)
        .ok()
        .map(|text| text.trim().to_string())
}

fn number(path: &Path) -> Option<u64> {
    read(path)?.parse().ok()
}

fn backlight() -> Option<u8> {
    let entry = std::fs::read_dir("/sys/class/backlight")
        .ok()?
        .flatten()
        .next()?
        .path();
    let max = number(&entry.join("max_brightness")).filter(|&max| max > 0)?;
    let now = number(&entry.join("brightness"))?;
    Some(((now * 100 + max / 2) / max).min(100) as u8)
}

pub(crate) fn brightness(_: &SystemPlatform) -> Result<Option<u8>, SystemError> {
    match run("brightnessctl", &["-m", "-c", "backlight"], TIMEOUT) {
        Ok(ran) if ran.success => Ok(parse::brightnessctl(&ran.stdout)),
        _ => Ok(backlight()),
    }
}

pub(crate) fn set_brightness(platform: &SystemPlatform, percent: u8) -> Result<u8, SystemError> {
    let no = || unsupported("This display does not support brightness control.");
    let level = format!("{percent}%");
    let ran = run(
        "brightnessctl",
        &["-c", "backlight", "set", &level],
        TIMEOUT,
    )
    .map_err(|_| no())?;
    if !ran.success {
        return Err(no());
    }
    brightness(platform)?.ok_or_else(no)
}

pub(crate) fn battery(_: &SystemPlatform) -> Result<Battery, SystemError> {
    let supplies: Vec<_> = std::fs::read_dir("/sys/class/power_supply")
        .map(|entries| entries.flatten().map(|entry| entry.path()).collect())
        .unwrap_or_default();
    let is = |path: &Path, kind: &str| read(&path.join("type")).as_deref() == Some(kind);
    let online = supplies
        .iter()
        .any(|path| is(path, "Mains") && number(&path.join("online")) == Some(1));
    // A mouse or a headset has a battery of its own (scope "Device").
    let Some(battery) = supplies
        .iter()
        .find(|path| is(path, "Battery") && read(&path.join("scope")).as_deref() != Some("Device"))
    else {
        return Ok(Battery {
            has_battery: false,
            percent: None,
            charging: false,
            on_ac: true,
            minutes_remaining: None,
        });
    };
    let status = read(&battery.join("status")).unwrap_or_default();
    let charging = status == "Charging";
    let on_ac = online || charging || status == "Full" || status == "Not charging";
    // Energy and power (µWh, µW), else charge and current (µAh, µA).
    let left = |now: &str, rate: &str| {
        let rate = number(&battery.join(rate)).filter(|&rate| rate > 0)?;
        Some(number(&battery.join(now))? * 60 / rate)
    };
    let minutes = left("energy_now", "power_now")
        .or_else(|| left("charge_now", "current_now"))
        .filter(|&minutes| !on_ac && minutes > 0)
        .and_then(|minutes| u32::try_from(minutes).ok());
    Ok(Battery {
        has_battery: true,
        percent: number(&battery.join("capacity")).map(|level| level.min(100) as u8),
        charging,
        on_ac,
        minutes_remaining: minutes,
    })
}

/// What plays takes `playerctl`'s commands (MPRIS).
pub(crate) fn control_media(
    _: &SystemPlatform,
    action: MediaAction,
) -> Result<MediaOutcome, SystemError> {
    if run("playerctl", &["-l"], TIMEOUT)?.stdout.trim().is_empty() {
        return Ok(MediaOutcome::Nothing);
    }
    let command = match action {
        MediaAction::Play => "play",
        MediaAction::Pause => "pause",
        MediaAction::Stop => "stop",
        MediaAction::Next => "next",
        MediaAction::Previous => "previous",
    };
    Ok(if run("playerctl", &[command], TIMEOUT)?.success {
        MediaOutcome::Done
    } else {
        MediaOutcome::Refused
    })
}

/// The window that has the keys (X11), unless it is ours or the desktop's own.
pub(crate) fn front_window() -> Option<Front> {
    let active = run(
        "xprop",
        &["-root", "_NET_ACTIVE_WINDOW"],
        Duration::from_secs(1),
    )
    .ok()?;
    let id = parse::x_window(active.stdout.split_whitespace().next_back()?)?;
    let window = window_list()
        .ok()?
        .into_iter()
        .find(|window| parse::x_window(&window.id) == Some(id))?;
    if window.pid == std::process::id() {
        return None;
    }
    let name = program_name(window.pid)?;
    (!SHELL.contains(&name.as_str())).then_some(Front {
        id,
        pid: window.pid,
        name,
    })
}

pub(crate) fn close_front(front: &Front) -> Result<(), SystemError> {
    let there = window_list()?
        .iter()
        .any(|window| parse::x_window(&window.id) == Some(front.id) && window.pid == front.pid);
    if !there {
        return Err(SystemError::new(
            ErrorKind::NotFound,
            "That window is gone.",
        ));
    }
    output("wmctrl", &["-i", "-c", &format!("0x{:x}", front.id)]).map(|_| ())
}

pub(crate) fn activate(_: &SystemPlatform, program: &RunningProcess) -> Result<(), SystemError> {
    let windows = window_list()?;
    let own = |sticky: bool| {
        windows
            .iter()
            .find(|window| window.pid == program.pid && (sticky || !window.sticky))
    };
    let window = own(false)
        .or_else(|| own(true))
        .ok_or_else(|| SystemError::new(ErrorKind::NotFound, "That window is gone."))?;
    output("wmctrl", &["-i", "-a", &window.id]).map(|_| ())
}

/// GNOME's colour scheme, which its apps follow.
pub(crate) fn set_dark_mode(_: &SystemPlatform, dark: Option<bool>) -> Result<bool, SystemError> {
    const SCHEMA: &str = "org.gnome.desktop.interface";
    let failed = || unsupported("The theme can't be changed on this desktop yet.");
    let dark = match dark {
        Some(dark) => dark,
        None => {
            let now = run("gsettings", &["get", SCHEMA, "color-scheme"], TIMEOUT)?;
            if !now.success {
                return Err(failed());
            }
            !now.stdout.contains("dark")
        }
    };
    let scheme = if dark { "prefer-dark" } else { "default" };
    let set = run(
        "gsettings",
        &["set", SCHEMA, "color-scheme", scheme],
        TIMEOUT,
    )?;
    if set.success { Ok(dark) } else { Err(failed()) }
}

pub(crate) fn empty_bin() -> Result<(), SystemError> {
    if run("gio", &["trash", "--empty"], TIMEOUT)?.success {
        Ok(())
    } else {
        Err(unsupported("The Trash could not be emptied."))
    }
}

pub(crate) fn power(action: PowerAction) -> Result<(), SystemError> {
    let verb = match action {
        PowerAction::Shutdown => "poweroff",
        PowerAction::Restart => "reboot",
        PowerAction::Sleep => "suspend",
    };
    if run("systemctl", &[verb], TIMEOUT)?.success {
        Ok(())
    } else {
        Err(unsupported("The system refused."))
    }
}

pub(crate) fn open_settings_page(page: SettingsPage) -> Result<(), SystemError> {
    let panel = match page {
        SettingsPage::Wifi => "wifi",
        SettingsPage::Bluetooth => "bluetooth",
        SettingsPage::Display => "display",
        SettingsPage::Sound => "sound",
    };
    if start("gnome-control-center", &[panel]) {
        Ok(())
    } else {
        Err(unsupported("Open your system settings."))
    }
}

pub(crate) fn lock() -> Result<(), SystemError> {
    for (program, args) in [
        ("loginctl", &["lock-session"][..]),
        ("xdg-screensaver", &["lock"][..]),
    ] {
        if run(program, args, TIMEOUT).is_ok_and(|ran| ran.success) {
            return Ok(());
        }
    }
    Err(unsupported("No screen lock was found."))
}
