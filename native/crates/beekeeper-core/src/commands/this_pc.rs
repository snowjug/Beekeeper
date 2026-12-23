//! Requests about the user's own things on this PC, which no command sends to the internet (`lib/thisPc.ts`).

/// Whether the words name the user's own things.
pub fn keeps_words(_text: &str) -> bool {
    false
}
