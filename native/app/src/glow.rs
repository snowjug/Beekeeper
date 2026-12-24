//! The listening glow: a see-through window over the bar's screen (the pointer's while the bar is away) that clicks
//! pass through, showing the app's edge-glow page. Showing it never takes the keyboard: the bar hides when it loses it.

use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use beekeeper_core::bar::{Rect, pick_screen};
use beekeeper_core::security::own_page;
use serde_json::json;
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, Monitor, Theme, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::shell::{self, Shell};

const GLOW: &str = "edgeGlow";

/// The page's fade (edge-glow/glow.css: 300 ms) and a little more: the window goes once the light has faded out.
const FADE: Duration = Duration::from_millis(360);

/// Whether the glow is on, and how often it was turned: a fade that a newer turn overtook hides nothing.
#[derive(Default)]
struct Glow(Mutex<(bool, u64)>);

impl Glow {
    fn lock(&self) -> std::sync::MutexGuard<'_, (bool, u64)> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Makes the window, hidden. Where a see-through window would be black, or cannot be put over a screen, there is none.
pub fn create(app: &AppHandle) -> tauri::Result<()> {
    app.manage(Glow::default());
    if !system::can_glow() {
        return Ok(());
    }
    let url = WebviewUrl::App("edge-glow/index.html".into());
    let window = WebviewWindowBuilder::new(app, GLOW, url)
        .title("Beekeeper glow")
        .decorations(false)
        .transparent(true)
        // Windows: no GDI surface at all, so the transparent part has nothing that could be painted over the screen.
        .no_redirection_bitmap(true)
        .shadow(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .focusable(false)
        .focused(false)
        .visible(false)
        .initialization_script(shell::init_script(GLOW))
        .on_navigation(|url| own_page(url.scheme(), url.host_str(), cfg!(windows)))
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .build()?;
    system::prepare(&window)
}

/// Turns the glow on over the bar's screen (the pointer's while the bar is away), or off.
pub fn set(app: &AppHandle, active: bool) {
    let Some(window) = app.get_webview_window(GLOW) else {
        return;
    };
    let turn = {
        let state = app.state::<Glow>();
        let mut glow = state.lock();
        if !active && !glow.0 {
            return;
        }
        *glow = (active, glow.1 + 1);
        glow.1
    };
    if active && let Err(error) = cover(app, &window).and_then(|()| system::show(&window)) {
        eprintln!("The glow could not be shown: {error}");
    }
    let state = json!({ "active": active, "theme": theme(app, &window) });
    shell::send(app, GLOW, "glow:state", state);
    if !active {
        let app = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(FADE);
            shell::on_main(&app, move |app| finish_fade(app, turn));
        });
    }
}

/// The Rust app does not listen yet (PARITY.md, step 4), so nothing asks for the glow. A debug build shows it with the
/// bar when BEEKEEPER_GLOW_DEMO is set, to look at it and to photograph it.
pub fn demo() -> bool {
    cfg!(debug_assertions) && std::env::var_os("BEEKEEPER_GLOW_DEMO").is_some()
}

fn finish_fade(app: &AppHandle, turn: u64) {
    let still_off = *app.state::<Glow>().lock() == (false, turn);
    if still_off
        && let Some(window) = app.get_webview_window(GLOW)
        && let Err(error) = system::hide(&window)
    {
        eprintln!("The glow could not be hidden: {error}");
    }
}

/// Over the whole of the screen that the bar is on (a follow-up may listen while the pointer works on another one), or,
/// with the bar away, of the screen that the pointer is on or nearest to.
fn cover(app: &AppHandle, window: &WebviewWindow) -> tauri::Result<()> {
    let Some(monitor) = screen(app)? else {
        return Ok(());
    };
    let (position, size) = (*monitor.position(), *monitor.size());
    // Twice: a move to a screen of another scaling takes two passes on Windows.
    for _ in 0..2 {
        window.set_position(position)?;
        window.set_size(size)?;
    }
    Ok(())
}

fn screen(app: &AppHandle) -> tauri::Result<Option<Monitor>> {
    if let Some(bar) = app.get_webview_window(shell::ASSISTANT)
        && bar.is_visible()?
        && let Some(monitor) = bar.current_monitor()?
    {
        return Ok(Some(monitor));
    }
    let cursor = app.cursor_position()?;
    let mut monitors = app.available_monitors()?;
    let screens: Vec<Rect> = monitors
        .iter()
        .map(|monitor| {
            let (position, size) = (monitor.position(), monitor.size());
            Rect {
                x: f64::from(position.x),
                y: f64::from(position.y),
                width: f64::from(size.width),
                height: f64::from(size.height),
            }
        })
        .collect();
    Ok(pick_screen(&screens, cursor.x, cursor.y).map(|at| monitors.swap_remove(at)))
}

