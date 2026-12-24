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
pub mod screen;
pub mod shortcut;
mod system_info;
pub mod typing;

#[cfg(all(unix, not(target_os = "macos")))]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
mod windows_scroll;
#[cfg(windows)]
mod windows_typing;
#[cfg(all(unix, not(target_os = "macos")))]
mod x11_scroll;
#[cfg(all(unix, not(target_os = "macos")))]
mod x11_typing;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use beekeeper_core::actions::{
    Battery, ErrorKind, FetchError, MediaAction, MediaOutcome, Picture, Platform, PowerAction,
    SettingsPage, SystemError, SystemInfo, Volume,
};
use beekeeper_core::apps::{InstalledApp, merge_apps};
use beekeeper_core::processes::RunningProcess;
use beekeeper_core::scroll::service::{ScrollSystem, picture_shown};
use beekeeper_core::scroll::stitch::Frame;
use beekeeper_core::studio::Captures;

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

/// A frame of the screen as a PNG picture.
pub fn picture_of(frame: &Frame) -> Result<Picture, SystemError> {
    let width = u32::try_from(frame.width).map_err(|_| screen::not_captured())?;
    let height = u32::try_from(frame.height).map_err(|_| screen::not_captured())?;
    screen::from_bgrx(width, height, &frame.data)
}

/// How long a list of apps serves before it is read again, and how soon one that came short is.
const APPS_KEPT: Duration = Duration::from_secs(600);
const APPS_SHORT: Duration = Duration::from_secs(30);

struct AppList {
    read: Instant,
    keep: Duration,
    apps: Vec<InstalledApp>,
    /// The Store's apps as they were last listed; none while they never were.
    packaged: Option<Vec<InstalledApp>>,
}

/// The built-ins and shortcuts, and apart from them the Store's apps, which Windows may fail to list.
type Read = (Vec<InstalledApp>, Result<Vec<InstalledApp>, SystemError>);

