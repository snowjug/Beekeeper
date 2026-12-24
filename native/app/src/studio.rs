//! Capture Studio's window: the Electron app's page over the screen that was taken, with the picture in memory.

use std::sync::{Condvar, Mutex, MutexGuard, Once, OnceLock, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use beekeeper_core::actions::{Picture, Ticket};
use beekeeper_core::bar::{HideReason, Rect, pick_screen};
use beekeeper_core::scroll::engine::ScrollEnd;
use beekeeper_core::scroll::service::{Outcome, Shown, Target, capture};
use beekeeper_core::security::own_page;
use beekeeper_core::studio::{Dismiss, Session, Taken, hand_over, keep_long, new_capture, result};
use beekeeper_platform::{SystemPlatform, picture_of, stopping};
use chrono::{Local, Utc};
use serde_json::{Value, json};
use tauri::webview::NewWindowResponse;
use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

use crate::desk::{self, Desk};
use crate::shell::{self, Shell};

pub const STUDIO: &str = "studio";

/// The work area that the Studio covers, and that screen's scaling.
#[derive(Clone, Copy)]
struct Area {
    position: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
    scale: f64,
}

struct Open {
    session: Session,
    area: Area,
}

/// The window under the picture, which "Scroll capture" scrolls.
fn target_of(picture: &Picture) -> Option<&Target> {
    picture.shows.as_ref()?.target.as_ref()
}

#[derive(Default)]
pub struct Studio {
    open: Mutex<Option<Open>>,
    /// Closes an idle preview; `dismissal_changed` wakes its clock, which the first preview starts.
    dismiss: Mutex<Dismiss>,
    dismissal_changed: Condvar,
    clock: Once,
    started: OnceLock<Instant>,
}

impl Studio {
    fn lock(&self) -> MutexGuard<'_, Option<Open>> {
        self.open.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn dismiss(&self) -> MutexGuard<'_, Dismiss> {
        self.dismiss.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The milliseconds of the dismiss clock.
    fn now(&self) -> u64 {
        let started = self.started.get_or_init(Instant::now);
        u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX)
    }

    fn dismissal(&self, change: impl FnOnce(&mut Dismiss, u64)) {
        change(&mut self.dismiss(), self.now());
        self.dismissal_changed.notify_all();
    }
}

/// The preview does not close by itself while another capture runs.
struct Held(AppHandle);

impl Held {
    fn new(app: &AppHandle) -> Self {
        app.state::<Studio>().dismissal(|dismiss, _| dismiss.hold());
        Held(app.clone())
    }
}

impl Drop for Held {
    fn drop(&mut self) {
        self.0
            .state::<Studio>()
            .dismissal(|dismiss, now| dismiss.release(now));
    }
}

/// How long the page has to leave before an idle preview is closed anyway (`CLOSE_FALLBACK_MS`).
const CLOSE_FALLBACK: Duration = Duration::from_millis(500);

/// Starts the idle time of the preview that the page shows (`capture.dismissAfterSeconds`).
fn arm(app: &AppHandle) {
    let seconds = app.state::<Shell>().settings()["capture"]["dismissAfterSeconds"]
        .as_u64()
        .unwrap_or(0);
    let studio = app.state::<Studio>();
    studio.clock.call_once(|| {
        let app = app.clone();
        let clock = thread::Builder::new()
            .name("studio-dismiss".into())
            .spawn(move || run_dismissal(&app));
        if let Err(error) = clock {
            eprintln!("The preview will not close by itself: {error}");
        }
    });
    studio.dismissal(|dismiss, now| dismiss.arm(seconds, now));
}

