//! The operating system as the commands need it (`SystemApi` of the app). `beekeeper-platform` is the real one; the
//! tests give their own.

use crate::apps::InstalledApp;
use crate::processes::RunningProcess;
use crate::scroll::service::Shown;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorKind {
    Unsupported,
    Failed,
    NotFound,
    Timeout,
    InvalidArgument,
}

/// Why something could not be done, in words that are shown to the user.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SystemError {
    pub kind: ErrorKind,
    pub message: String,
}

impl SystemError {
    pub fn new(kind: ErrorKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
        }
    }
}

/// The default playback device.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Volume {
    pub percent: u8,
    pub muted: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Battery {
    pub has_battery: bool,
    pub percent: Option<u8>,
    pub charging: bool,
    pub on_ac: bool,
    pub minutes_remaining: Option<u32>,
}

/// The figures of "system info" (`SystemInfoData`).
#[derive(Debug, Clone, PartialEq)]
pub struct SystemInfo {
    /// e.g. "Windows 11 Enterprise (build 26100)".
    pub os: String,
    pub cpu_name: String,
    pub cores: usize,
    /// 0 to 100, to one decimal.
    pub cpu_percent: f64,
    pub memory_total: u64,
    pub memory_used: u64,
    /// The system drive: "C:" on Windows, "/" elsewhere.
    pub drive: String,
    pub disk_total: u64,
    pub disk_free: u64,
    pub uptime_seconds: u64,
}

/// Why a JSON request failed (`HttpFailure`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FetchError {
    Network,
    Timeout,
    Status(u16),
    Json,
}

