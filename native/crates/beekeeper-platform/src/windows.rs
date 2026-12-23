use std::path::{Path, PathBuf};
use std::time::Duration;

use beekeeper_core::actions::{Battery, ErrorKind, SystemError, Volume};
use beekeeper_core::apps::{AppKind, InstalledApp, merge_apps, windows_builtins};
use beekeeper_core::processes::RunningProcess;
use serde_json::Value;
use windows_sys::Win32::Graphics::Dwm::{
    DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND,
    DwmSetWindowAttribute,
};
use windows_sys::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
use windows_sys::Win32::System::Shutdown::LockWorkStation;
use windows_sys::Win32::UI::Shell::ShellExecuteW;
use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

use crate::process::{run, spawn};
use crate::{SystemPlatform, apps, powershell};

const TIMEOUT: Duration = Duration::from_secs(15);
/// How long Windows is given to list the packaged apps.
const LIST_TIMEOUT: Duration = Duration::from_secs(30);
const CLOSE_TIMEOUT: Duration = Duration::from_secs(20);

/// Windows 11 rounds a see-through window's corners and draws the accent colour around it, which shows as a box around
/// the bar (the Electron app turns both off too). Older Windows has neither and refuses the calls. `window` is its HWND.
pub fn borderless(window: isize) {
    let window = window as *mut core::ffi::c_void;
    let corners = DWMWCP_DONOTROUND;
    let border = DWMWA_COLOR_NONE;
    // SAFETY: each value is read as the four bytes that the attribute takes; a handle that is no window is refused.
    unsafe {
        DwmSetWindowAttribute(
            window,
            DWMWA_WINDOW_CORNER_PREFERENCE as u32,
            (&raw const corners).cast(),
            4,
        );
        DwmSetWindowAttribute(
            window,
            DWMWA_BORDER_COLOR as u32,
            (&raw const border).cast(),
            4,
        );
    }
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

pub(crate) fn open_url(url: &str) -> bool {
    let (verb, file) = (wide("open"), wide(url));
    // SAFETY: both strings end with a zero and live through the call; the other arguments may be null.
    let shown = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            verb.as_ptr(),
            file.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    shown as usize > 32
}

fn powershell_exe() -> String {
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    PathBuf::from(root)
        .join("System32\\WindowsPowerShell\\v1.0\\powershell.exe")
        .to_string_lossy()
        .into_owned()
}

/// Runs one of the embedded helpers; `args` are its parameters as they are.
fn helper(data_dir: &Path, name: &str, args: &[&str]) -> Result<Value, SystemError> {
    helper_within(data_dir, name, args, TIMEOUT)
}

fn helper_within(
    data_dir: &Path,
    name: &str,
    args: &[&str],
    timeout: Duration,
) -> Result<Value, SystemError> {
    let dir = data_dir.join("scripts");
    powershell::write_helpers(&dir).map_err(|_| {
        SystemError::new(
            ErrorKind::Failed,
            "The helper scripts could not be written.",
        )
    })?;
    let script = dir
        .join(format!("{name}.ps1"))
        .to_string_lossy()
        .into_owned();
    let mut argv = vec![
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        &script,
    ];
    argv.extend_from_slice(args);
    let ran = run(&powershell_exe(), &argv, timeout)?;
    if !ran.success {
        return Err(SystemError::new(
            ErrorKind::Failed,
            format!("The \"{name}\" helper failed."),
        ));
    }
    powershell::reply(name, &ran.stdout)
}

/// The packaged (Store) apps that Windows lists, which takes a second or two.
pub fn packaged_apps(data_dir: &Path) -> Result<Vec<InstalledApp>, SystemError> {
    let data = helper_within(data_dir, "uwp-apps", &[], LIST_TIMEOUT)?;
    Ok(apps::packaged(&data))
}

/// Where Windows keeps a program of its own, named without a path (the current folder is never looked in).
fn locate(program: &str) -> Option<PathBuf> {
    let root =
        PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into()));
    let aliases = std::env::var_os("LOCALAPPDATA")
        .filter(|folder| !folder.is_empty())
        .map(|folder| PathBuf::from(folder).join("Microsoft\\WindowsApps"));
    [
        root.join("System32"),
        root.clone(),
        root.join("System32\\WindowsPowerShell\\v1.0"),
    ]
    .into_iter()
    .chain(aliases)
    .map(|folder| folder.join(program))
    .find(|path| path.exists())
}