/// Closes each preview whose idle time is over, until the app ends.
fn run_dismissal(app: &AppHandle) {
    let studio = app.state::<Studio>();
    let mut dismiss = studio.dismiss();
    loop {
        let now = studio.now();
        if dismiss.fire(now) {
            drop(dismiss);
            expire(app);
            dismiss = studio.dismiss();
            continue;
        }
        let changed = &studio.dismissal_changed;
        dismiss = match dismiss.wait(now) {
            Some(ms) => {
                changed
                    .wait_timeout(dismiss, Duration::from_millis(ms))
                    .unwrap_or_else(PoisonError::into_inner)
                    .0
            }
            None => changed
                .wait(dismiss)
                .unwrap_or_else(PoisonError::into_inner),
        };
    }
}

/// The idle preview leaves as it does on Esc; one whose page does not answer is closed anyway.
fn expire(app: &AppHandle) {
    let id = app
        .state::<Studio>()
        .lock()
        .as_ref()
        .map(|open| open.session.id.clone());
    let Some(id) = id else {
        return;
    };
    shell::send(app, STUDIO, "studio:cancel", json!({ "reason": "api" }));
    thread::sleep(CLOSE_FALLBACK);
    shell::on_main(app, move |app| {
        let studio = app.state::<Studio>();
        let mut open = studio.lock();
        if open.as_ref().is_some_and(|open| open.session.id == id) {
            close(app, &mut open);
        }
    });
}

/// Closes the open preview.
fn close(app: &AppHandle, open: &mut Option<Open>) {
    *open = None;
    app.state::<Studio>()
        .dismissal(|dismiss, _| dismiss.disarm());
    // A "New capture" that still runs does not bring it back.
    app.state::<SystemPlatform>().captures().close();
    if let Some(window) = app.get_webview_window(STUDIO)
        && let Err(error) = window.hide()
    {
        eprintln!("The preview could not be closed: {error}");
    }
}

/// A screenshot was taken and saved: it is copied and previewed as the settings say.
pub fn taken(app: &AppHandle, picture: &Picture, path: &str) {
    let platform = app.state::<SystemPlatform>();
    // A capture that was asked for since it was taken keeps the Studio.
    let Some(asked) = platform.captures().follow(picture.asked) else {
        return;
    };
    let ticket = app.state::<Desk>().stops.confirmed();
    let ended = || ticket.ended() || platform.captures().ended(asked);
    let settings = app.state::<Shell>().settings();
    shown(app, picture, Some(path.to_string()), &settings, &ended);
}

/// Copies a taken picture and opens Capture Studio with it as the settings say, unless it `ended` meanwhile.
fn shown(
    app: &AppHandle,
    picture: &Picture,
    saved: Option<String>,
    settings: &Value,
    ended: &dyn Fn() -> bool,
) {
    let shell = app.state::<Shell>();
    let platform = app.state::<SystemPlatform>();
    let read_only = || shell.read_only();
    if hand_over(settings, platform.inner(), picture, &read_only, ended)
        && let Err(error) = open(app, picture, saved, ended)
    {
        eprintln!("The preview could not be opened: {error}");
    }
}

fn open(
    app: &AppHandle,
    picture: &Picture,
    saved: Option<String>,
    ended: &dyn Fn() -> bool,
) -> tauri::Result<()> {
    let screen = picture.shows.as_ref().map(|shows| shows.screen);
    let Some(area) = area_for(app, screen)? else {
        return Ok(());
    };
    let session = Session::new(
        app.state::<Desk>().new_id(),
        picture.clone(),
        saved,
        Utc::now().timestamp_millis(),
    );
    let open = Open { session, area };
    let shown = describe(app, &open);
    {
        let studio = app.state::<Studio>();
        let mut current = studio.lock();
        // Closing takes this lock too: what ended meanwhile does not come back.
        if ended() {
            return Ok(());
        }
        *current = Some(open);
        studio.dismissal(|dismiss, _| dismiss.disarm());
    }
    // A page that is there listens; a new one asks for the session when it starts.
    if app.get_webview_window(STUDIO).is_some() {
        shell::send(app, STUDIO, "studio:session", shown);
    } else {
        create(app)?;
    }
    Ok(())
}

