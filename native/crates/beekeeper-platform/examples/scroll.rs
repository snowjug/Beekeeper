//! Scrolls the window under the pointer, as Capture Studio's scroll capture does, and saves the long picture:
//! `cargo run -p beekeeper-platform --example scroll -- long.png`.

use beekeeper_core::scroll::service::{Outcome, capture, under};
use beekeeper_platform::{SystemPlatform, picture_of};
use serde_json::json;

fn main() {
    let out = std::env::args().nth(1).expect("an output file");
    let platform = SystemPlatform::new(std::env::temp_dir(), None);
    let mut system = platform.scroll_system().expect("scroll capture here");
    let screen = system.screen().expect("the screen");
    let target = under(&screen).expect("a window under the pointer");
    println!("scrolling {target:?}");
    match capture(system.as_mut(), &target, &|| json!({}), 1.0, &|| false) {
        Outcome::Picture { frame, end } => {
            println!("{end:?}: {}x{}", frame.width, frame.height);
            let picture = picture_of(&frame).expect("a picture");
            std::fs::write(&out, picture.png).expect("written");
        }
        other => println!("{other:?}"),
    }
}
