//! Typing into the window that has the keyboard, for dictation.

use beekeeper_core::dictation::controller::Target;

/// The system as dictation types with it.
pub trait TypingSystem: Send {
    /// The window that has the keyboard.
    fn front(&mut self) -> Option<Target>;
    /// Whether it takes no input from here (an elevated app on Windows).
    fn blocks_input(&mut self, target: &Target) -> bool;
    /// Types `text` while `go_on` says so; how many of its characters were typed. Nothing is typed while Shift, Ctrl,
    /// Alt or Super stay down: they would make shortcuts of it.
    fn type_text(&mut self, text: &str, go_on: &dyn Fn() -> bool) -> usize;
}

/// What is still to be sent when only the first `taken` events of `batch` were: the releases of the keys that those left
/// down. `key` tells which key an event is of, and whether it releases it.
pub fn releases<E: Copy, K: PartialEq>(
    batch: &[E],
    taken: usize,
    key: impl Fn(&E) -> (K, bool),
) -> Vec<E> {
    let (sent, unsent) = batch.split_at(taken.min(batch.len()));
    let mut down = Vec::new();
    for event in sent {
        match key(event) {
            (pressed, false) => down.push(pressed),
            (released, true) => down.retain(|held| *held != released),
        }
    }
    down.iter()
        .filter_map(|held| {
            unsent.iter().copied().find(|event| {
                let (of, up) = key(event);
                up && of == *held
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_batch_taken_in_part_leaves_no_key_down() {
        // Enter, Tab and the two halves of a character outside the BMP, each pressed and then released.
        let batch = ["Enter", "Tab", "\\ud83d", "\\ude00"].map(|key| [(key, false), (key, true)]);
        let batch = batch.concat();
        let left = |taken| releases(&batch, taken, |&event| event);
        for (taken, released) in [(1, "Enter"), (3, "Tab"), (5, "\\ud83d"), (7, "\\ude00")] {
            assert_eq!(left(taken), [(released, true)], "{taken} taken");
        }
        for taken in [0, 2, 8] {
            assert_eq!(left(taken), [], "{taken} taken");
        }
    }
}