fn create(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let window =
        WebviewWindowBuilder::new(app, STUDIO, WebviewUrl::App("studio/index.html".into()))
            .title("Beekeeper Capture Studio")
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .maximizable(false)
            .minimizable(false)
            .visible(false)
            .initialization_script(shell::init_script(STUDIO))
            .on_navigation(|url| own_page(url.scheme(), url.host_str(), cfg!(windows)))
            .on_new_window(|_, _| NewWindowResponse::Deny)
            .build()?;
    #[cfg(windows)]
    beekeeper_platform::borderless(window.hwnd()?.0 as isize);
    Ok(window)
}

/// The work area of the screen that the picture is of, else of the one that the pointer is on.
fn area_for(
    app: &AppHandle,
    screen: Option<beekeeper_core::scroll::engine::Area>,
) -> tauri::Result<Option<Area>> {
    let monitors = app.available_monitors()?;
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
    let taken = screen.and_then(|screen| {
        let screen = Rect {
            x: f64::from(screen.x),
            y: f64::from(screen.y),
            width: f64::from(screen.width),
            height: f64::from(screen.height),
        };
        screens.iter().position(|each| *each == screen)
    });
    let at = match taken {
        Some(at) => Some(at),
        None => {
            let cursor = app.cursor_position()?;
            pick_screen(&screens, cursor.x, cursor.y)
        }
    };
    Ok(at.map(|at| {
        let work = monitors[at].work_area();
        Area {
            position: work.position,
            size: work.size,
            scale: monitors[at].scale_factor(),
        }
    }))
}

/// The page's `StudioSession`.
fn describe(app: &AppHandle, open: &Open) -> Value {
    let Open { session, area } = open;
    let look = shell::appearance(app);
    let capture = app.state::<Shell>().settings()["capture"].clone();
    let logical = |pixels: f64| (pixels / area.scale).round();
    json!({
        "id": session.id,
        "imageUrl": format!("data:image/png;base64,{}", STANDARD.encode(&session.picture.png)),
        "width": session.picture.width,
        "height": session.picture.height,
        "scaleFactor": area.scale,
        "savedPath": session.saved,
        "source": "voice",
        "createdAt": session.created_at,
        "display": { "id": 0, "bounds": {
            "x": logical(area.position.x.into()), "y": logical(area.position.y.into()),
            "width": logical(area.size.width.into()), "height": logical(area.size.height.into()),
        }},
        "aiAvailable": false,
        "glowFrame": capture["glowFrame"] != false,
        "dismissAfterSeconds": capture["dismissAfterSeconds"].as_u64().unwrap_or(0),
        "theme": look["theme"],
        "accent": look["accent"],
        "appearanceSeq": look["seq"],
        "scrollable": target_of(&session.picture).is_some(),
    })
}

/// The channels that only look at the session or move the window; None for any other.
pub fn quick(app: &AppHandle, channel: &str, input: &Value) -> Option<Value> {
    let studio = app.state::<Studio>();
    let mut open = studio.lock();
    let ours = open
        .as_ref()
        .is_some_and(|open| input["sessionId"] == open.session.id.as_str());
    Some(match channel {
        "studio:getSession" => open
            .as_ref()
            .map_or(Value::Null, |open| describe(app, open)),
        "studio:ready" => {
            if ours
                && let Some(open) = open.as_ref()
                && let Some(window) = app.get_webview_window(STUDIO)
            {
                if let Err(error) = show(&window, open.area) {
                    eprintln!("The preview could not be shown: {error}");
                }
                arm(app);
            }
            Value::Null
        }
        "studio:activity" => {
            studio.dismissal(|dismiss, now| dismiss.activity(input["busy"] == true, now));
            Value::Null
        }
        "studio:close" => {
            if ours {
                close(app, &mut open);
            }
            Value::Null
        }
        _ => return None,
    })
}

fn show(window: &WebviewWindow, area: Area) -> tauri::Result<()> {
    // Twice: a move to a screen of another scaling takes two passes on Windows.
    for _ in 0..2 {
        window.set_position(area.position)?;
        window.set_size(area.size)?;
    }
    window.show()?;
    window.set_focus()
}

