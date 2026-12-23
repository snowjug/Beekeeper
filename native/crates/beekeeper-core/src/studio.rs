//! Capture Studio (`src/main/studio`): the open picture and what its page's buttons do with it. The page draws and
//! edits; what touches the disk or the clipboard is done here, for the open picture only.

use serde_json::{Value, json};

use crate::actions::{Picture, Platform, SystemError};

const PNG_START: &[u8] = b"\x89PNG\r\n\x1a\n";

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
