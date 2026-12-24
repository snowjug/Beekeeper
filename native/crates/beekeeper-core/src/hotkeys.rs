//! The global shortcuts as the settings write them ("Ctrl+Shift+Space"): the port of `parseAccelerator` of
//! `src/shared/hotkeys.ts`.

use serde_json::Value;

use crate::text::js_trim;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Modifier {
    Ctrl,
    Alt,
    Shift,
    Win,
}

impl Modifier {
    const ORDER: [Modifier; 4] = [
        Modifier::Ctrl,
        Modifier::Alt,
        Modifier::Shift,
        Modifier::Win,
    ];

    fn named(name: &str) -> Option<Modifier> {
        Some(match name {
            "ctrl" | "control" | "commandorcontrol" | "cmdorctrl" => Modifier::Ctrl,
            "alt" | "option" => Modifier::Alt,
            "shift" => Modifier::Shift,
            "win" | "windows" | "super" | "meta" | "cmd" => Modifier::Win,
            _ => return None,
        })
    }

    pub fn name(self) -> &'static str {
        match self {
            Modifier::Ctrl => "Ctrl",
            Modifier::Alt => "Alt",
            Modifier::Shift => "Shift",
            Modifier::Win => "Win",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Accelerator {
    pub modifiers: Vec<Modifier>,
    pub key: String,
}

/// The shortcuts of `settings.hotkeys` that the app registers, in this order: of two with one accelerator, the first
/// keeps it.
pub const SHORTCUTS: [&str; 3] = ["assistant", "dictation", "capture"];

/// The accelerator of the shortcut `name` in these settings.
pub fn shortcut_of(settings: &Value, name: &str) -> Option<Accelerator> {
    settings["hotkeys"][name]
        .as_str()
        .and_then(Accelerator::parse)
}

/// Whether a pressed shortcut other than dictation's takes a screenshot instead of opening the bar; `pressed` tells
/// whether an accelerator, as `for_system` writes it, is the one.
pub fn takes_screenshot(settings: &Value, pressed: impl Fn(&str) -> bool) -> bool {
    let is = |name| {
        shortcut_of(settings, name).is_some_and(|accelerator| pressed(&accelerator.for_system()))
    };
    is("capture") && !is("assistant")
}

fn key_named(raw: &str) -> Option<String> {
    let lower = raw.to_lowercase();
    let named = match lower.as_str() {
        "space" | "spacebar" => "Space",
        "enter" | "return" => "Enter",
        "tab" => "Tab",
        "backspace" => "Backspace",
        "delete" | "del" => "Delete",
        "insert" => "Insert",
        "home" => "Home",
        "end" => "End",
        "pageup" => "PageUp",
        "pagedown" => "PageDown",
        "up" => "Up",
        "down" => "Down",
        "left" => "Left",
        "right" => "Right",
        "plus" => "Plus",
        "minus" => "Minus",
        "comma" => ",",
        "period" => ".",
        "slash" => "/",
        "backslash" => "\\",
        "semicolon" => ";",
        "quote" => "'",
        "backquote" => "`",
        "esc" | "escape" => "Escape",
        _ => "",
    };
    if !named.is_empty() {
        return Some(named.to_string());
    }
    let function = lower
        .strip_prefix('f')
        .and_then(|n| n.parse::<u8>().ok().filter(|_| !n.starts_with('0')));
    if function.is_some_and(|n| (1..=24).contains(&n)) {
        return Some(lower.to_uppercase());
    }
    let mut chars = lower.chars();
    if let (Some(only), None) = (chars.next(), chars.next()) {
        if only.is_ascii_alphanumeric() {
            return Some(only.to_ascii_uppercase().to_string());
        }
        if ",./\\;'`[]=-".contains(only) && raw.len() == 1 {
            return Some(raw.to_string());
        }
    }
    None
}

impl Accelerator {
    /// At least one modifier and exactly one key, or None.
    pub fn parse(input: &str) -> Option<Accelerator> {
        let parts: Vec<&str> = input.split('+').map(js_trim).collect();
        if parts.len() < 2 || parts.iter().any(|part| part.is_empty()) {
            return None;
        }
        let mut chosen = Vec::new();
        let mut key = None;
        for part in parts {
            if let Some(modifier) = Modifier::named(&part.to_lowercase()) {
                chosen.push(modifier);
                continue;
            }
            if key.is_some() {
                return None;
            }
            key = Some(key_named(part)?);
        }
        let key = key?;
        if chosen.is_empty() {
            return None;
        }
        let modifiers = Modifier::ORDER
            .into_iter()
            .filter(|modifier| chosen.contains(modifier))
            .collect();
        Some(Accelerator { modifiers, key })
    }

    /// "Ctrl+Shift+Space".
    pub fn shown(&self) -> String {
        self.joined(|modifier| modifier.name(), &self.key)
    }

    /// The names that the global shortcuts of the systems are registered with ("Control+Shift+Space").
    pub fn for_system(&self) -> String {
        let key = match self.key.as_str() {
            "Plus" => "=",
            "Minus" => "-",
            other => other,
        };
        self.joined(
            |modifier| match modifier {
                Modifier::Ctrl => "Control",
                Modifier::Win => "Super",
                other => other.name(),
            },
            key,
        )
    }

    fn joined(&self, name: impl Fn(Modifier) -> &'static str, key: &str) -> String {
        self.modifiers
            .iter()
            .map(|&modifier| name(modifier))
            .chain(std::iter::once(key))
            .collect::<Vec<_>>()
            .join("+")
    }

    /// Shift with a letter or digit alone would stop the user from typing it.
    pub fn is_typing_combo(&self) -> bool {
        self.modifiers == [Modifier::Shift]
            && self.key.len() == 1
            && self
                .key
                .chars()
                .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
    }
}
