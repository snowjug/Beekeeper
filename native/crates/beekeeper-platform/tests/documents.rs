use std::fs;
use std::path::PathBuf;

use beekeeper_core::actions::NoteBook;
use beekeeper_platform::documents::{self, Document};
use serde_json::json;

fn folder(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("bk-documents-{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn open(path: &std::path::Path, earlier: Option<&std::path::Path>) -> NoteBook {
    documents::open(path, earlier, 7, NoteBook::load, NoteBook::unreadable)
}

#[test]
fn a_missing_document_takes_the_electron_apps_once() {
    let dir = folder("import");
    let ours = dir.join("rust").join("notes.json");
    let earlier = dir.join("notes.json");
    let text = r#"{"version":1,"notes":[{"id":"a","text":"milk","createdAt":1}]}"#;
    fs::write(&earlier, text).unwrap();
    let book = open(&ours, Some(&earlier));
    assert_eq!(book.list(None, 10).1, 1);
    assert_eq!(documents::read(&ours), Document::Text(text.to_string()));
    fs::write(&earlier, r#"{"version":1,"notes":[]}"#).unwrap();
    assert_eq!(open(&ours, Some(&earlier)).list(None, 10).1, 1);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn a_held_electron_file_is_copied_once_it_reads() {
    let dir = folder("held-import");
    let ours = dir.join("rust").join("notes.json");
    let earlier = dir.join("notes.json");
    // A folder stands for a file that another program holds.
    fs::create_dir(&earlier).unwrap();
    let held = open(&ours, Some(&earlier));
    assert!(!held.readable());
    assert_eq!(documents::read(&ours), Document::Missing);
    fs::remove_dir(&earlier).unwrap();
    let text = r#"{"version":1,"notes":[{"id":"a","text":"milk","createdAt":1}]}"#;
    fs::write(&earlier, text).unwrap();
    assert_eq!(open(&ours, Some(&earlier)).list(None, 10).1, 1);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn the_settings_are_read_as_the_electron_app_reads_them() {
    let dir = folder("settings");
    let file = dir.join("settings.json");
    // Notepad and Windows PowerShell 5.1 put a byte order mark first.
    let text = "\u{feff}{\"hotkeys\":{\"assistant\":\"Ctrl+Alt+J\"}}";
    fs::write(&file, text).unwrap();
    let read = documents::settings(&file).unwrap();
    assert_eq!(read["hotkeys"]["assistant"], "Ctrl+Alt+J");
    // A file that is there and cannot be read is not a missing one: a folder stands for one that is held.
    assert_eq!(documents::settings(&dir), None);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn a_page_s_change_is_written_into_the_settings_file() {
    let dir = folder("change");
    let file = dir.join("Beekeeper").join("settings.json");
    let change = |path: &std::path::Path, change| documents::change_settings(path, &change, 7);
    // The first change of an install without the Electron app.
    let (next, written) = change(&file, json!({ "voice": { "wakeWord": true } })).unwrap();
    written.unwrap();
    assert_eq!(next["voice"]["wakeWord"], true);
    assert_eq!(documents::settings(&file).unwrap(), next);
    // A refused change leaves the file, and one that is held is not written over.
    let text = fs::read_to_string(&file).unwrap();
    assert!(change(&file, json!({ "voice": { "wakeWord": 1 } })).is_err());
    assert_eq!(fs::read_to_string(&file).unwrap(), text);
    assert!(change(&dir, json!({})).is_err());
    // One that is no JSON is kept aside.
    fs::write(&file, "{").unwrap();
    change(&file, json!({ "voice": { "wakeWord": true } }))
        .unwrap()
        .1
        .unwrap();
    let aside = dir.join("Beekeeper").join("settings.json.corrupt-7");
    assert_eq!(fs::read_to_string(aside).unwrap(), "{");
    fs::remove_dir_all(dir).unwrap();
}

#[cfg(windows)]
#[test]
fn a_document_that_cannot_be_replaced_says_so() {
    use std::os::windows::fs::OpenOptionsExt;
    const FILE_SHARE_READ: u32 = 1;
    let dir = folder("held-write");
    let path = dir.join("notes.json");
    documents::write(&path, "one").unwrap();
    // A program that holds it without letting it be deleted keeps it from being replaced.
    let held = fs::OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .open(&path)
        .unwrap();
    assert!(documents::write(&path, "two").is_err());
    assert_eq!(fs::read_to_string(&path).unwrap(), "one");
    drop(held);
    documents::write(&path, "two").unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), "two");
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn a_broken_document_that_cannot_be_put_aside_is_not_written_over() {
    let dir = folder("stuck");
    let path = dir.join("notes.json");
    documents::write(&path, r#"{"version":1,"notes":[{"id":"a""#).unwrap();
    // A folder by the name it would get keeps it from being moved.
    fs::create_dir(dir.join("notes.json.corrupt-7")).unwrap();
    let book = open(&path, None);
    assert!(!book.readable());
    assert_eq!(book.unsaved(), None);
    fs::remove_dir(dir.join("notes.json.corrupt-7")).unwrap();
    // The next read tries again.
    assert!(open(&path, None).readable());
    assert!(dir.join("notes.json.corrupt-7").is_file());
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn a_broken_document_is_put_aside() {
    let dir = folder("broken");
    let path = dir.join("notes.json");
    documents::write(&path, "not json").unwrap();
    assert!(!dir.join("notes.tmp").exists());
    assert_eq!(open(&path, None).list(None, 10).1, 0);
    assert_eq!(documents::read(&path), Document::Missing);
    assert_eq!(
        fs::read_to_string(dir.join("notes.json.corrupt-7")).unwrap(),
        "not json"
    );
    fs::remove_dir_all(dir).unwrap();
}
