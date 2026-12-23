//! The operating system behind `beekeeper_core::actions::Platform`. Windows runs the Electron app's own PowerShell
//! helpers for volume and brightness (so they behave the same) and calls Win32 for the rest; macOS and Linux use the
//! tools of the system.

pub mod apps;
mod clipboard;
pub mod documents;
mod http;
pub mod parse;
pub mod powershell;
mod process;

#[cfg(all(unix, not(target_os = "macos")))]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use beekeeper_core::actions::{
    Battery, ErrorKind, FetchError, MediaAction, MediaOutcome, Platform, SystemError, Volume,
};
use beekeeper_core::apps::InstalledApp;
use beekeeper_core::processes::RunningProcess;

pub use clipboard::copy_text;
pub use process::stopping;
#[cfg(windows)]
pub use windows::{borderless, packaged_apps};

#[cfg(all(unix, not(target_os = "macos")))]
use linux as os;
#[cfg(target_os = "macos")]
use macos as os;
#[cfg(windows)]
use windows as os;

/// How long a list of apps serves before it is read again, and how soon one that came short is.
const APPS_KEPT: Duration = Duration::from_secs(600);
const APPS_SHORT: Duration = Duration::from_secs(30);

struct AppList {
    read: Instant,
    keep: Duration,
    apps: Vec<InstalledApp>,
}

fn read_apps(data_dir: &Path) -> AppList {
    let (apps, complete) = os::installed_apps(data_dir);
    AppList {
        read: Instant::now(),
        keep: if complete { APPS_KEPT } else { APPS_SHORT },
        apps,
    }
}

/// How long the window noted at the bar's opening is "this window" (`NOTE_LIFETIME_MS`).
const NOTE_LIFETIME: Duration = Duration::from_secs(600);

/// The window that was in front when the bar was opened.
pub(crate) struct Front {
    /// The window of Windows or X11.
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    pub id: u64,
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    pub pid: u32,
    /// Its program's name.
    pub name: String,
}

pub struct SystemPlatform {
    /// Where the Windows helpers are written and compiled.
    data_dir: PathBuf,
    apps: Arc<Mutex<Option<AppList>>>,
    front: Mutex<Option<(Front, Instant)>>,
}

impl SystemPlatform {
    pub fn new(data_dir: PathBuf) -> Self {
        Self {
            data_dir,
            apps: Arc::default(),
            front: Mutex::default(),
        }
    }
}

/// The level after a step, and whether it unmutes: raising it does, as the volume keys do.
pub fn step(volume: Volume, delta: i16) -> (u8, bool) {
    let level = (i16::from(volume.percent) + delta).clamp(0, 100) as u8;
    (level, volume.muted && delta > 0 && level > 0)
}

pub(crate) fn unsupported(message: &str) -> SystemError {
    SystemError::new(ErrorKind::Unsupported, message)
}

impl Platform for SystemPlatform {
    fn open_url(&self, url: &str) -> bool {
        let web = url.starts_with("https://") || url.starts_with("http://");
        web && !url.chars().any(char::is_control) && os::open_url(url)
    }

    fn get_json(&self, url: &str, timeout_ms: u64) -> Result<serde_json::Value, FetchError> {
        http::get_json(url, Duration::from_millis(timeout_ms))
    }

    fn volume(&self) -> Result<Volume, SystemError> {
        os::volume(self)
    }

    fn set_volume(&self, percent: u8) -> Result<Volume, SystemError> {
        os::set_volume(self, percent.min(100))
    }

    fn adjust_volume(&self, delta: i16) -> Result<Volume, SystemError> {
        os::adjust_volume(self, delta.clamp(-100, 100))
    }

    fn set_muted(&self, muted: bool) -> Result<Volume, SystemError> {
        os::set_muted(self, muted)
    }

    fn brightness(&self) -> Result<Option<u8>, SystemError> {
        os::brightness(self)
    }

    fn set_brightness(&self, percent: u8) -> Result<u8, SystemError> {
        os::set_brightness(self, percent.min(100))
    }

    fn battery(&self) -> Result<Battery, SystemError> {
        os::battery(self)
    }

    fn lock(&self) -> Result<(), SystemError> {
        os::lock()
    }

    fn open_windows(&self) -> Result<Vec<RunningProcess>, SystemError> {
        os::open_windows(self)
    }

    fn close_windows(&self, programs: &[RunningProcess]) -> Result<Vec<u32>, SystemError> {
        os::close_windows(self, programs)
    }

    fn end_process(&self, program: &RunningProcess) -> Result<(), SystemError> {
        os::end_process(program)
    }

    fn control_media(&self, action: MediaAction) -> Result<MediaOutcome, SystemError> {
        os::control_media(self, action)
    }

    fn note_front(&self) {
        let noted = os::front_window().map(|front| (front, Instant::now()));
        *self.front.lock().unwrap_or_else(PoisonError::into_inner) = noted;
    }

    fn close_noted(&self) -> Result<String, SystemError> {
        if cfg!(target_os = "macos") {
            return Err(unsupported("Closing this window isn't here on macOS yet."));
        }
        let front = self.front.lock().unwrap_or_else(PoisonError::into_inner);
        let Some((front, _)) = front
            .as_ref()
            .filter(|(_, noted)| noted.elapsed() < NOTE_LIFETIME)
        else {
            return Err(SystemError::new(
                ErrorKind::NotFound,
                "I do not know which window.",
            ));
        };
        os::close_front(front)?;
        Ok(front.name.trim_end_matches(".exe").to_string())
    }

    fn activate(&self, program: &RunningProcess) -> Result<(), SystemError> {
        os::activate(self, program)
    }

    fn installed_apps(&self) -> Result<Vec<InstalledApp>, SystemError> {
        let mut list = self.apps.lock().unwrap_or_else(PoisonError::into_inner);
        let Some(known) = list.as_mut() else {
            let first = process::unstoppable(|| read_apps(&self.data_dir));
            let apps = first.apps.clone();
            *list = Some(first);
            return Ok(apps);
        };
        if known.read.elapsed() >= known.keep {
            // The old list serves while it is read again.
            known.read = Instant::now();
            let (data_dir, shared) = (self.data_dir.clone(), Arc::clone(&self.apps));
            std::thread::spawn(move || {
                let read = read_apps(&data_dir);
                *shared.lock().unwrap_or_else(PoisonError::into_inner) = Some(read);
            });
        }
        Ok(known.apps.clone())
    }

    fn launch_app(&self, app: &InstalledApp) -> Result<(), SystemError> {
        os::launch(app)
    }
}
