//! The operating system behind `beekeeper_core::actions::Platform`. Windows runs the Electron app's own PowerShell
//! helpers for volume and brightness (so they behave the same) and calls Win32 for the rest; macOS and Linux use the
//! tools of the system.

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

use std::path::PathBuf;
use std::time::Duration;

use beekeeper_core::actions::{Battery, ErrorKind, FetchError, Platform, SystemError, Volume};

pub use clipboard::copy_text;
#[cfg(windows)]
pub use windows::borderless;

#[cfg(all(unix, not(target_os = "macos")))]
use linux as os;
#[cfg(target_os = "macos")]
use macos as os;
#[cfg(windows)]
use windows as os;

pub struct SystemPlatform {
    /// Where the Windows helpers are written and compiled.
    #[cfg_attr(not(windows), allow(dead_code))]
    data_dir: PathBuf,
}

impl SystemPlatform {
    pub fn new(data_dir: PathBuf) -> Self {
        Self { data_dir }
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
}
