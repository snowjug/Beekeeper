//! Capture Studio (`src/main/studio`): the open picture and what its page's buttons do with it. The page draws and
//! edits; what touches the disk or the clipboard is done here, for the open picture only.

use std::sync::atomic::{AtomicU64, Ordering};

use serde_json::{Value, json};

use crate::actions::{Picture, Platform, SystemError};

const PNG_START: &[u8] = b"\x89PNG\r\n\x1a\n";

/// What "New capture" took.
#[derive(Debug)]
pub struct Capture {
    pub picture: Picture,
    /// Its file, when the settings say to save it.
    pub saved: Option<String>,
    /// Saving it failed.
    pub unsaved: bool,
}

#[derive(Debug)]
pub enum Taken {
    Picture(Capture),
    /// Ended meanwhile: nothing of it was kept.
    Ended,
    /// Ended meanwhile, but its file could not be taken away again.
    LeftBehind(String),
}

/// "New capture": a picture of the screen under the pointer, saved when the settings say so (`capture.autoSave`).
/// `ended` says that Esc, "stop", the Studio's closing or a newer capture ended it.
pub fn new_capture(
    settings: &Value,
    platform: &dyn Platform,
    stem: &str,
    read_only: &dyn Fn() -> bool,
    ended: &dyn Fn() -> bool,
) -> Result<Taken, String> {
    let read_only_refusal = || "Read-only mode is on".to_string();
    if read_only() {
        return Err(read_only_refusal());
    }
    // As for the command: covering sensitive programs is not ported yet.
    if settings["guardian"]["coverInCaptures"] == true {
        return Err("Sensitive programs cannot be covered yet".to_string());
    }
    let picture = platform.capture_screen().map_err(|error| error.message)?;
    // Ended or read-only while the screen was taken: nothing is written.
    if ended() {
        return Ok(Taken::Ended);
    }
    if read_only() {
        return Err(read_only_refusal());
    }
    let capture = &settings["capture"];
    // Without a preview, a picture that is neither saved nor copied would be lost.
    let save = capture["autoSave"] != false
        || (capture["openStudio"] == false && capture["autoCopy"] != true);
    let (saved, unsaved) = match save.then(|| platform.save_picture(stem, &picture.png)) {
        None => (None, false),
        Some(Ok(path)) => (Some(path), false),
        Some(Err(_)) => (None, true),
    };
    if ended() {
        return Ok(match saved {
            Some(path) if platform.remove_picture(&path).is_err() => Taken::LeftBehind(path),
            _ => Taken::Ended,
        });
    }
    Ok(Taken::Picture(Capture {
        picture,
        saved,
        unsaved,
    }))
}

/// The captures for Capture Studio, numbered as they are asked for: a later one ends what the earlier would show.
#[derive(Debug, Default)]
pub struct Captures {
    asked: AtomicU64,
    closed: AtomicU64,
    /// The number of the scroll capture under way, and of the one that "New capture" ended; 0 for none.
    scrolling: AtomicU64,
    finishing: AtomicU64,
}

/// A capture that was asked for.
#[derive(Debug, Clone, Copy)]
pub struct Asked {
    number: u64,
    /// The closings of the Studio before it, where the next one ends it.
    closed: Option<u64>,
}

impl Captures {
    /// "New capture" or a scroll capture: a later one, or closing the Studio, ends it.
    pub fn ask(&self) -> Asked {
        Asked {
            closed: Some(self.closed.load(Ordering::SeqCst)),
            number: self.asked.fetch_add(1, Ordering::SeqCst) + 1,
        }
    }

    /// The number of the latest that was asked for, which a picture notes as it is taken.
    pub fn latest(&self) -> u64 {
        self.asked.load(Ordering::SeqCst)
    }

    /// The preview of a screenshot that a request took when `latest` was `seen`: none where a capture was asked for
    /// since. Closing an earlier preview does not end it.
    pub fn follow(&self, seen: u64) -> Option<Asked> {
        let number = seen + 1;
        self.asked
            .compare_exchange(seen, number, Ordering::SeqCst, Ordering::SeqCst)
            .ok()?;
        Some(Asked {
            number,
            closed: None,
        })
    }

    /// The Studio was closed.
    pub fn close(&self) {
        self.closed.fetch_add(1, Ordering::SeqCst);
    }

