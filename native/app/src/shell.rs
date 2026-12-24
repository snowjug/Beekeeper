//! The app around the pages: the assistant's window, the shortcut, the tray and what is said to the pages.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use beekeeper_core::actions::Platform;
use beekeeper_core::bar::{
    Bar, HIDE_FALLBACK_MS, HideReason, Rect, accent_hex, assistant_bounds, numbered, pick_screen,
    theme,
};
use beekeeper_core::dictation::controller::{Cancel, Source};
use beekeeper_core::hotkeys::{SHORTCUTS, shortcut_of, takes_screenshot};
use beekeeper_core::security::own_page;
use beekeeper_core::{commands, ipc, settings};
use beekeeper_platform::SystemPlatform;
use beekeeper_platform::documents;
use serde_json::{Value, json};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::NewWindowResponse;
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Theme, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, Window, WindowEvent,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

use crate::desk::{self, Desk};
use crate::dictation;
use crate::glow;
use crate::microphone;
use crate::speech::Speech;
use crate::studio::{self, STUDIO, Studio};
use crate::wake::Wake;
use crate::watch;

pub const ASSISTANT: &str = "assistant";

/// A page that has said it listens gets events at once; until then they wait for it.
#[derive(Default)]
struct Page {
    ready: bool,
    waiting: Vec<(String, Value)>,
}

pub struct Shell {
    started: Instant,
    bar: Mutex<Bar>,
    settings: Mutex<Value>,
    pages: Mutex<HashMap<String, Page>>,
    /// Goes up at each change of the look, so that a page never paints an older one over it.
    looks: AtomicU64,
    /// The bar is off the screen for a picture: losing the keys does not close it.
    aside: AtomicBool,
}

/// A lock that a panic elsewhere cannot make unusable.
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// The Electron app's data folder: the Rust app starts with what the user chose and downloaded there.
fn electron_data() -> Option<PathBuf> {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let folder = if cfg!(windows) {
        std::env::var_os("APPDATA").map(PathBuf::from)
    } else if cfg!(target_os = "macos") {
        home.map(|h| h.join("Library").join("Application Support"))
    } else {
        std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .or_else(|| home.map(|h| h.join(".config")))
    };
    folder.map(|f| f.join("Beekeeper"))
}

/// The Electron app's settings file.
fn settings_file() -> Option<PathBuf> {
    electron_data().map(|folder| folder.join("settings.json"))
}

fn read_settings() -> Value {
    let read = match settings_file() {
        Some(file) => documents::settings(&file).unwrap_or_else(settings::locked),
        None => settings::read_stored(None),
    };
    settings::for_native(read)
}

impl Shell {
    pub fn new() -> Self {
        Shell {
            started: Instant::now(),
            bar: Mutex::new(Bar::default()),
            settings: Mutex::new(read_settings()),
            pages: Mutex::new(HashMap::new()),
            looks: AtomicU64::new(1),
            aside: AtomicBool::new(false),
        }
    }

    fn now(&self) -> u64 {
        u64::try_from(self.started.elapsed().as_millis()).unwrap_or(u64::MAX)
    }

    pub fn settings(&self) -> Value {
        lock(&self.settings).clone()
    }

    pub fn read_only(&self) -> bool {
        lock(&self.settings)["guardian"]["readOnly"] == true
    }

    fn replace_settings(&self, settings: Value) -> Value {
        std::mem::replace(&mut *lock(&self.settings), settings)
    }

    pub fn set_pinned(&self, pinned: bool) {
        lock(&self.bar).set_pinned(pinned);
    }
}

/// The window's script before its page: the role, the events it may receive, and `window.beekeeper`.
pub fn init_script(role: &str) -> String {
    let events = json!(ipc::events_of(role));
    format!(
        "window.__BEEKEEPER__ = {{ role: {}, events: {events} }};\n{}",
        json!(role),
        include_str!("../../ui/bridge.js")
    )
}