/// The list of what was read: the Store's apps of the list `before` stay when they could not be listed again.
fn listed((others, packaged): Read, before: Option<&AppList>) -> AppList {
    let (packaged, keep) = match packaged {
        Ok(packaged) => (Some(packaged), APPS_KEPT),
        Err(error) => {
            eprintln!("The packaged apps could not be listed: {}", error.message);
            let kept = before.and_then(|list| list.packaged.clone());
            (kept, APPS_SHORT)
        }
    };
    let store = packaged.iter().flatten().cloned();
    AppList {
        read: Instant::now(),
        keep,
        apps: merge_apps(others.into_iter().chain(store)),
        packaged,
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

/// Takes Beekeeper's own windows off the screen while a picture is taken; what it returns brings them back.
type StepAside = Box<dyn Fn() -> Box<dyn FnOnce()> + Send + Sync>;
/// The app's preview of a picture that was taken and saved at the path.
type Preview = Box<dyn Fn(&Picture, &str) + Send + Sync>;
/// The app's notification, with a title and a body.
type Notice = Box<dyn Fn(&str, &str) + Send + Sync>;
/// The app's dictation.
type Dictate = Box<dyn Fn() + Send + Sync>;

pub struct SystemPlatform {
    /// Where the Windows helpers are written and compiled.
    data_dir: PathBuf,
    /// Pictures/Beekeeper.
    pictures: Option<PathBuf>,
    aside: OnceLock<StepAside>,
    /// One picture at a time: the windows are back only when the last one that asked for them gone is done.
    capturing: Mutex<()>,
    captures: Captures,
    preview: OnceLock<Preview>,
    notice: OnceLock<Notice>,
    dictate: OnceLock<Dictate>,
    apps: Arc<Mutex<Option<AppList>>>,
    front: Mutex<Option<(Front, Instant)>>,
}

impl SystemPlatform {
    pub fn new(data_dir: PathBuf, pictures: Option<PathBuf>) -> Self {
        Self {
            data_dir,
            pictures,
            aside: OnceLock::new(),
            capturing: Mutex::default(),
            captures: Captures::default(),
            preview: OnceLock::new(),
            notice: OnceLock::new(),
            dictate: OnceLock::new(),
            apps: Arc::default(),
            front: Mutex::default(),
        }
    }

    /// Set once, by the app that has windows to take off the screen.
    pub fn step_aside_for_pictures(
        &self,
        aside: impl Fn() -> Box<dyn FnOnce()> + Send + Sync + 'static,
    ) {
        let _ = self.aside.set(Box::new(aside));
    }

    /// Set once, by the app that shows a preview.
    pub fn preview_with(&self, preview: impl Fn(&Picture, &str) + Send + Sync + 'static) {
        let _ = self.preview.set(Box::new(preview));
    }

    /// Set once, by the app that shows notifications.
    pub fn notify_with(&self, notify: impl Fn(&str, &str) + Send + Sync + 'static) {
        let _ = self.notice.set(Box::new(notify));
    }

    /// Set once, by the app that can take dictation.
    pub fn dictate_with(&self, dictate: impl Fn() + Send + Sync + 'static) {
        let _ = self.dictate.set(Box::new(dictate));
    }

    /// The captures for Capture Studio, whose numbers each picture notes.
    pub fn captures(&self) -> &Captures {
        &self.captures
    }

    /// The system as a scroll capture uses it, where it can be done.
    pub fn scroll_system(&self) -> Result<Box<dyn ScrollSystem>, SystemError> {
        os::scroll_system()
    }

    /// The system as dictation types with it; none where typing is not possible (macOS for now, Wayland).
    pub fn typing_system(&self) -> Option<Box<dyn typing::TypingSystem>> {
        os::typing_system()
    }

    /// Opens the folder of the pictures, made if it is not there yet.
    pub fn open_pictures(&self) -> bool {
        self.pictures
            .as_deref()
            .is_some_and(|folder| std::fs::create_dir_all(folder).is_ok() && os::open_file(folder))
    }

    fn pictures(&self) -> Result<&Path, SystemError> {
        self.pictures
            .as_deref()
            .ok_or_else(|| unsupported("There is no Pictures folder."))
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

    fn system_info(&self) -> Result<SystemInfo, SystemError> {
        system_info::read()
    }

    fn lock(&self) -> Result<(), SystemError> {
        os::lock()
    }

    fn empty_bin(&self) -> Result<(), SystemError> {
        os::empty_bin()
    }

    fn power(&self, action: PowerAction) -> Result<(), SystemError> {
        os::power(action)
    }

    fn open_settings_page(&self, page: SettingsPage) -> Result<(), SystemError> {
        os::open_settings_page(page)
    }

    fn set_dark_mode(&self, dark: Option<bool>) -> Result<bool, SystemError> {
        os::set_dark_mode(self, dark)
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
            let first = process::unstoppable(|| listed(os::installed_apps(&self.data_dir), None));
            let apps = first.apps.clone();
            *list = Some(first);
            return Ok(apps);
        };
        if known.read.elapsed() >= known.keep {
            // The old list serves while it is read again.
            known.read = Instant::now();
            let (data_dir, shared) = (self.data_dir.clone(), Arc::clone(&self.apps));
            std::thread::spawn(move || {
                let read = os::installed_apps(&data_dir);
                let mut list = shared.lock().unwrap_or_else(PoisonError::into_inner);
                *list = Some(listed(read, list.as_ref()));
            });
        }
        Ok(known.apps.clone())
    }

    fn apps_unlisted(&self) -> Option<SystemError> {
        let list = self.apps.lock().unwrap_or_else(PoisonError::into_inner);
        list.as_ref()
            .is_some_and(|list| list.packaged.is_none())
            .then(|| SystemError::new(ErrorKind::Failed, "The Store apps could not be listed."))
    }

    fn capture_screen(&self) -> Result<Picture, SystemError> {
        let _capturing = self
            .capturing
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let back = self.aside.get().map(|aside| aside());
        // Read before the pixels: a capture asked for while they are taken is the later one.
        let asked = self.captures.latest();
        let mut system = os::scroll_system().ok();
        let picture = picture_shown(system.as_deref_mut(), os::capture)
            .map(|picture| Picture { asked, ..picture });
        if let Some(back) = back {
            back();
        }
        picture
    }

    fn save_picture(&self, stem: &str, png: &[u8]) -> Result<String, SystemError> {
        screen::save(self.pictures()?, stem, png).map(|path| path.to_string_lossy().into_owned())
    }

    fn overwrite_picture(&self, path: &str, png: &[u8]) -> Result<(), SystemError> {
        screen::overwrite(self.pictures()?, Path::new(path), png)
    }

    fn trash_picture(&self, path: &str) -> Result<(), SystemError> {
        let path = Path::new(path);
        if !path.exists() {
            return Ok(());
        }
        let ours = screen::inside(self.pictures()?, path);
        if ours && trash::delete(path).is_ok() {
            Ok(())
        } else {
            Err(screen::failed("Could not move the screenshot to the bin."))
        }
    }

    fn show_picture(&self, path: &str, reveal: bool) -> bool {
        let path = Path::new(path);
        let ours = self
            .pictures
            .as_deref()
            .is_some_and(|folder| screen::inside(folder, path));
        ours && if reveal {
            os::reveal(path)
        } else {
            os::open_file(path)
        }
    }

    fn copy_image(&self, png: &[u8]) -> Result<(), SystemError> {
        let copied = screen::rgba(png)
            .is_some_and(|(width, height, pixels)| clipboard::copy_pixels(width, height, pixels));
        if copied {
            Ok(())
        } else {
            Err(screen::failed("Could not copy the screenshot."))
        }
    }

    fn preview_picture(&self, picture: &Picture, path: &str) {
        if let Some(preview) = self.preview.get() {
            preview(picture, path);
        }
    }

    fn notify(&self, title: &str, body: &str) {
        if let Some(notify) = self.notice.get() {
            notify(title, body);
        }
    }

    fn copy_text(&self, text: &str) -> bool {
        clipboard::copy_text(text)
    }

    fn start_dictation(&self) -> bool {
        self.dictate.get().map(|dictate| dictate()).is_some()
    }

    fn remove_picture(&self, path: &str) -> Result<(), SystemError> {
        match std::fs::remove_file(path) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
                Err(screen::failed("The screenshot could not be removed."))
            }
            _ => Ok(()),
        }
    }

    fn launch_app(&self, app: &InstalledApp) -> Result<(), SystemError> {
        os::launch(app)
    }
}

