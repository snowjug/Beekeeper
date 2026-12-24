use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use beekeeper_core::actions::{
    Battery, ErrorKind, MediaAction, MediaOutcome, Picture, PowerAction, SettingsPage, SystemError,
    Volume,
};
use beekeeper_core::apps::{AppKind, InstalledApp, windows_builtins};
use beekeeper_core::processes::RunningProcess;
use beekeeper_core::scroll::service::ScrollSystem;
use serde_json::Value;
use windows_sys::Win32::Foundation::{CloseHandle, HWND, LPARAM, POINT};
use windows_sys::Win32::Graphics::Dwm::{
    DWMWA_BORDER_COLOR, DWMWA_CLOAKED, DWMWA_COLOR_NONE, DWMWA_WINDOW_CORNER_PREFERENCE,
    DWMWCP_DONOTROUND, DwmGetWindowAttribute, DwmSetWindowAttribute,
};
use windows_sys::Win32::Graphics::Gdi::{
    BI_RGB, BITMAPINFO, BITMAPINFOHEADER, BitBlt, CAPTUREBLT, CreateCompatibleBitmap,
    CreateCompatibleDC, DIB_RGB_COLORS, DeleteDC, DeleteObject, GetDC, GetDIBits, GetMonitorInfoW,
    MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromPoint, ReleaseDC, SRCCOPY, SelectObject,
};
use windows_sys::Win32::System::Power::{
    GetSystemPowerStatus, SYSTEM_POWER_STATUS, SetSuspendState,
};
use windows_sys::Win32::System::Shutdown::LockWorkStation;
use windows_sys::Win32::System::Threading::{
    OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, SendInput,
    VK_MEDIA_NEXT_TRACK, VK_MEDIA_PREV_TRACK, VK_MEDIA_STOP,
};
use windows_sys::Win32::UI::Shell::{
    SHERB_NOCONFIRMATION, SHERB_NOPROGRESSUI, SHERB_NOSOUND, SHEmptyRecycleBinW, SHQUERYRBINFO,
    SHQueryRecycleBinW, ShellExecuteW,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    EnumChildWindows, EnumWindows, GW_OWNER, GWL_EXSTYLE, GetClassNameW, GetCursorPos,
    GetForegroundWindow, GetWindow, GetWindowLongW, GetWindowTextLengthW, GetWindowTextW,
    GetWindowThreadProcessId, IsIconic, IsWindow, IsWindowVisible, PostMessageW, SC_CLOSE,
    SW_RESTORE, SW_SHOWNORMAL, SetForegroundWindow, ShowWindow, WM_SYSCOMMAND,
};

use crate::process::{run, spawn, stopped};
use crate::typing::TypingSystem;
use crate::{
    Front, SystemPlatform, apps, parse, powershell, screen, shortcut, windows_scroll,
    windows_typing,
};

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

pub(crate) fn scroll_system() -> Result<Box<dyn ScrollSystem>, SystemError> {
    Ok(Box::new(windows_scroll::Desktop::new()))
}

pub(crate) fn typing_system() -> Option<Box<dyn TypingSystem>> {
    Some(Box::new(windows_typing::WindowsTyping))
}

pub(crate) fn open_url(url: &str) -> bool {
    shell_open(url, None)
}

/// Opens a file with its own app.
pub(crate) fn open_file(path: &Path) -> bool {
    path.to_str().is_some_and(|file| shell_open(file, None))
}

pub(crate) fn reveal(path: &Path) -> bool {
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    // Explorer reads "/select," and the quoted path as they are written.
    !stopped()
        && Command::new(PathBuf::from(root).join("explorer.exe"))
            .raw_arg(format!("/select,\"{}\"", path.display()))
            .spawn()
            .is_ok()
}

/// Opens `target` as a double-click does, a program in `directory` when one is given; false when Windows refused, and
/// for a stopped request.
fn shell_open(target: &str, directory: Option<&str>) -> bool {
    if stopped() {
        return false;
    }
    let (verb, file) = (wide("open"), wide(target));
    let directory = directory.map(wide);
    // SAFETY: the strings end with a zero and live through the call; the other arguments may be null.
    let shown = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            verb.as_ptr(),
            file.as_ptr(),
            std::ptr::null(),
            directory.as_ref().map_or(std::ptr::null(), |d| d.as_ptr()),
            SW_SHOWNORMAL,
        )
    };
    shown as usize > 32
}

/// The screen under the pointer.
pub(crate) fn capture() -> Result<Picture, SystemError> {
    // SAFETY: the pointers are to locals, and the handles made here are let go before it returns.
    let (width, height, pixels) = unsafe { screen_pixels() }.ok_or_else(screen::not_captured)?;
    screen::from_bgrx(width, height, &pixels)
}

