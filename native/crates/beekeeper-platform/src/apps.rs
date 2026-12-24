//! The apps that can be opened (`system/appIndex.ts`): Start menu shortcuts on Windows, application bundles on macOS
//! and desktop entries on Linux. Nothing here depends on the system, so each is tested on every one.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use beekeeper_core::apps::{AppKind, InstalledApp, is_noise_name};
use beekeeper_core::processes::RunningProcess;
use serde_json::Value;

use crate::shortcut;

/// Folders nested deeper are not looked into, and no root gives more apps than this.
const DEPTH: usize = 6;
const MOST: usize = 4000;

fn entries(folder: &Path) -> Vec<fs::DirEntry> {
    let mut entries: Vec<fs::DirEntry> = fs::read_dir(folder)
        .map(|read| read.flatten().collect())
        .unwrap_or_default();
    entries.sort_by_key(fs::DirEntry::path);
    entries
}

/// The files under `folder`, at most `DEPTH` folders down, that `keep` names.
fn walk(folder: &Path, depth: usize, keep: &dyn Fn(&Path) -> bool, found: &mut Vec<PathBuf>) {
    for entry in entries(folder) {
        let path = entry.path();
        if keep(&path) {
            found.push(path);
        } else if depth < DEPTH && entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            walk(&path, depth + 1, keep, found);
        }
    }
}

fn extension_is(path: &Path, wanted: &str) -> bool {
    path.extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case(wanted))
}

/// An app of this name at this place, unless the name is that of an uninstaller, a help page or the like.
fn app(name: &str, path: &Path) -> Option<InstalledApp> {
    let name = name.trim();
    (!name.is_empty() && !is_noise_name(name))
        .then(|| InstalledApp::new(name, AppKind::Shortcut, path.to_string_lossy()))
}

fn stem(path: &Path) -> Option<&str> {
    path.file_stem()?.to_str()
}

/// The Start menu's `.lnk` files under the roots, the user's first.
pub fn shortcuts(roots: &[PathBuf]) -> Vec<InstalledApp> {
    roots
        .iter()
        .flat_map(|root| {
            let mut links = Vec::new();
            walk(
                root,
                0,
                &|path| path.is_file() && extension_is(path, "lnk"),
                &mut links,
            );
            links
                .iter()
                .filter_map(|path| {
                    let mut app = app(stem(path)?, path)?;
                    app.lead = Some(shortcut::listed(path));
                    Some(app)
                })
                .take(MOST)
                .collect::<Vec<_>>()
        })
        .collect()
}

/// The packaged apps of `uwp-apps.ps1`'s reply that can be opened by their id (`parseStartApps`).
pub fn packaged(data: &Value) -> Vec<InstalledApp> {
    let id_char = |c: char| c.is_ascii_alphanumeric() || "._-".contains(c);
    let openable = |id: &str| {
        let (family, name) = id.split_once('!').map_or((id, None), |(f, n)| (f, Some(n)));
        family.starts_with(|c: char| c.is_ascii_alphanumeric())
            && family.chars().all(id_char)
            && name.is_none_or(|name| !name.is_empty() && name.chars().all(id_char))
    };
    data.as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| {
            let name = item["name"].as_str()?.trim();
            let id = item["appId"].as_str()?;
            (!name.is_empty() && !is_noise_name(name) && openable(id))
                .then(|| InstalledApp::new(name, AppKind::Packaged, id))
        })
        .collect()
}

/// The windows of `windows.ps1`'s reply that can be named in a "pid:name" list (`parseWindowList`).
pub fn windows_list(data: &Value) -> Vec<RunningProcess> {
    data.as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| {
            let pid = item["pid"]
                .as_u64()
                .and_then(|pid| u32::try_from(pid).ok())?;
            let name = item["name"].as_str()?;
            (pid > 0 && !name.is_empty() && !name.contains(['|', ':'])).then(|| RunningProcess {
                pid,
                name: name.to_string(),
                title: item["title"].as_str().unwrap_or_default().to_string(),
            })
        })
        .collect()
}

/// The `.app` bundles in the folders and in their subfolders.
pub fn bundles(folders: &[PathBuf]) -> Vec<InstalledApp> {
    folders
        .iter()
        .flat_map(|folder| {
            let mut bundles = Vec::new();
            walk(
                folder,
                DEPTH - 1,
                &|path| extension_is(path, "app"),
                &mut bundles,
            );
            bundles
                .iter()
                .filter_map(|path| app(stem(path)?, path))
                .collect::<Vec<_>>()
        })
        .collect()
}

/// The name of a desktop entry that is an app to be offered, as the menus of the desktop offer it.
pub fn entry_name(text: &str) -> Option<String> {
    let mut group = "";
    let (mut name, mut kind) = (None, None);
    for line in text.lines() {
        let line = line.trim();
        if line.starts_with('[') {
            group = line;
            continue;
        }
        if group != "[Desktop Entry]" {
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        match (key.trim_end(), value.trim_start()) {
            ("Name", value) => name = Some(value.to_string()),
            ("Type", value) => kind = Some(value.to_string()),
            ("NoDisplay" | "Hidden", "true") => return None,
            _ => {}
        }
    }
    (kind.as_deref() == Some("Application"))
        .then_some(name)
        .flatten()
}

/// The desktop entries in each data folder's `applications`; of entries with the same id the first one counts, so the
/// user's own hides the system's.
pub fn desktop_entries(data_dirs: &[PathBuf]) -> Vec<InstalledApp> {
    let mut seen = HashSet::new();
    let mut apps = Vec::new();
    for data in data_dirs {
        let folder = data.join("applications");
        let mut files = Vec::new();
        walk(
            &folder,
            0,
            &|path| extension_is(path, "desktop"),
            &mut files,
        );
        for file in files {
            let Ok(relative) = file.strip_prefix(&folder) else {
                continue;
            };
            if !seen.insert(relative.to_string_lossy().replace(['/', '\\'], "-")) {
                continue;
            }
            let name = fs::read_to_string(&file)
                .ok()
                .and_then(|text| entry_name(&text));
            apps.extend(name.and_then(|name| app(&name, &file)));
        }
    }
    apps
}
