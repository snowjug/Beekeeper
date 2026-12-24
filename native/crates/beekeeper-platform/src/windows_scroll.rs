//! Scroll capture on Windows (`src/main/studio/scroll/mouse.ts` and the window probe): the windows of the screen under
//! the pointer, the mouse wheel through `SendInput`, the keys and buttons through `GetAsyncKeyState`, and pictures of a
//! part of the screen.

use std::collections::HashSet;
use std::thread;
use std::time::Duration;

use beekeeper_core::scroll::engine::{Area, Point};
use beekeeper_core::scroll::service::{Screen, ScrollSystem};
use beekeeper_core::scroll::stitch::Frame;
use beekeeper_core::scroll::target::ScreenWindow;
use windows_sys::Win32::Foundation::{HWND, LPARAM, POINT, RECT};
use windows_sys::Win32::Graphics::Dwm::{
    DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS, DwmGetWindowAttribute,
};
use windows_sys::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromPoint,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_WHEEL, MOUSEINPUT, SendInput,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GWL_EXSTYLE, GetCursorPos, GetForegroundWindow, GetWindowLongPtrW, GetWindowRect,
    IsIconic, IsWindowVisible, SW_RESTORE, SetCursorPos, SetForegroundWindow, ShowWindow,
    WS_EX_TOPMOST, WS_EX_TRANSPARENT,
};

use crate::windows::{app_pid, class_name, pixels_of, process_name, window_title};

const WHEEL_DELTA: f64 = 120.0;
/// The virtual keys: the mouse buttons and every key of the keyboard.
const LAST_KEY: i32 = 0xff;
/// `GetAsyncKeyState`: down now; pressed since it was last asked.
const DOWN: u16 = 0x8000;
const SINCE: u16 = 0x0001;

/// The windows of the desktop that show no folder.
const SHELL_CLASSES: [&str; 4] = [
    "Progman",
    "WorkerW",
    "Shell_TrayWnd",
    "Shell_SecondaryTrayWnd",
];

pub(crate) struct Desktop {
    /// The keys down when the capture was asked for, which count once they were let go.
    held: HashSet<i32>,
}

fn key_state(key: i32) -> u16 {
    // SAFETY: no pointers.
    unsafe { GetAsyncKeyState(key) as u16 }
}

impl Desktop {
    pub(crate) fn new() -> Desktop {
        // Every key is read, so that what was pressed before is forgotten for all of them.
        let held = (1..LAST_KEY)
            .filter(|&key| key_state(key) & DOWN != 0)
            .collect();
        Desktop { held }
    }
}

unsafe extern "system" fn collect(window: HWND, list: LPARAM) -> i32 {
    // SAFETY: `list` is the vector that `top_windows` passes, which outlives the enumeration.
    let list = unsafe { &mut *(list as *mut Vec<HWND>) };
    list.push(window);
    1
}

/// Every top window, the topmost first.
fn top_windows() -> Vec<HWND> {
    let mut list: Vec<HWND> = Vec::new();
    // SAFETY: the callback writes into `list` only during this call.
    unsafe { EnumWindows(Some(collect), &mut list as *mut Vec<HWND> as LPARAM) };
    list
}

/// What a window shows of itself, without its shadow.
fn frame_of(window: HWND) -> Option<Area> {
    let mut rect = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    // SAFETY: the structure is as long as is said; a window that is gone is refused.
    let found = unsafe {
        DwmGetWindowAttribute(
            window,
            DWMWA_EXTENDED_FRAME_BOUNDS as u32,
            (&raw mut rect).cast(),
            size_of::<RECT>() as u32,
        ) == 0
            || GetWindowRect(window, &mut rect) != 0
    };
    found.then(|| Area {
        x: rect.left,
        y: rect.top,
        width: rect.right - rect.left,
        height: rect.bottom - rect.top,
    })
}

/// Whether Windows keeps it off the screen (another virtual desktop, a suspended app).
fn cloaked(window: HWND) -> bool {
    let mut cloaked = 0u32;
    // SAFETY: the value is four bytes long.
    let read = unsafe {
        DwmGetWindowAttribute(window, DWMWA_CLOAKED as u32, (&raw mut cloaked).cast(), 4)
    };
    read == 0 && cloaked != 0
}

fn screen_window(window: HWND) -> Option<ScreenWindow> {
    // SAFETY: no pointers; a window that is gone is refused.
    if unsafe { IsWindowVisible(window) == 0 || IsIconic(window) != 0 } || cloaked(window) {
        return None;
    }
    let bounds = frame_of(window)?;
    if bounds.width <= 0 || bounds.height <= 0 {
        return None;
    }
    // SAFETY: as above.
    let style = unsafe { GetWindowLongPtrW(window, GWL_EXSTYLE) } as u32;
    let pid = app_pid(window);
    let app = process_name(pid).unwrap_or_default();
    let class = class_name(window);
    // Explorer also runs the desktop and the taskbar, which show no folder.
    let shell = SHELL_CLASSES.contains(&class.as_str())
        || (app.eq_ignore_ascii_case("explorer")
            && class != "CabinetWClass"
            && class != "ExploreWClass");
    let (title, title_cut) = window_title(window);
    Some(ScreenWindow {
        id: window as u64,
        pid,
        app,
        title,
        title_cut,
        bounds,
        own: pid == std::process::id(),
        click_through: style & WS_EX_TRANSPARENT != 0,
        topmost: style & WS_EX_TOPMOST != 0,
        shell,
    })
}