/// The pixels of the screen under the pointer, four bytes each, blue first, the top row first.
unsafe fn screen_pixels() -> Option<(u32, u32, Vec<u8>)> {
    unsafe {
        let mut at = POINT { x: 0, y: 0 };
        if GetCursorPos(&mut at) == 0 {
            return None;
        }
        let mut monitor: MONITORINFO = std::mem::zeroed();
        monitor.cbSize = size_of::<MONITORINFO>() as u32;
        if GetMonitorInfoW(MonitorFromPoint(at, MONITOR_DEFAULTTONEAREST), &mut monitor) == 0 {
            return None;
        }
        let area = monitor.rcMonitor;
        let width = u32::try_from(area.right - area.left).ok()?;
        let height = u32::try_from(area.bottom - area.top).ok()?;
        let pixels = pixels_of(area.left, area.top, width, height)?;
        Some((width, height, pixels))
    }
}

/// The pixels of a part of the screen, four bytes each, blue first, the top row first.
pub(crate) fn pixels_of(left: i32, top: i32, width: u32, height: u32) -> Option<Vec<u8>> {
    let mut pixels = vec![0u8; usize::try_from(width.checked_mul(height)?).ok()? * 4];
    let (across, down) = (width as i32, height as i32);
    // SAFETY: the pointers are to locals, and the handles made here are let go before it returns.
    unsafe {
        let screen = GetDC(std::ptr::null_mut());
        let memory = CreateCompatibleDC(screen);
        let bitmap = CreateCompatibleBitmap(screen, across, down);
        let mut read = false;
        if !screen.is_null() && !memory.is_null() && !bitmap.is_null() {
            let before = SelectObject(memory, bitmap);
            let copied = BitBlt(
                memory,
                0,
                0,
                across,
                down,
                screen,
                left,
                top,
                SRCCOPY | CAPTUREBLT,
            ) != 0;
            // The bitmap's bits are read while no context holds it.
            SelectObject(memory, before);
            let mut layout: BITMAPINFO = std::mem::zeroed();
            layout.bmiHeader.biSize = size_of::<BITMAPINFOHEADER>() as u32;
            layout.bmiHeader.biWidth = across;
            // Negative: the top row first.
            layout.bmiHeader.biHeight = -down;
            layout.bmiHeader.biPlanes = 1;
            layout.bmiHeader.biBitCount = 32;
            layout.bmiHeader.biCompression = BI_RGB;
            let rows = pixels.as_mut_ptr().cast();
            read = copied
                && GetDIBits(screen, bitmap, 0, height, rows, &mut layout, DIB_RGB_COLORS) == down;
        }
        if !bitmap.is_null() {
            DeleteObject(bitmap);
        }
        if !memory.is_null() {
            DeleteDC(memory);
        }
        if !screen.is_null() {
            ReleaseDC(std::ptr::null_mut(), screen);
        }
        read.then_some(pixels)
    }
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

/// The built-ins and the Start menu's shortcuts, and apart from them the packaged apps, which may fail to list.
pub(crate) fn installed_apps(
    data_dir: &Path,
) -> (Vec<InstalledApp>, Result<Vec<InstalledApp>, SystemError>) {
    let builtins = windows_builtins()
        .into_iter()
        .filter(|builtin| !builtin.removable || locate(&builtin.target).is_some())
        .map(|builtin| InstalledApp::new(builtin.name, AppKind::Builtin, builtin.target));
    let roots: Vec<PathBuf> = ["APPDATA", "ProgramData"]
        .iter()
        .filter_map(|name| std::env::var_os(name).filter(|folder| !folder.is_empty()))
        .map(|folder| PathBuf::from(folder).join("Microsoft\\Windows\\Start Menu\\Programs"))
        .collect();
    let packaged = packaged_apps(data_dir);
    let others = builtins.chain(apps::shortcuts(&roots)).collect();
    (others, packaged)
}

/// Opens an app as a double click does (Explorer), which also opens packaged apps and the system's addresses.
pub(crate) fn launch(app: &InstalledApp) -> Result<(), SystemError> {
    let refused = || {
        SystemError::new(
            ErrorKind::Failed,
            format!("Windows could not start {}.", app.name),
        )
    };
    let file = match app.kind {
        AppKind::Shortcut => {
            shortcut::checked(app)?;
            app.target.clone()
        }
        AppKind::Packaged => format!("shell:AppsFolder\\{}", app.target),
        // "ms-settings:" and "shell:Downloads" are addresses; a program is opened by its whole path.
        AppKind::Builtin if app.target.contains(':') => app.target.clone(),
        AppKind::Builtin => {
            let program = locate(&app.target)
                .ok_or_else(|| {
                    SystemError::new(
                        ErrorKind::NotFound,
                        format!("{} is not where Windows keeps it.", app.name),
                    )
                })?
                .to_string_lossy()
                .into_owned();
            // In the user's folder, as from the Start menu: a shell would otherwise start in Beekeeper's.
            let home = std::env::var("USERPROFILE").ok();
            return if shell_open(&program, home.as_deref()) {
                Ok(())
            } else {
                Err(refused())
            };
        }
    };
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    let explorer = PathBuf::from(root).join("explorer.exe");
    // Explorer's exit code says nothing of whether the app started.
    if spawn(&explorer.to_string_lossy(), &[&file]) {
        Ok(())
    } else {
        Err(refused())
    }
}

/// Play and pause ask the media session (`media-session.ps1`), as their key only toggles; stop, next and previous are
/// the media keys, which go to the player that has the session.
pub(crate) fn control_media(
    platform: &SystemPlatform,
    action: MediaAction,
) -> Result<MediaOutcome, SystemError> {
    let key = match action {
        MediaAction::Play | MediaAction::Pause => {
            let wanted = if action == MediaAction::Play {
                "play"
            } else {
                "pause"
            };
            let data = helper(&platform.data_dir, "media-session", &["-Action", wanted])?;
            return Ok(if data["done"] == true {
                MediaOutcome::Done
            } else if data["reason"] == "none" {
                MediaOutcome::Nothing
            } else {
                MediaOutcome::Refused
            });
        }
        MediaAction::Stop => VK_MEDIA_STOP,
        MediaAction::Next => VK_MEDIA_NEXT_TRACK,
        MediaAction::Previous => VK_MEDIA_PREV_TRACK,
    };
    let event = |flags| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: key,
                wScan: 0,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };
    let events = [
        event(KEYEVENTF_EXTENDEDKEY),
        event(KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP),
    ];
    let size = size_of::<INPUT>() as i32;
    // SAFETY: two events of this size.
    let sent = unsafe { SendInput(2, events.as_ptr(), size) };
    if sent == 2 {
        return Ok(MediaOutcome::Done);
    }
    // A key that went down is let go of, so that no key is left pressed.
    if sent == 1 {
        // SAFETY: one event of this size.
        unsafe { SendInput(1, &events[1], size) };
    }
    Err(SystemError::new(
        ErrorKind::Failed,
        "Windows did not take the key.",
    ))
}

