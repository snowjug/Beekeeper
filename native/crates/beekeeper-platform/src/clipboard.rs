//! The clipboard, on a thread of its own: on Linux what was copied is gone when the program's clipboard is, and the
//! macOS one cannot move between threads.

use std::borrow::Cow;
use std::sync::OnceLock;
use std::sync::mpsc::{Sender, SyncSender, channel, sync_channel};
use std::thread;

enum Content {
    Text(String),
    Image {
        width: usize,
        height: usize,
        rgba: Vec<u8>,
    },
}

type Copy = (Content, SyncSender<bool>);

static COPIES: OnceLock<Sender<Copy>> = OnceLock::new();

fn owner() -> Sender<Copy> {
    let (sender, receiver) = channel::<Copy>();
    thread::spawn(move || {
        let mut clipboard = None;
        for (content, done) in receiver {
            if clipboard.is_none() {
                clipboard = arboard::Clipboard::new().ok();
            }
            let ok = clipboard.as_mut().is_some_and(|clipboard| {
                match content {
                    Content::Text(text) => clipboard.set_text(text),
                    Content::Image {
                        width,
                        height,
                        rgba,
                    } => clipboard.set_image(arboard::ImageData {
                        width,
                        height,
                        bytes: Cow::Owned(rgba),
                    }),
                }
                .is_ok()
            });
            let _ = done.send(ok);
        }
    });
    sender
}

fn put(content: Content) -> bool {
    let (done, result) = sync_channel(1);
    COPIES.get_or_init(owner).send((content, done)).is_ok() && result.recv().unwrap_or(false)
}

/// Puts the text on the clipboard; false when it could not.
pub fn copy_text(text: &str) -> bool {
    put(Content::Text(text.to_string()))
}

/// Puts a picture on the clipboard, four bytes a pixel.
pub(crate) fn copy_pixels(width: usize, height: usize, rgba: Vec<u8>) -> bool {
    put(Content::Image {
        width,
        height,
        rgba,
    })
}
