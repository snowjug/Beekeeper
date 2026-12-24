//! The app's saved documents, `{"version":1,"<list>":[...]}`, as `JsonStore` keeps them. The app does the reading and
//! writing of the files.

use serde_json::{Value, json};

/// Which changes of a document are on the disk.
#[derive(Debug, Default)]
pub(super) struct Revisions {
    current: u64,
    saved: u64,
}

impl Revisions {
    pub fn changed(&mut self) {
        self.current += 1;
    }

    /// Goes up at every change.
    pub fn current(&self) -> u64 {
        self.current
    }

    /// The revision to write, when it is not on the disk.
    pub fn pending(&self) -> Option<u64> {
        (self.current != self.saved).then_some(self.current)
    }

    pub fn saved(&mut self, revision: u64) {
        self.saved = self.saved.max(revision);
    }
}

/// The entries of the list in the text, or why it is not such a document.
pub(super) fn read(text: &str, list: &str) -> Result<Vec<Value>, String> {
    let document: Value = serde_json::from_str(text)
        .or_else(|_| serde_json::from_str(&mend_halves(text)))
        .map_err(|error| error.to_string())?;
    match document[list].as_array() {
        Some(entries) if document["version"].as_f64() == Some(1.0) => Ok(entries.clone()),
        _ => Err("Unsupported file".to_string()),
    }
}

/// The text of the document, as the app writes it.
pub(super) fn write(list: &str, entries: Vec<Value>) -> String {
    let document = json!({ "version": 1, (list): entries });
    format!("{document:#}\n")
}

/// A number as `JSON.stringify` writes it: a whole one without a fraction.
pub(super) fn number(value: f64) -> Value {
    if value.fract() == 0.0 && value.abs() <= 9_007_199_254_740_992.0 {
        json!(value as i64)
    } else {
        json!(value)
    }
}

/// `JSON.stringify` writes half of a surrogate pair (a label cut in the middle of an emoji) as an escape, which the app
/// reads back and serde_json refuses: here it is read as U+FFFD.
fn mend_halves(text: &str) -> String {
    let unit = |at: usize| {
        let hex = text.get(at..at + 6)?.strip_prefix("\\u")?;
        u16::from_str_radix(hex, 16).ok()
    };
    let mut mended = String::with_capacity(text.len());
    let (mut copied, mut at) = (0, 0);
    while let Some(found) = text.get(at..).and_then(|rest| rest.find('\\')) {
        let start = at + found;
        at = start
            + match unit(start) {
                Some(0xD800..=0xDBFF) if matches!(unit(start + 6), Some(0xDC00..=0xDFFF)) => 12,
                Some(0xD800..=0xDFFF) => {
                    mended.push_str(&text[copied..start]);
                    mended.push_str("\\uFFFD");
                    copied = start + 6;
                    6
                }
                // The escaped character goes with its backslash, so that the "\\" of `\\ud800` is not split.
                _ => 2,
            };
    }
    mended.push_str(&text[copied..]);
    mended
}