fn owner_pid(window: HWND) -> u32 {
    let mut pid = 0;
    // SAFETY: a window handle (a gone one gives 0) and a place for the id.
    unsafe { GetWindowThreadProcessId(window, &mut pid) };
    pid
}

/// The name of a process's program, without ".exe".
pub(crate) fn process_name(pid: u32) -> Option<String> {
    // SAFETY: asks only for what any user may know of a process.
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if process.is_null() {
        return None;
    }
    let mut path = [0u16; 1024];
    let mut length = path.len() as u32;
    // SAFETY: the buffer and its length; the handle is open.
    let read = unsafe { QueryFullProcessImageNameW(process, 0, path.as_mut_ptr(), &mut length) };
    // SAFETY: opened above, closed once.
    unsafe { CloseHandle(process) };
    if read == 0 {
        return None;
    }
    let path = String::from_utf16_lossy(path.get(..length as usize)?);
    Some(Path::new(&path).file_stem()?.to_string_lossy().into_owned())
}

/// The window that has the keys, unless it is ours, the desktop or the taskbar.
pub(crate) fn front_window() -> Option<Front> {
    // SAFETY: no arguments.
    let window = unsafe { GetForegroundWindow() };
    if window.is_null() {
        return None;
    }
    let pid = owner_pid(window);
    if pid == 0 || pid == std::process::id() {
        return None;
    }
    let mut class = [0u16; 64];
    // SAFETY: the buffer and its length.
    let length = unsafe { GetClassNameW(window, class.as_mut_ptr(), class.len() as i32) };
    let class = String::from_utf16_lossy(class.get(..usize::try_from(length).ok()?)?);
    if [
        "Progman",
        "WorkerW",
        "Shell_TrayWnd",
        "Shell_SecondaryTrayWnd",
    ]
    .contains(&class.as_str())
    {
        return None;
    }
    Some(Front {
        id: window as u64,
        pid,
        name: process_name(pid).unwrap_or_else(|| "it".to_string()),
    })
}