/// The page's bytes of an edited picture.
fn edit(input: &Value) -> Option<Vec<u8>> {
    let bytes = input["png"].as_array()?;
    Some(
        bytes
            .iter()
            .map(|byte| byte.as_u64().and_then(|byte| u8::try_from(byte).ok()))
            .collect::<Option<Vec<u8>>>()
            .unwrap_or_default(),
    )
}

/// The buttons that read or write files and the clipboard.
pub fn answer(app: &AppHandle, channel: &str, input: &Value) -> Result<Value, String> {
    let platform = app.state::<SystemPlatform>();
    let not_yet = || result(false, "Not in this version yet.");
    Ok(match channel {
        "studio:openFolder" => json!(platform.open_pictures()),
        "studio:assist" => json!({
            "ok": false, "task": input["task"], "message": "Not in this version yet."
        }),
        "studio:copy" | "studio:save" | "studio:delete" | "studio:share" => {
            let studio = app.state::<Studio>();
            let mut open = studio.lock();
            let Some(open) = open
                .as_mut()
                .filter(|open| input["sessionId"] == open.session.id.as_str())
            else {
                return Ok(result(false, "That screenshot is closed."));
            };
            let edit = edit(input);
            let stem = Local::now()
                .format("Beekeeper %Y-%m-%d %H.%M.%S")
                .to_string();
            match channel {
                "studio:copy" => open.session.copy(edit.as_deref(), platform.inner()),
                "studio:save" if input["saveAs"] == true => not_yet(),
                "studio:save" => open.session.save(edit.as_deref(), &stem, platform.inner()),
                "studio:delete" => open.session.delete(platform.inner()),
                _ if input["target"] == "reveal" => {
                    open.session
                        .reveal(edit.as_deref(), &stem, platform.inner())
                }
                _ => not_yet(),
            }
        }
        "studio:scroll" => scroll(app, input),
        "studio:pin" | "studio:wallpaper" | "studio:copyText" | "studio:searchText" => not_yet(),
        "capture:start" => {
            take(app)?;
            Value::Null
        }
        _ => return Err(format!("Not in the Rust app yet: {channel}")),
    })
}

