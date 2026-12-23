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