/// Posts the window what its close button posts.
pub(crate) fn close_front(front: &Front) -> Result<(), SystemError> {
    let window = front.id as usize as HWND;
    // SAFETY: a handle that may be gone, which these answer.
    if unsafe { IsWindow(window) } == 0 || owner_pid(window) != front.pid {
        return Err(SystemError::new(
            ErrorKind::NotFound,
            "That window is gone.",
        ));
    }
    // SAFETY: a message without pointers.
    if unsafe { PostMessageW(window, WM_SYSCOMMAND, SC_CLOSE as usize, 0) } == 0 {
        return Err(SystemError::new(
            ErrorKind::Failed,
            "Windows did not allow it.",
        ));
    }
    Ok(())
}

struct WindowOf {
    pid: u32,
    window: HWND,
}

pub(crate) fn class_name(window: HWND) -> String {
    let mut class = [0u16; 64];
    // SAFETY: the buffer and its length.
    let length = unsafe { GetClassNameW(window, class.as_mut_ptr(), class.len() as i32) };
    String::from_utf16_lossy(&class[..usize::try_from(length).unwrap_or(0).min(class.len())])
}

pub(crate) fn window_text(window: HWND) -> String {
    let mut text = [0u16; 512];
    // SAFETY: the buffer and its length.
    let length = unsafe { GetWindowTextW(window, text.as_mut_ptr(), text.len() as i32) };
    String::from_utf16_lossy(&text[..usize::try_from(length).unwrap_or(0).min(text.len())])
}

/// A window's title as the rules for apps read it, and whether it may not have been read in full: one that fills the
/// buffer, or is not well-formed.
pub(crate) fn window_title(window: HWND) -> (String, bool) {
    let mut text = vec![0u16; 4096];
    // SAFETY: the buffer and its length.
    let length = unsafe { GetWindowTextW(window, text.as_mut_ptr(), text.len() as i32) };
    let length = usize::try_from(length).unwrap_or(0).min(text.len());
    let title = String::from_utf16_lossy(&text[..length]);
    let cut = length + 1 >= text.len() || title.contains('\u{FFFD}');
    (title, cut)
}

/// The window of a UWP app inside its frame, or a top-level one of the frame's title while it is minimized.
struct CoreOf {
    frame_pid: u32,
    title: Option<String>,
    pid: u32,
}

unsafe extern "system" fn core_of(window: HWND, search: LPARAM) -> i32 {
    // SAFETY: `search` is the `CoreOf` that `app_pid` passes, which outlives the enumeration.
    let search = unsafe { &mut *(search as *mut CoreOf) };
    if class_name(window) == "Windows.UI.Core.CoreWindow"
        && search
            .title
            .as_ref()
            .is_none_or(|title| *title == window_text(window))
    {
        let pid = owner_pid(window);
        if pid != search.frame_pid {
            search.pid = pid;
            return 0;
        }
    }
    1
}

/// The program of a window as the list of windows names it (`ProcessIdOf` in `_windows.ps1`): the frame of a UWP app
/// belongs to ApplicationFrameHost, and the window inside it to the app.
pub(crate) fn app_pid(window: HWND) -> u32 {
    let frame_pid = owner_pid(window);
    if class_name(window) != "ApplicationFrameWindow" {
        return frame_pid;
    }
    let mut core = CoreOf {
        frame_pid,
        title: None,
        pid: frame_pid,
    };
    // SAFETY: the callback reads and writes `core` only during this call.
    unsafe { EnumChildWindows(window, Some(core_of), &mut core as *mut CoreOf as LPARAM) };
    if core.pid == frame_pid {
        core.title = Some(window_text(window));
        // SAFETY: as above.
        unsafe { EnumWindows(Some(core_of), &mut core as *mut CoreOf as LPARAM) };
    }
    core.pid
}

/// What `parse::is_app_window` reads of a window.
fn looks(window: HWND) -> parse::WindowLooks {
    let mut cloaked = 0u32;
    // SAFETY: the handle may be gone, which these answer; the value is written into the four bytes given.
    unsafe {
        let asked =
            DwmGetWindowAttribute(window, DWMWA_CLOAKED as u32, (&raw mut cloaked).cast(), 4);
        parse::WindowLooks {
            visible: IsWindowVisible(window) != 0,
            owned: !GetWindow(window, GW_OWNER).is_null(),
            ex_style: GetWindowLongW(window, GWL_EXSTYLE) as u32,
            cloaked: if asked >= 0 { cloaked } else { 0 },
            titled: GetWindowTextLengthW(window) > 0,
        }
    }
}