    /// A scroll capture: asked for as with `ask`, and until `scrolled` "New capture" only ends it.
    pub fn scroll(&self) -> Asked {
        let asked = self.ask();
        self.scrolling.store(asked.number, Ordering::SeqCst);
        asked
    }

    /// The scroll capture is over.
    pub fn scrolled(&self, asked: Asked) {
        let _ =
            self.scrolling
                .compare_exchange(asked.number, 0, Ordering::SeqCst, Ordering::SeqCst);
    }

    /// "New capture" while a window is scrolled ends the scrolling, as its key does in the app: what it has is the
    /// picture, and no screenshot is taken. False when nothing is scrolled.
    pub fn finish_scroll(&self) -> bool {
        let number = self.scrolling.load(Ordering::SeqCst);
        let scrolls = number != 0 && number == self.latest();
        if scrolls {
            self.finishing.store(number, Ordering::SeqCst);
        }
        scrolls
    }

    /// Whether "New capture" ended this scroll capture.
    pub fn finishing(&self, asked: Asked) -> bool {
        self.finishing.load(Ordering::SeqCst) == asked.number
    }

    pub fn ended(&self, asked: Asked) -> bool {
        self.latest() != asked.number
            || asked
                .closed
                .is_some_and(|closed| self.closed.load(Ordering::SeqCst) != closed)
    }
}

/// A picture that was taken is copied as the settings say (`capture.autoCopy`); then whether Capture Studio opens with
/// it (`capture.openStudio`). `ended` says that Esc, "stop", the Studio's closing or a later capture ended it, which
/// may come while it is copied: nothing more is done with it then.
pub fn hand_over(
    settings: &Value,
    platform: &dyn Platform,
    picture: &Picture,
    read_only: &dyn Fn() -> bool,
    ended: &dyn Fn() -> bool,
) -> bool {
    if ended() {
        return false;
    }
    let capture = &settings["capture"];
    if capture["autoCopy"] == true
        && !read_only()
        && let Err(error) = platform.copy_image(&picture.png)
    {
        eprintln!("The screenshot could not be copied: {}", error.message);
    }
    capture["openStudio"] != false && !ended()
}

/// A scroll capture's long picture, as it was kept.
#[derive(Debug)]
pub struct Long {
    /// Its file, when it was saved.
    pub saved: Option<String>,
    /// Saving it failed.
    pub unsaved: bool,
}

/// Saves and copies a scroll capture's long picture as the settings say (`capture.autoSave`, `capture.autoCopy`). In
/// read-only mode, which may have come on while it scrolled, neither is done: the picture is only shown.
pub fn keep_long(
    settings: &Value,
    platform: &dyn Platform,
    stem: &str,
    picture: &Picture,
    read_only: &dyn Fn() -> bool,
) -> Long {
    let capture = &settings["capture"];
    let save = capture["autoSave"] != false && !read_only();
    let (saved, unsaved) = match save.then(|| platform.save_picture(stem, &picture.png)) {
        None => (None, false),
        Some(Ok(path)) => (Some(path), false),
        Some(Err(_)) => (None, true),
    };
    if capture["autoCopy"] == true
        && !read_only()
        && let Err(error) = platform.copy_image(&picture.png)
    {
        eprintln!("The long picture could not be copied: {}", error.message);
        // The clipboard still holds what was there before.
        platform.notify("Screenshot not copied", "Use Copy in the preview.");
    }
    Long { saved, unsaved }
}

/// Capture Studio closes an idle preview after `capture.dismissAfterSeconds` (0: never), as the app does: the time
/// starts when the page shows it, starts again with what the user does, and is held while they work at it (a menu, an
/// edit) or another capture runs. Times are milliseconds of one clock.
#[derive(Debug, Default)]
pub struct Dismiss {
    /// How long an idle preview stays; 0 while there is none to close.
    after: u64,
    busy: bool,
    held: u32,
    due: Option<u64>,
}

impl Dismiss {
    pub fn arm(&mut self, seconds: u64, now: u64) {
        self.after = seconds.saturating_mul(1000);
        self.busy = false;
        self.restart(now);
    }

    pub fn activity(&mut self, busy: bool, now: u64) {
        self.busy = busy;
        self.restart(now);
    }

    /// Another capture runs: the preview stays until `release`.
    pub fn hold(&mut self) {
        self.held += 1;
        self.due = None;
    }