/// The built-ins, the Start menu's shortcuts and the packaged apps; false when the last could not be listed.
pub(crate) fn installed_apps(data_dir: &Path) -> (Vec<InstalledApp>, bool) {
    let builtins = windows_builtins()
        .into_iter()
        .filter(|builtin| !builtin.removable || locate(&builtin.target).is_some())
        .map(|builtin| InstalledApp::new(builtin.name, AppKind::Builtin, builtin.target));
    let roots: Vec<PathBuf> = ["APPDATA", "ProgramData"]
        .iter()
        .filter_map(|name| std::env::var_os(name).filter(|folder| !folder.is_empty()))
        .map(|folder| PathBuf::from(folder).join("Microsoft\\Windows\\Start Menu\\Programs"))
        .collect();
    let (packaged, complete) = match packaged_apps(data_dir) {
        Ok(packaged) => (packaged, true),
        Err(error) => {
            eprintln!("The packaged apps could not be listed: {}", error.message);
            (Vec::new(), false)
        }
    };
    let all = builtins.chain(apps::shortcuts(&roots)).chain(packaged);
    (merge_apps(all), complete)
}

/// Opens an app as a double click does (Explorer), which also opens packaged apps and the system's addresses.
pub(crate) fn launch(app: &InstalledApp) -> Result<(), SystemError> {
    let file = match app.kind {
        AppKind::Shortcut if !Path::new(&app.target).exists() => {
            return Err(SystemError::new(
                ErrorKind::NotFound,
                format!("The shortcut for {} no longer exists.", app.name),
            ));
        }
        AppKind::Shortcut => app.target.clone(),
        AppKind::Packaged => format!("shell:AppsFolder\\{}", app.target),
        // "ms-settings:" and "shell:Downloads" are addresses; a program is opened by its whole path.
        AppKind::Builtin if app.target.contains(':') => app.target.clone(),
        AppKind::Builtin => locate(&app.target)
            .ok_or_else(|| {
                SystemError::new(
                    ErrorKind::NotFound,
                    format!("{} is not where Windows keeps it.", app.name),
                )
            })?
            .to_string_lossy()
            .into_owned(),
    };
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    let explorer = PathBuf::from(root).join("explorer.exe");
    // Explorer's exit code says nothing of whether the app started.
    if spawn(&explorer.to_string_lossy(), &[&file]) {
        Ok(())
    } else {
        Err(SystemError::new(
            ErrorKind::Failed,
            format!("Windows could not start {}.", app.name),
        ))
    }
}

/// The windows that a user can close, by their program (`windows.ps1`).
pub(crate) fn open_windows(platform: &SystemPlatform) -> Result<Vec<RunningProcess>, SystemError> {
    let data = helper(
        &platform.data_dir,
        "windows",
        &["-CacheDir", &cache_dir(platform)],
    )?;
    Ok(apps::windows_list(&data))
}

/// Posts each window what its close button posts, and waits (`close-windows.ps1`).
pub(crate) fn close_windows(
    platform: &SystemPlatform,
    programs: &[RunningProcess],
) -> Result<Vec<u32>, SystemError> {
    let targets: Vec<String> = programs
        .iter()
        .map(|program| format!("{}:{}", program.pid, program.name))
        .collect();
    let data = helper_within(
        &platform.data_dir,
        "close-windows",
        &[
            "-Targets",
            &targets.join("|"),
            "-WaitMs",
            "3000",
            "-CacheDir",
            &cache_dir(platform),
        ],
        CLOSE_TIMEOUT,
    )?;
    data["remaining"]
        .as_array()
        .map(|pids| {
            pids.iter()
                .filter_map(|pid| pid.as_u64().and_then(|pid| u32::try_from(pid).ok()))
                .collect()
        })
        .ok_or_else(|| {
            SystemError::new(
                ErrorKind::Failed,
                "The \"close-windows\" helper returned an unexpected reply.",
            )
        })
}

/// Ends the process if it is still the program that was checked (pids are used again).
pub(crate) fn end_process(program: &RunningProcess) -> Result<(), SystemError> {
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    let taskkill = PathBuf::from(root).join("System32\\taskkill.exe");
    let pid = format!("PID eq {}", program.pid);
    let image = format!("IMAGENAME eq {}.exe", program.name);
    let ran = run(
        &taskkill.to_string_lossy(),
        &["/F", "/FI", &pid, "/FI", &image],
        TIMEOUT,
    )?;
    // With filters, taskkill succeeds when nothing matched: the program is gone.
    if ran.success {
        Ok(())
    } else {
        Err(SystemError::new(
            ErrorKind::Failed,
            format!("Windows would not end {}.", program.name),
        ))
    }
}