/// Sends an event to a window, or keeps it until its page listens.
pub fn send(app: &AppHandle, label: &str, channel: &str, payload: Value) {
    if !ipc::can_receive(label, channel) {
        return;
    }
    let shell = app.state::<Shell>();
    {
        let mut pages = lock(&shell.pages);
        let page = pages.entry(label.to_string()).or_default();
        if !page.ready {
            page.waiting.push((channel.to_string(), payload));
            return;
        }
    }
    if let Err(error) = app.emit_to(label, channel, payload) {
        eprintln!("Could not tell {label} of {channel}: {error}");
    }
}

pub fn page_ready(app: &AppHandle, label: &str) {
    let shell = app.state::<Shell>();
    let waiting = {
        let mut pages = lock(&shell.pages);
        let page = pages.entry(label.to_string()).or_default();
        page.ready = true;
        std::mem::take(&mut page.waiting)
    };
    for (channel, payload) in waiting {
        send(app, label, &channel, payload);
    }
}

fn assistant(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(ASSISTANT)
}

/// A window that is made or loaded anew: what is sent to it waits for its page again.
pub fn forget_page(app: &AppHandle, label: &str) {
    lock(&app.state::<Shell>().pages).remove(label);
}

fn create_assistant(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let window = WebviewWindowBuilder::new(
        app,
        ASSISTANT,
        WebviewUrl::App("assistant/index.html".into()),
    )
    .title("Beekeeper")
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .maximizable(false)
    .minimizable(false)
    .visible(false)
    .focused(false)
    .initialization_script(init_script(ASSISTANT))
    // The bar has no frame and stays on top: it shows the app's own pages only, and opens no window.
    .on_navigation(|url| own_page(url.scheme(), url.host_str(), cfg!(windows)))
    .on_new_window(|_, _| NewWindowResponse::Deny)
    .on_permission_request(|webview, kind| microphone::permission(webview.app_handle(), kind))
    .build()?;
    // Else Windows 11 draws a box around the see-through window.
    #[cfg(windows)]
    beekeeper_platform::borderless(window.hwnd()?.0 as isize);
    microphone::prepare(&window);
    Ok(window)
}

/// GU-01: a page that records keeps its stream whatever it is told, so it is hidden and loaded anew, which ends it.
fn revoke_microphone(app: &AppHandle) {
    hide(app, HideReason::Api);
    hide_window(app);
    forget_page(app, ASSISTANT);
    if let Some(window) = assistant(app)
        && let Err(error) = window.reload()
    {
        eprintln!("The page that may record could not be loaded anew: {error}");
    }
}

/// Puts the window on the screen that the pointer is on, or nearest to it.
fn place(app: &AppHandle, window: &WebviewWindow) -> tauri::Result<()> {
    let cursor = app.cursor_position()?;
    let monitors = app.available_monitors()?;
    let rect = |x: i32, y: i32, width: u32, height: u32| Rect {
        x: f64::from(x),
        y: f64::from(y),
        width: f64::from(width),
        height: f64::from(height),
    };
    let screens: Vec<Rect> = monitors
        .iter()
        .map(|m| {
            let (position, size) = (m.position(), m.size());
            rect(position.x, position.y, size.width, size.height)
        })
        .collect();
    let Some(at) = pick_screen(&screens, cursor.x, cursor.y) else {
        return Ok(());
    };
    let (monitor, screen) = (&monitors[at], screens[at]);
    let work = monitor.work_area();
    let bounds = assistant_bounds(
        screen,
        rect(
            work.position.x,
            work.position.y,
            work.size.width,
            work.size.height,
        ),
        monitor.scale_factor(),
    );
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let (position, size) = (
        PhysicalPosition::new(bounds.x as i32, bounds.y as i32),
        PhysicalSize::new(bounds.width as u32, bounds.height as u32),
    );
    // Twice: a move to a screen of another scaling takes two passes on Windows.
    for _ in 0..2 {
        window.set_position(position)?;
        window.set_size(size)?;
    }
    Ok(())
}

/// Runs on the main thread, where every show and hide runs, so that none comes between another's check and its act.
pub fn on_main(app: &AppHandle, act: impl FnOnce(&AppHandle) + Send + 'static) {
    let handle = app.clone();
    if let Err(error) = app.run_on_main_thread(move || act(&handle)) {
        eprintln!("Beekeeper is closing: {error}");
    }
}