pub trait Platform {
    /// Opens an http(s) address in the default browser; false when it could not.
    fn open_url(&self, url: &str) -> bool;
    /// GETs a JSON document over https; the timeout covers the whole exchange.
    fn get_json(&self, _url: &str, _timeout_ms: u64) -> Result<serde_json::Value, FetchError> {
        Err(FetchError::Network)
    }
    fn volume(&self) -> Result<Volume, SystemError>;
    fn set_volume(&self, percent: u8) -> Result<Volume, SystemError>;
    /// Raising the level also unmutes, as the volume keys do.
    fn adjust_volume(&self, delta: i16) -> Result<Volume, SystemError>;
    fn set_muted(&self, muted: bool) -> Result<Volume, SystemError>;
    /// None when this display has no software brightness.
    fn brightness(&self) -> Result<Option<u8>, SystemError>;
    fn set_brightness(&self, percent: u8) -> Result<u8, SystemError>;
    fn battery(&self) -> Result<Battery, SystemError>;
    /// Takes a moment: the processor's load is measured over it.
    fn system_info(&self) -> Result<SystemInfo, SystemError> {
        Err(SystemError::new(
            ErrorKind::Unsupported,
            "System information can't be read here yet.",
        ))
    }
    fn lock(&self) -> Result<(), SystemError>;
    /// Sets dark (`Some(true)`) or light colours, or toggles (`None`); true when they are dark now.
    fn set_dark_mode(&self, _dark: Option<bool>) -> Result<bool, SystemError> {
        Err(SystemError::new(
            ErrorKind::Unsupported,
            "The theme can't be changed here yet.",
        ))
    }
    /// The programs that have windows (`windows.ps1`).
    fn open_windows(&self) -> Result<Vec<RunningProcess>, SystemError> {
        Err(SystemError::new(
            ErrorKind::Unsupported,
            "Apps can't be closed here yet.",
        ))
    }
    /// Asks their windows to close, as the close button does; the pids of those that still have one after a moment.
    fn close_windows(&self, _programs: &[RunningProcess]) -> Result<Vec<u32>, SystemError> {
        Err(SystemError::new(
            ErrorKind::Unsupported,
            "Apps can't be closed here yet.",
        ))
    }
    /// Ends a program at once; one that is gone is done.
    fn end_process(&self, _program: &RunningProcess) -> Result<(), SystemError> {
        Err(SystemError::new(
            ErrorKind::Unsupported,
            "Apps can't be closed here yet.",
        ))
    }
    /// The apps that can be opened: the Start menu's and the packaged ones on Windows, application bundles on macOS,
    /// desktop entries on Linux.
    fn installed_apps(&self) -> Result<Vec<InstalledApp>, SystemError> {
        Err(SystemError::new(
            ErrorKind::Unsupported,
            "Apps can't be listed here yet.",
        ))
    }
    /// Why apps may be missing from the last `installed_apps`, when some could not be listed.
    fn apps_unlisted(&self) -> Option<SystemError> {
        None
    }
    /// Deletes everything in the Recycle Bin (the Trash) for good.
    fn empty_bin(&self) -> Result<(), SystemError> {
        Err(SystemError::new(
            ErrorKind::Unsupported,
            "The bin can't be emptied here.",
        ))
    }
    /// Shuts down, restarts or puts the PC to sleep at once.
    fn power(&self, _action: PowerAction) -> Result<(), SystemError> {
        Err(SystemError::new(
            ErrorKind::Unsupported,
            "That can't be done here.",
        ))
    }
    /// Opens the system's settings at a page.
    fn open_settings_page(&self, _page: SettingsPage) -> Result<(), SystemError> {
        Err(SystemError::new(
            ErrorKind::Unsupported,
            "Open your system settings.",
        ))
    }
    /// Plays, pauses, stops or skips what plays.
    fn control_media(&self, _action: MediaAction) -> Result<MediaOutcome, SystemError> {
        Err(SystemError::new(
            ErrorKind::Unsupported,
            "Media controls aren't here yet.",
        ))
    }
    /// Notes the window that has the keys, before the bar takes them: "this window" is it.
    fn note_front(&self) {}
    /// Asks the noted window to close, as its close button does: its program's name. The error says why not.
    fn close_noted(&self) -> Result<String, SystemError> {
        Err(SystemError::new(
            ErrorKind::Unsupported,
            "I cannot close windows here yet.",
        ))
    }
    /// Brings a window of the program to the front, a minimized one too.
    fn activate(&self, _program: &RunningProcess) -> Result<(), SystemError> {
        Err(SystemError::new(
            ErrorKind::Unsupported,
            "I cannot switch windows here yet.",
        ))
    }
    /// The screen under the pointer, without Beekeeper's own windows.
    fn capture_screen(&self) -> Result<Picture, SystemError> {
        Err(SystemError::new(
            ErrorKind::Unsupported,
            "Screenshots aren't here yet.",
        ))
    }
    /// Writes a new picture file named `stem` (with a number if that is taken) into Pictures/Beekeeper: its path.
    fn save_picture(&self, _stem: &str, _png: &[u8]) -> Result<String, SystemError> {
        Err(SystemError::new(
            ErrorKind::Unsupported,
            "Screenshots aren't here yet.",
        ))
    }
    /// Takes away a picture that `save_picture` wrote.
    fn remove_picture(&self, _path: &str) -> Result<(), SystemError> {
        Ok(())
    }
    /// Tells the user outside the bar, which may have dropped the request: a notification of the system.
    fn notify(&self, _title: &str, _body: &str) {}
    /// Starts a dictation ("start dictation"); false where the app has none.
    fn start_dictation(&self) -> bool {
        false
    }
    /// Puts text on the clipboard; false when it could not.
    fn copy_text(&self, _text: &str) -> bool {
        false
    }
    /// Puts a PNG on the clipboard.
    fn copy_image(&self, _png: &[u8]) -> Result<(), SystemError> {
        Err(SystemError::new(
            ErrorKind::Unsupported,
            "Pictures can't be copied here yet.",
        ))
    }
    /// Replaces the content of a picture of Pictures/Beekeeper.
    fn overwrite_picture(&self, _path: &str, _png: &[u8]) -> Result<(), SystemError> {
        Err(SystemError::new(
            ErrorKind::Unsupported,
            "Screenshots aren't here yet.",
        ))
    }
    /// Moves a picture of Pictures/Beekeeper to the bin; one that is gone is done.
    fn trash_picture(&self, _path: &str) -> Result<(), SystemError> {
        Err(SystemError::new(
            ErrorKind::Unsupported,
            "Screenshots aren't here yet.",
        ))
    }
    /// Opens a picture of Pictures/Beekeeper, or shows it in its folder; false for any other path.
    fn show_picture(&self, _path: &str, _reveal: bool) -> bool {
        false
    }
    /// The picture that a request took and saved at `path`, to be previewed.
    fn preview_picture(&self, _picture: &Picture, _path: &str) {}
    /// Opens an app of `installed_apps`.
    fn launch_app(&self, _app: &InstalledApp) -> Result<(), SystemError> {
        Err(SystemError::new(
            ErrorKind::Unsupported,
            "Apps can't be opened here yet.",
        ))
    }
}

/// A screen as a PNG.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Picture {
    pub png: Vec<u8>,
    pub width: u32,
    pub height: u32,
    /// What it shows, where that could be told as it was taken.
    pub shows: Option<Shown>,
    /// The latest capture for Capture Studio that had been asked for when it was taken.
    pub asked: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PowerAction {
    Shutdown,
    Restart,
    Sleep,
}

/// The system's settings pages that requests name.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SettingsPage {
    Wifi,
    Bluetooth,
    Display,
    Sound,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MediaAction {
    Play,
    Pause,
    Stop,
    Next,
    Previous,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MediaOutcome {
    Done,
    /// Nothing plays.
    Nothing,
    /// The player did not take it.
    Refused,
}
