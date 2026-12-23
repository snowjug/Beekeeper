//! The clipboard, on a thread of its own: on Linux what was copied is gone when the program's clipboard is, and the
//! macOS one cannot move between threads.

use std::sync::OnceLock;
use std::sync::mpsc::{Sender, SyncSender, channel, sync_channel};
use std::thread;

type Copy = (String, SyncSender<bool>);

static COPIES: OnceLock<Sender<Copy>> = OnceLock::new();

fn owner() -> Sender<Copy> {
    let (sender, receiver) = channel::<Copy>();
    thread::spawn(move || {
        let mut clipboard = None;
        for (text, done) in receiver {
            if clipboard.is_none() {
                clipboard = arboard::Clipboard::new().ok();
            }
            let ok = clipboard
                .as_mut()
                .is_some_and(|clipboard| clipboard.set_text(text).is_ok());
            let _ = done.send(ok);
        }
    });
    sender
}

/// Puts the text on the clipboard; false when it could not.
pub fn copy_text(text: &str) -> bool {
    let (done, result) = sync_channel(1);
    COPIES
        .get_or_init(owner)
        .send((text.to_string(), done))
        .is_ok()
        && result.recv().unwrap_or(false)
}
