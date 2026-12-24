//! Dictation in the app: the controller of beekeeper-core, the pill's window, its shortcut and Esc, and typing through
//! beekeeper-platform.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use beekeeper_core::bar::Rect;
use beekeeper_core::dictation::controller::{
    Alarm, Cancel, Dictation, Ports, Source, Target, Typed,
};
use beekeeper_core::dictation::{PILL_SIZE, pill_bounds};
use beekeeper_core::hotkeys::Accelerator;
use beekeeper_core::security::own_page;
use beekeeper_platform::typing::TypingSystem;
use beekeeper_platform::{SystemPlatform, copy_text};
use serde_json::{Value, json};
use tauri::webview::NewWindowResponse;
use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};

use crate::desk::Desk;
use crate::microphone;
use crate::shell::{self, ASSISTANT, Shell};
use crate::speech;

pub const PILL: &str = "dictation";
/// How long the pill's page may take to come up.
const READY_WAIT: Duration = Duration::from_secs(10);
/// A hidden pill is closed after this long.
const IDLE_CLOSE: Duration = Duration::from_secs(120);
const ESCAPE: &str = "Escape";

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

pub struct AppPorts {
    app: AppHandle,
    /// Asked which window has the keyboard, also while the other types.
    looker: Mutex<Option<Box<dyn TypingSystem>>>,
    typist: Mutex<Option<Box<dyn TypingSystem>>>,
    ready: (Mutex<bool>, Condvar),
    escape: AtomicBool,
    /// The wake word waits while a dictation has the microphone.
    paused: AtomicBool,
    /// Counts the showings of the pill, so that an idle one is closed only if none came since.
    shows: AtomicU64,
    started: Instant,
}

/// The app's one dictation, managed by Tauri.
pub struct State(Arc<Dictation<AppPorts>>);

pub fn state(app: &AppHandle) -> State {
    let platform = app.state::<SystemPlatform>();
    State(Arc::new(Dictation::new(AppPorts {
        app: app.clone(),
        looker: Mutex::new(platform.typing_system()),
        typist: Mutex::new(platform.typing_system()),
        ready: (Mutex::new(false), Condvar::new()),
        escape: AtomicBool::new(false),
        paused: AtomicBool::new(false),
        shows: AtomicU64::new(0),
        started: Instant::now(),
    })))
}

impl State {
    /// Whether a dictation has the microphone.
    pub fn paused(&self) -> bool {
        self.0.ports().paused.load(Ordering::Acquire)
    }
}

/// Runs off the main thread: starting waits for the pill's page, which needs that thread.
fn off_main(app: &AppHandle, work: impl FnOnce(&Dictation<AppPorts>) + Send + 'static) {
    let dictation = Arc::clone(&app.state::<State>().0);
    let spawned = thread::Builder::new()
        .name("dictation".into())
        .spawn(move || work(&dictation));
    if let Err(error) = spawned {
        eprintln!("Dictation could not run: {error}");
    }
}

pub fn toggle(app: &AppHandle, source: Source) {
    off_main(app, move |dictation| dictation.toggle(source));
}

pub fn cancel(app: &AppHandle, why: Cancel) {
    off_main(app, move |dictation| {
        dictation.cancel(why);
        // GU-01: closing the window is the sure way to let go of the microphone.
        if why == Cancel::MicOff {
            dictation.ports().destroy_pill();
        }
    });
}

pub fn abort(app: &AppHandle, reason: String) {
    off_main(app, move |dictation| dictation.abort(&reason));
}

/// `dictation:submit`, which waits for the words to be heard and typed: call it off the main thread.
pub fn submit(app: &AppHandle, samples: &[f32]) -> Value {
    app.state::<State>().0.submit(samples)
}

/// `dictation:ready`: the pill's page listens.
pub fn ready(app: &AppHandle) {
    let ports = app.state::<State>();
    let (flag, waiting) = &ports.0.ports().ready;
    *lock(flag) = true;
    waiting.notify_all();
}

