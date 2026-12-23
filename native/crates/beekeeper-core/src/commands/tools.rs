//! The tools on the user's files, clipboard and windows (`src/main/commands/tools`).

mod arrange;
mod clipboard;
mod control;
pub(crate) mod organize;
mod rename;

use super::Matcher;

pub const MATCHERS: &[(&str, Matcher)] = &[
    ("window-control", control::window_control),
    ("organize-files", organize::organize_files),
    ("undo-file-changes", organize::undo_file_changes),
    ("rename-files", rename::rename_files),
    ("suggest-organization", organize::suggest_organization),
    ("clipboard-writing", clipboard::clipboard_writing),
    ("paste-into", clipboard::paste_into),
    ("arrange-windows", arrange::arrange_windows),
];