pub fn show(app: &AppHandle, source: &str) {
    let Some(window) = assistant(app) else {
        return;
    };
    let shell = app.state::<Shell>();
    // "This window" is the one that has the keys before the bar takes them.
    if !visible(app) {
        app.state::<SystemPlatform>().note_front();
    }
    if let Err(error) = place(app, &window) {
        eprintln!("The bar could not be placed: {error}");
    }
    lock(&shell.bar).show(shell.now());
    if let Err(error) = window.show().and_then(|()| window.set_focus()) {
        eprintln!("The bar could not be shown: {error}");
    }
    // A pack that was installed while Beekeeper runs is heard of before the page listens.
    if let Some(state) = app.state::<Speech>().news_for(ASSISTANT) {
        send(app, ASSISTANT, "speech:state", state);
    }
    // The shortcut, the tray and the wake word open it to be spoken to, where there is a model to hear with.
    let listen = matches!(source, "hotkey" | "tray" | "wake") && app.state::<Speech>().hears();
    send(
        app,
        ASSISTANT,
        "assistant:show",
        json!({ "listen": listen, "source": source }),
    );
    if glow::demo() {
        glow::set(app, true);
    }
}

pub fn hide(app: &AppHandle, reason: HideReason) {
    let shell = app.state::<Shell>();
    let Some(turn) = lock(&shell.bar).hide() else {
        return;
    };
    send(
        app,
        ASSISTANT,
        "assistant:hide",
        json!({ "reason": reason.name() }),
    );
    // A glow never outlives the bar that listens.
    glow::set(app, false);
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(HIDE_FALLBACK_MS));
        on_main(&app, move |app| {
            if lock(&app.state::<Shell>().bar).still_hides(turn) {
                hide_window(app);
            }
        });
    });
}

/// Takes the bar off the screen at once, so that another window can have the keyboard.
pub fn hide_now(app: &AppHandle) {
    if visible(app) {
        hide(app, HideReason::Api);
        hide_window(app);
    }
}

fn hide_window(app: &AppHandle) {
    if let Some(window) = assistant(app)
        && let Err(error) = window.hide()
    {
        eprintln!("The bar could not be hidden: {error}");
    }
}

/// The page has left: the window goes, unless the bar was shown again.
pub fn finish_hide(app: &AppHandle) {
    if !lock(&app.state::<Shell>().bar).visible() {
        hide_window(app);
    }
}

pub fn toggle(app: &AppHandle, source: &str) {
    if visible(app) {
        hide(app, HideReason::Hotkey);
    } else {
        show(app, source);
    }
}

/// Whether the bar is up.
pub fn visible(app: &AppHandle) -> bool {
    lock(&app.state::<Shell>().bar).visible()
}

/// What the bar is painted with (`Appearance`).
pub fn appearance(app: &AppHandle) -> Value {
    let shell = app.state::<Shell>();
    let (seq, mut look) = numbered(&shell.looks, || {
        let general = shell.settings()["general"].clone();
        let chosen = |name: &str| general[name].as_str().unwrap_or_default();
        let dark = assistant(app).is_some_and(|window| matches!(window.theme(), Ok(Theme::Dark)));
        json!({
            "theme": theme(chosen("theme"), dark),
            "accent": accent_hex(chosen("accent"), chosen("accentCustom")),
        })
    });
    look["seq"] = seq.into();
    look
}

/// The pages paint the look of now.
fn repaint(app: &AppHandle) {
    app.state::<Shell>().looks.fetch_add(1, Ordering::SeqCst);
    send(app, ASSISTANT, "theme:changed", appearance(app));
    if app.get_webview_window(STUDIO).is_some() {
        send(app, STUDIO, "theme:changed", appearance(app));
    }
}

