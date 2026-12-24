//! What the system tools of Linux and macOS print.

use beekeeper_core::actions::{Battery, Volume};

fn percent(value: f64) -> u8 {
    value.round().clamp(0.0, 100.0) as u8
}

/// `wpctl get-volume`: "Volume: 0.40" or "Volume: 0.40 [MUTED]".
pub fn wpctl(out: &str) -> Option<Volume> {
    let rest = out.trim().strip_prefix("Volume:")?;
    let level: f64 = rest.split_whitespace().next()?.parse().ok()?;
    Some(Volume {
        percent: percent(level * 100.0),
        muted: rest.contains("[MUTED]"),
    })
}

/// `pactl get-sink-volume` ("... / 40% / ...") and `get-sink-mute` ("Mute: no").
pub fn pactl(volume: &str, mute: &str) -> Option<Volume> {
    let level = volume
        .split_whitespace()
        .find_map(|word| word.strip_suffix('%'))?
        .parse()
        .ok()?;
    Some(Volume {
        percent: percent(level),
        muted: mute.trim().ends_with("yes"),
    })
}

/// AppleScript's "40 false" (output volume, output muted); a device without a volume says "missing value".
pub fn osascript_volume(out: &str) -> Option<Volume> {
    let mut words = out.split_whitespace();
    let level: f64 = words.next()?.parse().ok()?;
    Some(Volume {
        percent: percent(level),
        muted: words.next()? == "true",
    })
}

/// A window of `wmctrl -l -p`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WmWindow {
    pub id: String,
    pub pid: u32,
    pub title: String,
    /// On every workspace: a panel or the desktop, or a window that the user put there.
    pub sticky: bool,
}

/// `wmctrl -l -p`: "0x02000003  0 1234   host The title". Windows that name no program are left out.
pub fn wmctrl(out: &str) -> Vec<WmWindow> {
    out.lines()
        .filter_map(|line| {
            let mut rest = line;
            let mut field = || {
                rest = rest.trim_start();
                let end = rest.find(char::is_whitespace).unwrap_or(rest.len());
                let (word, after) = rest.split_at(end);
                rest = after;
                word
            };
            let (id, desktop, pid, _host) = (field(), field(), field(), field());
            let pid: u32 = pid.parse().ok().filter(|&pid| pid > 0)?;
            id.starts_with("0x").then(|| WmWindow {
                id: id.to_string(),
                pid,
                title: rest.trim().to_string(),
                sticky: desktop == "-1",
            })
        })
        .collect()
}

/// Whether `xprop _NET_WM_WINDOW_TYPE` says that the window is a panel or the desktop, which no one closes.
pub fn is_dock_or_desktop(out: &str) -> bool {
    out.contains("_NET_WM_WINDOW_TYPE_DOCK") || out.contains("_NET_WM_WINDOW_TYPE_DESKTOP")
}

/// An X11 window id as `wmctrl` and `xprop` print it ("0x02000003", "0x2000003"); None for none ("0x0").
pub fn x_window(text: &str) -> Option<u64> {
    let digits = text.trim_end_matches(',').strip_prefix("0x")?;
    u64::from_str_radix(digits, 16).ok().filter(|&id| id > 0)
}

/// The media player to command, of those that run and what each says its state is: the one that plays, else the first.
pub fn playing_player<'a>(players: &[(&'a str, String)]) -> Option<&'a str> {
    players
        .iter()
        .find(|(_, state)| state.trim() == "playing")
        .or_else(|| players.first())
        .map(|(player, _)| *player)
}

/// What tells a window that a user sees in Alt+Tab.
#[derive(Debug, Clone, Copy)]
pub struct WindowLooks {
    pub visible: bool,
    pub owned: bool,
    /// `GWL_EXSTYLE`.
    pub ex_style: u32,
    /// `DWMWA_CLOAKED`: 0 when it is not, or when that cannot be asked.
    pub cloaked: u32,
    pub titled: bool,
}

/// `IsAppWindow` of `_windows.ps1`: shown, owned by none, no tool window, not cloaked (a suspended UWP app's, or one of
/// another virtual desktop) and titled.
pub fn is_app_window(window: WindowLooks) -> bool {
    const TOOL_WINDOW: u32 = 0x80;
    window.visible
        && !window.owned
        && window.ex_style & TOOL_WINDOW == 0
        && window.cloaked == 0
        && window.titled
}

/// `GetSystemPowerStatus`: BatteryFlag 128 is no battery, 8 charging and 255 unknown, which says nothing (None), as
/// does an unknown (255) AC line of a computer with a battery.
pub fn windows_battery(flag: u8, ac_line: u8, percent: u8, seconds_left: u32) -> Option<Battery> {
    let has_battery = flag & 128 == 0;
    if flag == 255 || (has_battery && ac_line == 255) {
        return None;
    }
    let on_ac = ac_line == 1;
    Some(Battery {
        has_battery,
        percent: (has_battery && percent <= 100).then_some(percent),
        charging: has_battery && flag & 8 != 0,
        on_ac: !has_battery || on_ac,
        minutes_remaining: (has_battery && !on_ac && seconds_left != u32::MAX)
            .then_some(seconds_left / 60)
            .filter(|&minutes| minutes > 0),
    })
}

/// `pmset -g batt`.
pub fn pmset(out: &str) -> Battery {
    let on_ac = out.contains("'AC Power'");
    let Some(line) = out.lines().find(|line| line.contains("InternalBattery")) else {
        return Battery {
            has_battery: false,
            percent: None,
            charging: false,
            on_ac: true,
            minutes_remaining: None,
        };
    };
    let fields: Vec<&str> = line.split([';', '\t']).map(str::trim).collect();
    let level = fields
        .iter()
        .find_map(|field| field.strip_suffix('%'))
        .and_then(|level| level.parse().ok())
        .map(percent);
    let charging = fields
        .iter()
        .any(|field| *field == "charging" || *field == "finishing charge");
    let minutes = fields
        .iter()
        .find_map(|field| field.split_once(" remaining"))
        .and_then(|(time, _)| time.split_once(':'))
        .and_then(|(hours, minutes)| {
            Some(hours.parse::<u32>().ok()? * 60 + minutes.parse::<u32>().ok()?)
        })
        .filter(|&minutes| !on_ac && minutes > 0);
    Battery {
        has_battery: true,
        percent: level,
        charging,
        on_ac,
        minutes_remaining: minutes,
    }
}

/// `brightnessctl -m`: "intel_backlight,backlight,19393,50%,39060".
pub fn brightnessctl(out: &str) -> Option<u8> {
    let field = out.lines().next()?.split(',').nth(3)?;
    field.strip_suffix('%')?.parse().ok().map(percent)
}