fn cache_dir(platform: &SystemPlatform) -> String {
    platform
        .data_dir
        .join("ps-cache")
        .to_string_lossy()
        .into_owned()
}

fn audio(platform: &SystemPlatform, args: &[&str]) -> Result<Volume, SystemError> {
    let cache = cache_dir(platform);
    let mut all = args.to_vec();
    all.extend(["-CacheDir", &cache]);
    let data = helper(&platform.data_dir, "audio", &all)?;
    match (data["percent"].as_f64(), data["muted"].as_bool()) {
        (Some(percent), Some(muted)) => Ok(Volume {
            percent: percent.round().clamp(0.0, 100.0) as u8,
            muted,
        }),
        _ => Err(SystemError::new(
            ErrorKind::Failed,
            "The audio helper returned an unexpected reply.",
        )),
    }
}

pub(crate) fn volume(platform: &SystemPlatform) -> Result<Volume, SystemError> {
    audio(platform, &["-Action", "get"])
}

pub(crate) fn set_volume(platform: &SystemPlatform, percent: u8) -> Result<Volume, SystemError> {
    audio(
        platform,
        &["-Action", "set", "-Percent", &percent.to_string()],
    )
}

pub(crate) fn adjust_volume(platform: &SystemPlatform, delta: i16) -> Result<Volume, SystemError> {
    audio(
        platform,
        &["-Action", "adjust", "-Delta", &delta.to_string()],
    )
}

pub(crate) fn set_muted(platform: &SystemPlatform, muted: bool) -> Result<Volume, SystemError> {
    audio(
        platform,
        &["-Action", if muted { "mute" } else { "unmute" }],
    )
}

fn level(data: &Value) -> Option<u8> {
    if data["supported"] != true {
        return None;
    }
    data["percent"]
        .as_f64()
        .map(|percent| percent.round().clamp(0.0, 100.0) as u8)
}

pub(crate) fn brightness(platform: &SystemPlatform) -> Result<Option<u8>, SystemError> {
    match helper(&platform.data_dir, "brightness", &["-Action", "get"]) {
        Ok(data) => Ok(level(&data)),
        Err(error) if error.kind == ErrorKind::Unsupported => Ok(None),
        Err(error) => Err(error),
    }
}

pub(crate) fn set_brightness(platform: &SystemPlatform, percent: u8) -> Result<u8, SystemError> {
    let data = helper(
        &platform.data_dir,
        "brightness",
        &["-Action", "set", "-Percent", &percent.to_string()],
    )?;
    level(&data)
        .ok_or_else(|| crate::unsupported("This display does not support brightness control."))
}

pub(crate) fn battery(_: &SystemPlatform) -> Result<Battery, SystemError> {
    let mut status = SYSTEM_POWER_STATUS::default();
    // SAFETY: the call writes into the structure that it is given.
    if unsafe { GetSystemPowerStatus(&mut status) } == 0 {
        return Err(SystemError::new(
            ErrorKind::Failed,
            "Windows did not say how the battery is.",
        ));
    }
    // BatteryFlag 128: no system battery; 8: charging.
    let has_battery = status.BatteryFlag != 255 && status.BatteryFlag & 128 == 0;
    let on_ac = status.ACLineStatus == 1;
    Ok(Battery {
        has_battery,
        percent: (has_battery && status.BatteryLifePercent <= 100)
            .then_some(status.BatteryLifePercent),
        charging: has_battery && status.BatteryFlag & 8 != 0,
        on_ac: !has_battery || on_ac,
        minutes_remaining: (has_battery && !on_ac && status.BatteryLifeTime != u32::MAX)
            .then_some(status.BatteryLifeTime / 60)
            .filter(|&minutes| minutes > 0),
    })
}

pub(crate) fn lock() -> Result<(), SystemError> {
    // SAFETY: the call takes no arguments.
    if unsafe { LockWorkStation() } == 0 {
        return Err(SystemError::new(
            ErrorKind::Failed,
            "Windows did not lock the screen.",
        ));
    }
    Ok(())
}
