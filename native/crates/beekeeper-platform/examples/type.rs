//! Types its argument into whatever window has the keyboard, for a test by hand on a real display:
//! `cargo run -p beekeeper-platform --example type -- "text"`.

use std::{thread, time::Duration};

fn main() {
    let text = std::env::args().nth(1).unwrap_or_default();
    let wait = std::env::var("TYPE_AFTER_MS")
        .ok()
        .and_then(|ms| ms.parse().ok())
        .unwrap_or(0);
    thread::sleep(Duration::from_millis(wait));
    let platform = beekeeper_platform::SystemPlatform::new(std::env::temp_dir(), None);
    let Some(mut typing) = platform.typing_system() else {
        println!("no typing here");
        return;
    };
    let front = typing.front();
    let typed = typing.type_text(&text, &|| true);
    println!("front {front:?}, typed {typed} of {}", text.chars().count());
}