fn pointer() -> Option<Point> {
    let mut at = POINT { x: 0, y: 0 };
    // SAFETY: the pointer is to a local.
    (unsafe { GetCursorPos(&mut at) } != 0).then_some(Point { x: at.x, y: at.y })
}

/// The screen under the pointer: the whole of it, and the part that is free of the taskbar.
fn areas() -> Option<(Area, Area)> {
    let at = pointer()?;
    let area = |rect: RECT| Area {
        x: rect.left,
        y: rect.top,
        width: rect.right - rect.left,
        height: rect.bottom - rect.top,
    };
    // SAFETY: the structure says its size, and is written by the call.
    unsafe {
        let mut monitor: MONITORINFO = std::mem::zeroed();
        monitor.cbSize = size_of::<MONITORINFO>() as u32;
        let at = POINT { x: at.x, y: at.y };
        if GetMonitorInfoW(MonitorFromPoint(at, MONITOR_DEFAULTTONEAREST), &mut monitor) == 0 {
            return None;
        }
        Some((area(monitor.rcMonitor), area(monitor.rcWork)))
    }
}

impl ScrollSystem for Desktop {
    fn screen(&mut self) -> Result<Screen, String> {
        // SAFETY: no arguments.
        let front = unsafe { GetForegroundWindow() };
        let (monitor, work) = areas().ok_or("The screen could not be read.")?;
        Ok(Screen {
            monitor,
            work,
            windows: top_windows()
                .into_iter()
                .filter_map(screen_window)
                .collect(),
            front: (!front.is_null()).then_some(front as u64),
        })
    }

    fn activate(&mut self, id: u64) -> bool {
        let window = id as usize as HWND;
        // SAFETY: a handle that may be gone, which these answer. The preview had the keys, so it may give them away.
        unsafe {
            if IsIconic(window) != 0 {
                ShowWindow(window, SW_RESTORE);
            }
            SetForegroundWindow(window);
            GetForegroundWindow() == window
        }
    }

    fn grab(&mut self, area: Area) -> Result<Frame, String> {
        let failed = || "The screen could not be captured.".to_string();
        let width = u32::try_from(area.width).map_err(|_| failed())?;
        let height = u32::try_from(area.height).map_err(|_| failed())?;
        let mut data = pixels_of(area.x, area.y, width, height).ok_or_else(failed)?;
        // GDI leaves the fourth byte empty.
        for pixel in data.as_chunks_mut::<4>().0 {
            pixel[3] = 255;
        }
        Ok(Frame {
            width: width as usize,
            height: height as usize,
            data,
        })
    }

    fn cursor(&mut self) -> Option<Point> {
        pointer()
    }

    fn move_cursor(&mut self, point: Point) {
        // SAFETY: no pointers.
        unsafe { SetCursorPos(point.x, point.y) };
    }

    fn pressed(&mut self) -> bool {
        let mut any = false;
        for key in 1..LAST_KEY {
            let state = key_state(key);
            if self.held.contains(&key) {
                // Let go, or pressed again since it was asked last: from then on it counts.
                if state & DOWN == 0 || state & SINCE != 0 {
                    self.held.remove(&key);
                }
                any |= state & SINCE != 0;
            } else if state & (DOWN | SINCE) != 0 {
                any = true;
            }
        }
        any
    }

    fn wheel(&mut self, notches: f64) -> bool {
        // One input per notch: some programs count a message, not how far it says the wheel went.
        let whole = notches.abs().trunc() as usize;
        let part = ((notches.abs().fract()) * WHEEL_DELTA).round() as i32;
        let deltas =
            std::iter::repeat_n(WHEEL_DELTA as i32, whole).chain((part > 0).then_some(part));
        let inputs: Vec<INPUT> = deltas
            .map(|delta| INPUT {
                r#type: INPUT_MOUSE,
                Anonymous: INPUT_0 {
                    mi: MOUSEINPUT {
                        dx: 0,
                        dy: 0,
                        mouseData: (delta * if notches > 0.0 { 1 } else { -1 }) as u32,
                        dwFlags: MOUSEEVENTF_WHEEL,
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            })
            .collect();
        let count = inputs.len() as u32;
        // SAFETY: `count` inputs of the size given.
        count == 0
            || unsafe { SendInput(count, inputs.as_ptr(), size_of::<INPUT>() as i32) } == count
    }

    fn sleep(&mut self, ms: u64) {
        thread::sleep(Duration::from_millis(ms));
    }
}