pub fn on_window_event(window: &Window, event: &WindowEvent) {
    if window.label() != ASSISTANT {
        return;
    }
    if matches!(event, WindowEvent::ThemeChanged(_)) {
        repaint(window.app_handle());
    }
    if matches!(event, WindowEvent::Focused(false)) {
        let app = window.app_handle();
        let shell = app.state::<Shell>();
        let hides = !shell.aside.load(Ordering::SeqCst) && lock(&shell.bar).blur_hides(shell.now());
        if hides {
            hide(app, HideReason::Blur);
        }
    }
}

/// Takes Beekeeper's own windows out of a picture of the screen; what it returns brings them back. Windows and macOS
/// can leave them out of the picture where they are; on X11 those that show are hidden a moment.
fn step_aside(app: &AppHandle) -> Box<dyn FnOnce()> {
    let shown: Vec<WebviewWindow> = app
        .webview_windows()
        .into_values()
        .filter(|window| window.is_visible().unwrap_or(false))
        .collect();
    if shown.is_empty() {
        return Box::new(|| {});
    }
    let in_place = cfg!(any(windows, target_os = "macos"));
    if !in_place {
        app.state::<Shell>().aside.store(true, Ordering::SeqCst);
    }
    for window in &shown {
        let gone = if in_place {
            window.set_content_protected(true)
        } else {
            window.hide()
        };
        if let Err(error) = gone {
            eprintln!("Beekeeper may be in the picture: {error}");
        }
    }
    // The screen is drawn without them a moment later.
    std::thread::sleep(Duration::from_millis(if in_place { 100 } else { 250 }));
    let app = app.clone();
    Box::new(move || {
        if in_place {
            for window in &shown {
                let _ = window.set_content_protected(false);
            }
            return;
        }
        on_main(&app, move |app| {
            for window in shown.iter().filter(|window| window.label() != ASSISTANT) {
                let _ = window.show();
            }
            // The bar comes back only if it was not closed meanwhile.
            if visible(app)
                && let Some(window) = assistant(app)
                && let Err(error) = window.show().and_then(|()| window.set_focus())
            {
                eprintln!("The bar could not be shown: {error}");
            }
            app.state::<Shell>().aside.store(false, Ordering::SeqCst);
        });
    })
}

pub fn shortcuts() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app, pressed, event| {
            if event.state() != ShortcutState::Pressed {
                return;
            }
            let settings = app.state::<Shell>().settings();
            let is_pressed = |accelerator: &str| {
                accelerator
                    .parse::<Shortcut>()
                    .is_ok_and(|shortcut| shortcut == *pressed)
            };
            // Esc is registered only while a dictation can be cancelled.
            if dictation::is_escape(pressed) {
                dictation::cancel(app, Cancel::Escape);
            } else if dictation::shortcut(&settings).as_ref() == Some(pressed) {
                dictation::toggle(app, Source::Hotkey);
            } else if takes_screenshot(&settings, is_pressed) {
                capture(app);
            } else {
                on_main(app, |app| toggle(app, "hotkey"));
            }
        })
        .build()
}

/// The capture shortcut and the tray's "Capture screen": Capture Studio's "New capture", without the bar.
fn capture(app: &AppHandle) {
    let app = app.clone();
    // Off the main thread: taking the picture waits for it to move the windows out of the way.
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(why) = studio::answer(&app, "capture:start", &Value::Null) {
            desk::notify(&app, "Screenshot not taken", &why);
        }
    });
}

fn register_shortcut(app: &AppHandle) {
    let settings = app.state::<Shell>().settings();
    for name in SHORTCUTS {
        let Some(accelerator) = shortcut_of(&settings, name) else {
            let chosen = settings["hotkeys"][name].as_str().unwrap_or_default();
            eprintln!("The {name} shortcut is not one that can be registered: {chosen}");
            continue;
        };
        if let Err(error) = app
            .global_shortcut()
            .register(accelerator.for_system().as_str())
        {
            eprintln!("The {name} shortcut could not be registered: {error}");
        }
    }
}

/// Lets go of the shortcuts of these settings.
fn unregister_shortcuts(app: &AppHandle, settings: &Value) {
    for name in SHORTCUTS {
        if let Some(accelerator) = shortcut_of(settings, name)
            && app
                .global_shortcut()
                .is_registered(accelerator.for_system().as_str())
            && let Err(error) = app
                .global_shortcut()
                .unregister(accelerator.for_system().as_str())
        {
            eprintln!("The old {name} shortcut could not be let go: {error}");
        }
    }
}