/// The dictation shortcut of the settings, as the system registers it.
pub fn shortcut(settings: &Value) -> Option<Shortcut> {
    Accelerator::parse(settings["hotkeys"]["dictation"].as_str()?)?
        .for_system()
        .parse()
        .ok()
}

pub fn is_escape(shortcut: &Shortcut) -> bool {
    ESCAPE
        .parse::<Shortcut>()
        .is_ok_and(|escape| escape == *shortcut)
}

fn create(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    // What is sent to it waits until its page listens.
    shell::forget_page(app, PILL);
    let window =
        WebviewWindowBuilder::new(app, PILL, WebviewUrl::App("dictation/index.html".into()))
            .title("Beekeeper Dictation")
            .inner_size(PILL_SIZE.0, PILL_SIZE.1)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .always_on_top(true)
            .skip_taskbar(true)
            // GTK sizes a fixed window from its content, which is taller than the pill. It has no frame to drag.
            .resizable(!cfg!(any(windows, target_os = "macos")))
            .maximizable(false)
            .minimizable(false)
            .focusable(false)
            .focused(false)
            .visible(false)
            .initialization_script(shell::init_script(PILL))
            .on_navigation(|url| own_page(url.scheme(), url.host_str(), cfg!(windows)))
            .on_new_window(|_, _| NewWindowResponse::Deny)
            .on_permission_request(|webview, kind| {
                microphone::permission(webview.app_handle(), kind)
            })
            .build()?;
    #[cfg(windows)]
    beekeeper_platform::borderless(window.hwnd()?.0 as isize);
    microphone::prepare(&window);
    Ok(window)
}