#[cfg(test)]
mod tests {
    use beekeeper_core::apps::AppKind;

    use super::*;

    #[test]
    fn the_store_apps_listed_before_stay_and_apps_never_listed_are_told_missing() {
        let others = || {
            vec![InstalledApp::new(
                "Notepad",
                AppKind::Builtin,
                "notepad.exe",
            )]
        };
        let failed = || Err(SystemError::new(ErrorKind::Timeout, "Too slow."));
        let platform = SystemPlatform::new(PathBuf::new(), None);
        let names = || -> Vec<String> {
            let apps = platform.installed_apps().unwrap();
            apps.into_iter().map(|app| app.name).collect()
        };
        let show = |list| *platform.apps.lock().unwrap() = Some(list);

        show(listed((others(), failed()), None));
        assert_eq!(names(), ["Notepad"]);
        assert!(platform.apps_unlisted().is_some());

        let store = InstalledApp::new("Calculator", AppKind::Packaged, "calc!App");
        let first = listed((others(), Ok(vec![store])), None);
        let again = listed((others(), failed()), Some(&first));
        assert_eq!(again.keep, APPS_SHORT);
        show(again);
        assert_eq!(names(), ["Notepad", "Calculator"]);
        assert!(platform.apps_unlisted().is_none());
    }
}
