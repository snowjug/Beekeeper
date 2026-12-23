//! Capture Studio's window: the Electron app's page over the screen that was taken, with the picture in memory.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use beekeeper_core::actions::{Picture, Platform, Ticket};
use beekeeper_core::bar::{Rect, pick_screen};
use beekeeper_core::security::own_page;
use beekeeper_core::studio::{Session, Taken, new_capture, result};
use beekeeper_platform::{SystemPlatform, stopping};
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

#[derive(Default)]
pub struct Studio {
    open: Mutex<Option<Open>>,
    /// The number of the last "New capture", which closing the Studio counts too.
    captures: AtomicU64,
}

impl Studio {
    fn lock(&self) -> MutexGuard<'_, Option<Open>> {
        self.open.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Ends the captures under way; the number of the next one.
    fn next_capture(&self) -> u64 {
        self.captures.fetch_add(1, Ordering::SeqCst) + 1
    }

    fn superseded(&self, capture: u64) -> bool {
        self.captures.load(Ordering::SeqCst) != capture
    }
}

/// A screenshot was taken and saved: it is copied and previewed as the settings say.
pub fn taken(app: &AppHandle, picture: &Picture, path: &str) {
    let settings = app.state::<Shell>().settings();
    shown(app, picture, Some(path.to_string()), &settings);
}

fn shown(app: &AppHandle, picture: &Picture, saved: Option<String>, settings: &Value) {
    if settings["capture"]["autoCopy"] == true
        && !app.state::<Shell>().read_only()
        && let Err(error) = app.state::<SystemPlatform>().copy_image(&picture.png)
    {
        eprintln!("The screenshot could not be copied: {}", error.message);
    }
    if settings["capture"]["openStudio"] == false {
        return;
    }
    if let Err(error) = open(app, picture, saved) {
        eprintln!("The preview could not be opened: {error}");
    }
}

fn open(app: &AppHandle, picture: &Picture, saved: Option<String>) -> tauri::Result<()> {
    let Some(area) = area_under_pointer(app)? else {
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
    *app.state::<Studio>().lock() = Some(open);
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

/// The work area of the screen that the pointer is on.
fn area_under_pointer(app: &AppHandle) -> tauri::Result<Option<Area>> {
    let cursor = app.cursor_position()?;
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
    Ok(pick_screen(&screens, cursor.x, cursor.y).map(|at| {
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
        // Scroll capture is not in the Rust app yet.
        "scrollable": false,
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
                && let Err(error) = show(&window, open.area)
            {
                eprintln!("The preview could not be shown: {error}");
            }
            Value::Null
        }
        "studio:activity" => Value::Null,
        "studio:close" => {
            if ours {
                *open = None;
                // A "New capture" that still runs does not bring it back.
                studio.next_capture();
                if let Some(window) = app.get_webview_window(STUDIO)
                    && let Err(error) = window.hide()
                {
                    eprintln!("The preview could not be closed: {error}");
                }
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
        "studio:pin" | "studio:scroll" | "studio:wallpaper" | "studio:copyText"
        | "studio:searchText" => not_yet(),
        "capture:start" => {
            take(app)?;
            Value::Null
        }
        _ => return Err(format!("Not in the Rust app yet: {channel}")),
    })
}

/// "New capture": a screenshot of the screen under the pointer, saved and previewed as the settings say.
fn take(app: &AppHandle) -> Result<(), String> {
    let number = app.state::<Studio>().next_capture();
    let ticket: Ticket = app.state::<Desk>().stops.confirmed();
    // Esc, "stop", closing the Studio or a newer capture ends it.
    let ended = {
        let app = app.clone();
        move || ticket.ended() || app.state::<Studio>().superseded(number)
    };
    let shell = app.state::<Shell>();
    let settings = shell.settings();
    let platform = app.state::<SystemPlatform>();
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
            shown(app, &capture.picture, capture.saved, &settings);
        }
        Taken::Ended => {}
        Taken::LeftBehind(path) => desk::notify(app, "A screenshot was left behind", &path),
    }
    Ok(())
}