fn create_tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open", true, None::<&str>)?;
    let screenshot = MenuItem::with_id(app, "capture", "Capture screen", true, None::<&str>)?;
    let dictate = MenuItem::with_id(app, "dictate", "Start dictation", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &open,
            &screenshot,
            &dictate,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;
    let mut tray = TrayIconBuilder::new()
        .tooltip("Beekeeper")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => toggle(app, "tray"),
            "capture" => capture(app),
            "dictate" => dictation::toggle(app, Source::Tray),
            "quit" => desk::quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                toggle(tray.app_handle(), "tray");
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

/// Settings that changed take effect at once: the shortcut, the wake word and what the pages are shown.
pub fn apply_settings(app: &AppHandle, settings: Value) {
    let settings = settings::for_native(settings);
    let old = app.state::<Shell>().replace_settings(settings.clone());
    if old == settings {
        return;
    }
    let changed = |name: &str| old["hotkeys"][name] != settings["hotkeys"][name];
    if SHORTCUTS.iter().any(|name| changed(name)) {
        unregister_shortcuts(app, &old);
        register_shortcut(app);
    }
    app.state::<Wake>().apply(app, &settings);
    if old["voice"]["microphoneAllowed"] != false && settings["voice"]["microphoneAllowed"] == false
    {
        revoke_microphone(app);
        dictation::cancel(app, Cancel::MicOff);
    }
    let look = |settings: &Value| {
        ["theme", "accent", "accentCustom"].map(|name| settings["general"][name].clone())
    };
    if look(&old) != look(&settings) {
        repaint(app);
    }
    let view = settings::view_for(ASSISTANT, &settings, |_| false);
    send(app, ASSISTANT, "settings:changed", view);
    if app.get_webview_window(STUDIO).is_some() {
        let view = settings::view_for(STUDIO, &settings, |_| false);
        send(app, STUDIO, "settings:changed", view);
    }
}

pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    let data = app.path().app_data_dir()?;
    let (desk, wake_clock) = Desk::open(&data, electron_data().as_deref());
    let pictures = app
        .path()
        .picture_dir()
        .or_else(|_| app.path().home_dir().map(|home| home.join("Pictures")))
        .map(|folder| folder.join("Beekeeper"))
        .ok();
    app.manage(SystemPlatform::new(data, pictures));
    app.manage(desk);
    app.manage(Studio::default());
    app.manage(Wake::new(electron_data()));
    app.manage(Speech::open(electron_data().as_deref()));
    app.manage(dictation::state(app));
    let dictating = app.clone();
    app.state::<SystemPlatform>()
        .dictate_with(move || dictation::toggle(&dictating, Source::Voice));
    create_assistant(app)?;
    if let Err(error) = glow::create(app) {
        eprintln!("There is no listening glow: {error}");
    }
    let windows = app.clone();
    app.state::<SystemPlatform>()
        .step_aside_for_pictures(move || step_aside(&windows));
    let preview = app.clone();
    app.state::<SystemPlatform>()
        .preview_with(move |picture, path| studio::taken(&preview, picture, path));
    let notices = app.clone();
    app.state::<SystemPlatform>()
        .notify_with(move |title, body| desk::notify(&notices, title, body));
    register_shortcut(app);
    create_tray(app)?;
    desk::run_clock(app.clone(), wake_clock);
    let platform = app.clone();
    let warm_up = std::thread::Builder::new()
        .name("warm-up".into())
        .spawn(move || {
            commands::warm_up();
            // The list of apps takes Windows a second or two.
            let _ = platform.state::<SystemPlatform>().installed_apps();
        });
    if let Err(error) = warm_up {
        eprintln!("The first request may be slow: {error}");
    }
    app.state::<Wake>()
        .apply(app, &app.state::<Shell>().settings());
    if let Some(file) = settings_file() {
        watch::run(app.clone(), file);
    }
    Ok(())
}
