//! "Close this window" and "switch to …" (`windowControl.ts`).

use serde_json::json;

use crate::commands::web::js::{self, patterns};
use crate::commands::{Context, Found, Input};
use crate::text::js_trim;

patterns! {
    CLOSE = r"^close\s+(?:(?:this|that|the|the\s+current|the\s+active|current|active)\s+)?window$";
    SWITCH = r"^(?:switch(?:\s+over)?\s+to|go\s+to|jump\s+to)\s+(?:my\s+|the\s+)?(.+)$";
    // Words of what is no window of a program: pages, settings and the like have commands of their own, or none. A name
    // with a dot is an address.
    NOT_A_PROGRAM = r"(?:^|\s)(?:mode|theme|settings?|page|tab|windows?|workspaces?|desktop|screen|sleep|bed|work)(?:\s|$)|\.";
}

pub fn window_control(input: &Input, _: &Context) -> Option<Found> {
    if js::test(&CLOSE, &input.text) {
        return Some(Found {
            score: 0.97,
            slots: json!({ "action": "close" }),
        });
    }
    let name = js_trim(js::captures(&SWITCH, &input.text)?[1]?);
    if js::test(&NOT_A_PROGRAM, name) || name.split(' ').count() > 4 {
        return None;
    }
    // A low score: any command that knows the words better keeps them ("switch to dark mode", "go to youtube.com").
    Some(Found {
        score: 0.6,
        slots: json!({ "action": "switch", "name": name }),
    })
}