fn theme(app: &AppHandle, window: &WebviewWindow) -> &'static str {
    match app.state::<Shell>().settings()["general"]["theme"].as_str() {
        Some("light") => "light",
        Some("dark") => "dark",
        _ if matches!(window.theme(), Ok(Theme::Dark)) => "dark",
        _ => "light",
    }
}

/// Tauri's `show` would activate the window on Windows, so it is shown and hidden by hand: every setting of the window is
/// made while it is hidden, as a later one would hide it again (tao applies them all with its own idea of visibility).
#[cfg(windows)]
mod system {
    use tauri::WebviewWindow;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        HWND_TOPMOST, LWA_ALPHA, SW_HIDE, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW,
        SetLayeredWindowAttributes, SetWindowPos, ShowWindow,
    };

    pub fn can_glow() -> bool {
        true
    }

    pub fn prepare(window: &WebviewWindow) -> tauri::Result<()> {
        window.set_ignore_cursor_events(true)?;
        let hwnd = window.hwnd()?.0;
        // Else Windows 11 draws a box around the see-through window.
        beekeeper_platform::borderless(hwnd as isize);
        // A window that clicks pass through is layered, and a layered window is drawn only once its alpha is set. 255 adds no
        // opacity of its own: what the page leaves transparent stays so (and there is no surface under it, see `create`).
        // SAFETY: the handle of this window.
        unsafe { SetLayeredWindowAttributes(hwnd, 0, 255, LWA_ALPHA) };
        Ok(())
    }

    /// On the screen without the keyboard, above the other windows that stay on top (the taskbar too).
    pub fn show(window: &WebviewWindow) -> tauri::Result<()> {
        let flags = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW;
        // SAFETY: the handle of this window.
        unsafe { SetWindowPos(window.hwnd()?.0, HWND_TOPMOST, 0, 0, 0, 0, flags) };
        Ok(())
    }

    pub fn hide(window: &WebviewWindow) -> tauri::Result<()> {
        // SAFETY: the handle of this window.
        unsafe { ShowWindow(window.hwnd()?.0, SW_HIDE) };
        Ok(())
    }
}

#[cfg(target_os = "macos")]
mod system {
    use objc2::msg_send;
    use objc2::runtime::AnyObject;
    use tauri::WebviewWindow;

    /// NSStatusWindowLevel: above the menu bar, so that the light goes round the whole screen.
    const LEVEL: isize = 25;

    pub fn can_glow() -> bool {
        true
    }

    pub fn prepare(window: &WebviewWindow) -> tauri::Result<()> {
        window.set_ignore_cursor_events(true)?;
        let ns_window = window.ns_window()?.cast::<AnyObject>();
        // SAFETY: the NSWindow of this window, on the main thread; `setLevel:` takes an NSInteger.
        unsafe {
            let () = msg_send![ns_window, setLevel: LEVEL];
        }
        Ok(())
    }

    // The window cannot become the key window (not focusable), so ordering it front takes nothing.
    pub fn show(window: &WebviewWindow) -> tauri::Result<()> {
        window.show()
    }

    pub fn hide(window: &WebviewWindow) -> tauri::Result<()> {
        window.hide()
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod system {
    use gtk::prelude::*;
    use tauri::WebviewWindow;

    /// Without a compositor a see-through window is black, and a Wayland window cannot be put over a screen.
    pub fn can_glow() -> bool {
        gtk::gdk::Screen::default().is_some_and(|screen| {
            screen.is_composited() && !screen.display().type_().name().contains("Wayland")
        })
    }

    pub fn prepare(window: &WebviewWindow) -> tauri::Result<()> {
        let gtk_window = window.gtk_window()?;
        // tao needs the window's GDK window to let clicks through, which a window that was never shown has not.
        gtk_window.realize();
        gtk_window.set_focus_on_map(false);
        window.set_ignore_cursor_events(true)
    }

    pub fn show(window: &WebviewWindow) -> tauri::Result<()> {
        window.show()
    }

    pub fn hide(window: &WebviewWindow) -> tauri::Result<()> {
        window.hide()
    }
}