    pub fn release(&mut self, now: u64) {
        self.held = self.held.saturating_sub(1);
        self.restart(now);
    }

    /// The preview is closed or replaced.
    pub fn disarm(&mut self) {
        self.after = 0;
        self.due = None;
    }

    /// How long until it is due; none while there is nothing to wait for.
    pub fn wait(&self, now: u64) -> Option<u64> {
        self.due.map(|due| due.saturating_sub(now))
    }

    /// Whether it is due now. It fires once.
    pub fn fire(&mut self, now: u64) -> bool {
        let due = self.due.is_some_and(|due| now >= due);
        if due {
            self.disarm();
        }
        due
    }

    fn restart(&mut self, now: u64) {
        let idle = self.after > 0 && !self.busy && self.held == 0;
        self.due = idle.then(|| now.saturating_add(self.after));
    }
}

/// The picture that is open in Capture Studio.
#[derive(Debug, Clone)]
pub struct Session {
    pub id: String,
    pub picture: Picture,
    /// When it was opened, in milliseconds since the epoch.
    pub created_at: i64,
    /// The file of the picture as it was taken.
    pub saved: Option<String>,
    /// The file of its edit.
    edited: Option<String>,
}

/// A button's answer (`StudioActionResult`).
pub fn result(ok: bool, message: &str) -> Value {
    json!({ "ok": ok, "message": message })
}

impl Session {
    pub fn new(id: String, picture: Picture, saved: Option<String>, created_at: i64) -> Self {
        Session {
            id,
            picture,
            created_at,
            saved,
            edited: None,
        }
    }

    pub fn copy(&self, edit: Option<&[u8]>, platform: &dyn Platform) -> Value {
        let png = match edit {
            Some(png) if !png.starts_with(PNG_START) => return unusable(),
            Some(png) => png,
            None => &self.picture.png,
        };
        match platform.copy_image(png) {
            Ok(()) => result(true, "Copied to clipboard"),
            Err(error) => result(false, &error.message),
        }
    }

    /// The file of the picture, written once per version: an edit goes into a file of its own, so that the picture as
    /// it was taken is never written over. `stem` names a new file.
    fn persist(
        &mut self,
        edit: Option<&[u8]>,
        stem: &str,
        platform: &dyn Platform,
    ) -> Result<String, Value> {
        let failed = |error: SystemError| result(false, &error.message);
        let Some(png) = edit else {
            if let Some(path) = &self.saved {
                return Ok(path.clone());
            }
            let path = platform
                .save_picture(stem, &self.picture.png)
                .map_err(failed)?;
            self.saved = Some(path.clone());
            return Ok(path);
        };
        if !png.starts_with(PNG_START) {
            return Err(unusable());
        }
        if let Some(path) = &self.edited {
            platform.overwrite_picture(path, png).map_err(failed)?;
            return Ok(path.clone());
        }
        let path = platform.save_picture(stem, png).map_err(failed)?;
        self.edited = Some(path.clone());
        Ok(path)
    }

    pub fn save(&mut self, edit: Option<&[u8]>, stem: &str, platform: &dyn Platform) -> Value {
        match self.persist(edit, stem, platform) {
            Ok(path) => json!({ "ok": true, "path": path, "message": "Saved" }),
            Err(answer) => answer,
        }
    }

    /// "Show in folder": the picture as the page shows it, saved first if it is not.
    pub fn reveal(&mut self, edit: Option<&[u8]>, stem: &str, platform: &dyn Platform) -> Value {
        match self.persist(edit, stem, platform) {
            Ok(path) if platform.show_picture(&path, true) => json!({ "ok": true, "path": path }),
            Ok(_) => result(false, "The folder could not be opened."),
            Err(answer) => answer,
        }
    }

    /// Moves the files that were written to the bin.
    pub fn delete(&mut self, platform: &dyn Platform) -> Value {
        if self.saved.is_none() && self.edited.is_none() {
            return result(false, "Not saved, so there is nothing to delete.");
        }
        for file in [&mut self.saved, &mut self.edited] {
            if let Some(path) = file.as_deref() {
                if let Err(error) = platform.trash_picture(path) {
                    return result(false, &error.message);
                }
                *file = None;
            }
        }
        result(true, "Moved to the Recycle Bin")
    }
}

fn unusable() -> Value {
    result(false, "That image could not be used.")
}