/// "Scroll capture": the window under the picture is scrolled and everything that came into view opens as one long
/// picture. The preview steps aside meanwhile, and comes back as it was when nothing could be taken.
fn scroll(app: &AppHandle, input: &Value) -> Value {
    let studio = app.state::<Studio>();
    let found = studio
        .lock()
        .as_ref()
        .filter(|open| input["sessionId"] == open.session.id.as_str())
        .map(|open| (open.session.picture.shows.clone(), open.area.scale));
    let Some((shows, scale)) = found else {
        return result(false, "That screenshot is closed.");
    };
    let Some(Shown {
        screen,
        target: Some(target),
    }) = shows
    else {
        return json!({ "ok": false });
    };
    let shell = app.state::<Shell>();
    if shell.read_only() {
        return result(false, "Read-only mode is on");
    }
    // A new capture, closing the Studio, Esc, "stop" or read-only mode ends it.
    let _held = Held::new(app);
    let platform = app.state::<SystemPlatform>();
    let asked = platform.captures().scroll();
    let ticket = app.state::<Desk>().stops.confirmed();
    let ended = {
        let app = app.clone();
        move || {
            let platform = app.state::<SystemPlatform>();
            ticket.ended()
                || platform.captures().ended(asked)
                || platform.captures().finishing(asked)
                || app.state::<Shell>().read_only()
        }
    };
    let window = app.get_webview_window(STUDIO);
    if let Some(window) = &window
        && let Err(error) = window.hide()
    {
        eprintln!("The preview may be in the picture: {error}");
    }
    shell::hide(app, HideReason::Api);
    let outcome = platform.scroll_system().map(|mut system| {
        let settings = || shell.settings();
        capture(system.as_mut(), &target, &settings, scale, &ended)
    });
    platform.captures().scrolled(asked);
    // Closed or replaced meanwhile: what was scrolled is not wanted any more.
    let replaced = || platform.captures().ended(asked);
    if replaced() {
        return json!({ "ok": false });
    }
    let message = match outcome {
        Ok(Outcome::Picture { frame, end }) => match picture_of(&frame) {
            Ok(mut picture) => {
                // It opens on the screen of the picture that was scrolled.
                picture.shows = Some(Shown {
                    screen,
                    target: None,
                });
                open_long(app, &picture, &shell.settings(), &replaced);
                let partial = matches!(
                    end,
                    ScrollEnd::Lost | ScrollEnd::Covered | ScrollEnd::Refused | ScrollEnd::Limit
                );
                return if partial {
                    result(true, "Not the whole page")
                } else {
                    json!({ "ok": true })
                };
            }
            Err(error) => {
                eprintln!("The long picture could not be made: {}", error.message);
                Some("Could not scroll")
            }
        },
        // Stopped before anything moved: the picture is back, and there is nothing to say.
        Ok(Outcome::Stopped) => None,
        Ok(Outcome::Nothing) => Some("Nothing to scroll"),
        Ok(Outcome::NotAllowed) => Some("Not allowed here"),
        Ok(Outcome::Unavailable) => Some("Could not scroll"),
        Err(error) => {
            eprintln!("Scroll capture: {}", error.message);
            Some("Could not scroll")
        }
    };
    if let Some(window) = &window
        && let Err(error) = window.show().and_then(|()| window.set_focus())
    {
        eprintln!("The preview could not be shown again: {error}");
    }
    message.map_or_else(|| json!({ "ok": false }), |message| result(false, message))
}

/// The long picture of a scroll capture, saved and copied as the settings say.
fn open_long(app: &AppHandle, picture: &Picture, settings: &Value, ended: &dyn Fn() -> bool) {
    let stem = Local::now()
        .format("Screenshot %Y-%m-%d %H-%M-%S")
        .to_string();
    let platform = app.state::<SystemPlatform>();
    let kept = keep_long(settings, platform.inner(), &stem, picture, &|| {
        app.state::<Shell>().read_only()
    });
    if kept.unsaved {
        desk::notify(app, "Screenshot not saved", "Use Save in the preview.");
    }
    if let Err(error) = open(app, picture, kept.saved, ended) {
        eprintln!("The preview could not be opened: {error}");
    }
}

/// "New capture": a screenshot of the screen under the pointer, saved and previewed as the settings say.
fn take(app: &AppHandle) -> Result<(), String> {
    let platform = app.state::<SystemPlatform>();
    if platform.captures().finish_scroll() {
        return Ok(());
    }
    let _held = Held::new(app);
    let asked = platform.captures().ask();
    let ticket: Ticket = app.state::<Desk>().stops.confirmed();
    // Esc, "stop", closing the Studio or a later capture ends it.
    let ended = {
        let app = app.clone();
        move || ticket.ended() || app.state::<SystemPlatform>().captures().ended(asked)
    };
    let shell = app.state::<Shell>();
    let settings = shell.settings();
    let stem = Local::now()
        .format("Screenshot %Y-%m-%d %H-%M-%S")
        .to_string();
    let taken = stopping(ended.clone(), || {
        new_capture(
            &settings,
            platform.inner(),
            &stem,
            &|| shell.read_only(),
            &ended,
        )
    })?;
    match taken {
        Taken::Picture(capture) => {
            if capture.unsaved {
                desk::notify(app, "Screenshot not saved", "Use Save in the preview.");
            }
            shown(app, &capture.picture, capture.saved, &settings, &ended);
        }
        Taken::Ended => {}
        Taken::LeftBehind(path) => desk::notify(app, "A screenshot was left behind", &path),
    }
    Ok(())
}