/// At the bottom of the screen that the pointer is on, as the bar appears.
fn place(app: &AppHandle, window: &WebviewWindow) -> tauri::Result<()> {
    let cursor = app.cursor_position()?;
    let Some(monitor) = app
        .monitor_from_point(cursor.x, cursor.y)?
        .or(app.primary_monitor()?)
    else {
        return Ok(());
    };
    let work = monitor.work_area();
    let bounds = pill_bounds(
        Rect {
            x: f64::from(work.position.x),
            y: f64::from(work.position.y),
            width: f64::from(work.size.width),
            height: f64::from(work.size.height),
        },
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

impl Ports for AppPorts {
    fn settings(&self) -> Value {
        self.app.state::<Shell>().settings()
    }

    fn foreground(&self) -> Option<Target> {
        lock(&self.looker).as_mut()?.front()
    }

    fn can_type(&self) -> bool {
        lock(&self.looker).is_some()
    }

    fn is_own(&self, target: &Target, _source: Source) -> bool {
        target.pid == std::process::id()
    }

    fn blocks_input(&self, target: &Target) -> bool {
        lock(&self.looker)
            .as_mut()
            .is_some_and(|looker| looker.blocks_input(target))
    }

    fn release_own_focus(&self) {
        shell::hide_now(&self.app);
    }

    fn sleep(&self, ms: u64) {
        thread::sleep(Duration::from_millis(ms));
    }

    fn stop_assistant_listening(&self) {
        shell::send(
            &self.app,
            ASSISTANT,
            "assistant:stopListening",
            json!({ "submit": false }),
        );
    }

    fn pause_wake(&self, paused: bool) {
        self.paused.store(paused, Ordering::Release);
    }

    fn mic_active(&self, _active: bool) {}

    fn show_pill(&self, _target: Option<&Target>) -> bool {
        self.shows.fetch_add(1, Ordering::AcqRel);
        let window = match self.app.get_webview_window(PILL) {
            Some(window) => window,
            None => {
                *lock(&self.ready.0) = false;
                match create(&self.app) {
                    Ok(window) => window,
                    Err(error) => {
                        eprintln!("The dictation pill could not be made: {error}");
                        return false;
                    }
                }
            }
        };
        let (flag, waiting) = &self.ready;
        let (ready, _) = waiting
            .wait_timeout_while(lock(flag), READY_WAIT, |ready| !*ready)
            .unwrap_or_else(PoisonError::into_inner);
        if !*ready {
            return false;
        }
        drop(ready);
        if let Err(error) = place(&self.app, &window).and_then(|()| window.show()) {
            eprintln!("The dictation pill could not be shown: {error}");
            return false;
        }
        true
    }

    fn look(&self) -> Value {
        let look = shell::appearance(&self.app);
        let hotkey = self.settings()["hotkeys"]["dictation"]
            .as_str()
            .and_then(Accelerator::parse)
            .filter(|accelerator| {
                self.app
                    .global_shortcut()
                    .is_registered(accelerator.for_system().as_str())
            })
            .map(|accelerator| accelerator.shown());
        json!({ "theme": look["theme"], "accent": look["accent"], "appearanceSeq": look["seq"],
            "hotkey": hotkey })
    }

    fn pill_start(&self, payload: Value) {
        shell::send(&self.app, PILL, "dictation:start", payload);
    }

    fn pill_stop(&self, submit: bool) {
        shell::send(
            &self.app,
            PILL,
            "dictation:stop",
            json!({ "submit": submit }),
        );
    }

    fn pill_status(&self, status: Value) {
        shell::send(&self.app, PILL, "dictation:status", status);
    }

    fn hide_pill(&self) {
        if let Some(window) = self.app.get_webview_window(PILL)
            && let Err(error) = window.hide()
        {
            eprintln!("The dictation pill could not be hidden: {error}");
        }
        // One that stays unused is closed: its page costs memory.
        let shows = self.shows.load(Ordering::Acquire);
        let app = self.app.clone();
        let spawned = thread::Builder::new()
            .name("dictation-idle".into())
            .spawn(move || {
                thread::sleep(IDLE_CLOSE);
                let state = app.state::<State>();
                let ports = state.0.ports();
                if ports.shows.load(Ordering::Acquire) == shows {
                    ports.destroy_pill();
                }
            });
        if let Err(error) = spawned {
            eprintln!("The dictation pill stays open: {error}");
        }
    }

    fn destroy_pill(&self) {
        *lock(&self.ready.0) = false;
        shell::forget_page(&self.app, PILL);
        if let Some(window) = self.app.get_webview_window(PILL)
            && let Err(error) = window.destroy()
        {
            eprintln!("The dictation pill could not be closed: {error}");
        }
    }

    fn escape(&self, armed: bool) {
        if self.escape.swap(armed, Ordering::AcqRel) == armed {
            return;
        }
        let shortcuts = self.app.global_shortcut();
        let done = if armed {
            shortcuts.register(ESCAPE)
        } else {
            shortcuts.unregister(ESCAPE)
        };
        if let Err(error) = done {
            eprintln!("Esc is not the dictation's: {error}");
        }
    }

    fn stop_running(&self) {
        self.app.state::<Desk>().stop();
    }

    fn transcribe(&self, samples: &[f32], language: &str) -> Result<String, String> {
        let heard = speech::transcribe(&self.app, samples, Some(language))?;
        Ok(heard["text"].as_str().unwrap_or_default().to_string())
    }

    fn type_text(
        &self,
        _target: &Target,
        text: &str,
        // Pasting would replace what is on the clipboard: it is typed for now.
        _paste: bool,
        go_on: &dyn Fn() -> bool,
    ) -> Typed {
        let typed = lock(&self.typist)
            .as_mut()
            .map_or(0, |typist| typist.type_text(text, go_on));
        if typed >= text.chars().count() {
            Typed::All
        } else {
            Typed::Stopped(typed)
        }
    }

    fn copy(&self, text: &str) -> bool {
        copy_text(text)
    }

    fn alarm(&self, ms: u64, alarm: Alarm) {
        let app = self.app.clone();
        let spawned = thread::Builder::new()
            .name("dictation-alarm".into())
            .spawn(move || {
                thread::sleep(Duration::from_millis(ms));
                app.state::<State>().0.expired(alarm);
            });
        if let Err(error) = spawned {
            eprintln!("Dictation cannot keep time: {error}");
        }
    }

    fn now(&self) -> u64 {
        u64::try_from(self.started.elapsed().as_millis()).unwrap_or(u64::MAX)
    }
}