/// Stops at the first window of the program that a user sees (a minimized one too), as the list of windows has them.
unsafe extern "system" fn window_of(window: HWND, search: LPARAM) -> i32 {
    // SAFETY: `search` is the `WindowOf` that `activate` passes, which outlives the enumeration.
    let search = unsafe { &mut *(search as *mut WindowOf) };
    if parse::is_app_window(looks(window)) && app_pid(window) == search.pid {
        search.window = window;
        return 0;
    }
    1
}

pub(crate) fn activate(_: &SystemPlatform, program: &RunningProcess) -> Result<(), SystemError> {
    let mut search = WindowOf {
        pid: program.pid,
        window: std::ptr::null_mut(),
    };
    // SAFETY: the callback reads and writes `search` only during this call.
    unsafe { EnumWindows(Some(window_of), &mut search as *mut WindowOf as LPARAM) };
    if search.window.is_null() {
        return Err(SystemError::new(
            ErrorKind::NotFound,
            "That window is gone.",
        ));
    }
    // SAFETY: a window handle, which these answer even when it is gone. The bar has the keys, so it may give them away.
    let front = unsafe {
        if IsIconic(search.window) != 0 {
            ShowWindow(search.window, SW_RESTORE);
        }
        SetForegroundWindow(search.window)
    };
    if front == 0 {
        return Err(SystemError::new(
            ErrorKind::Failed,
            "Windows did not allow it.",
        ));
    }
    Ok(())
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

pub(crate) fn set_dark_mode(
    platform: &SystemPlatform,
    dark: Option<bool>,
) -> Result<bool, SystemError> {
    let mode = match dark {
        Some(true) => "dark",
        Some(false) => "light",
        None => "toggle",
    };
    let data = helper(&platform.data_dir, "theme", &["-Mode", mode])?;
    match data["mode"].as_str() {
        Some("dark") => Ok(true),
        Some("light") => Ok(false),
        _ => Err(SystemError::new(
            ErrorKind::Failed,
            "The theme helper returned an unexpected reply.",
        )),
    }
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
    parse::windows_battery(
        status.BatteryFlag,
        status.ACLineStatus,
        status.BatteryLifePercent,
        status.BatteryLifeTime,
    )
    .ok_or_else(|| SystemError::new(ErrorKind::Failed, "Windows did not say how the battery is."))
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

fn failed(message: &str) -> SystemError {
    SystemError::new(ErrorKind::Failed, message)
}

pub(crate) fn empty_bin() -> Result<(), SystemError> {
    if stopped() {
        return Err(failed("Stopped."));
    }
    // SAFETY: the structure says its size, and is written by the call.
    let (asked, items) = unsafe {
        let mut info: SHQUERYRBINFO = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<SHQUERYRBINFO>() as u32;
        let asked = SHQueryRecycleBinW(std::ptr::null(), &mut info);
        (asked, info.i64NumItems)
    };
    // Emptying an empty bin fails.
    if asked >= 0 && items == 0 {
        return Ok(());
    }
    let flags = SHERB_NOCONFIRMATION | SHERB_NOPROGRESSUI | SHERB_NOSOUND;
    // SAFETY: no window and no drive: every bin of the user.
    if unsafe { SHEmptyRecycleBinW(std::ptr::null_mut(), std::ptr::null(), flags) } < 0 {
        return Err(failed("Windows could not empty it."));
    }
    Ok(())
}

pub(crate) fn power(action: PowerAction) -> Result<(), SystemError> {
    let switch = match action {
        PowerAction::Shutdown => "/s",
        PowerAction::Restart => "/r",
        PowerAction::Sleep => {
            if stopped() {
                return Err(failed("Stopped."));
            }
            // Returns once the PC woke up again. SAFETY: no pointers.
            return if unsafe { SetSuspendState(false, false, false) } {
                Ok(())
            } else {
                Err(failed("Windows did not go to sleep."))
            };
        }
    };
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    let shutdown = PathBuf::from(root).join("System32\\shutdown.exe");
    let ran = run(&shutdown.to_string_lossy(), &[switch, "/t", "0"], TIMEOUT)?;
    if ran.success {
        Ok(())
    } else {
        Err(failed("Windows refused."))
    }
}

pub(crate) fn open_settings_page(page: SettingsPage) -> Result<(), SystemError> {
    let address = match page {
        SettingsPage::Wifi => "ms-settings:network-wifi",
        SettingsPage::Bluetooth => "ms-settings:bluetooth",
        SettingsPage::Display => "ms-settings:display",
        SettingsPage::Sound => "ms-settings:sound",
    };
    launch(&InstalledApp::new("Settings", AppKind::Builtin, address))
}
