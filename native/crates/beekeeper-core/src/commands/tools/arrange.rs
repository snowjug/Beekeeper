//! Arranging windows (`tools/arrangeWindows.ts` with `shared/hive/tools/windows/grammar.ts`): which windows are to take
//! which places, and putting them back.

use std::sync::LazyLock;

use serde_json::{Value, json};

use crate::commands::web::js::{self, Regex, patterns};
use crate::commands::{Context, Found, Input};

/// How long after an arrangement a bare "undo" is taken to be about it.
const FOLLOW_UP_MS: i64 = 30 * 60 * 1000;
/// How many programs one request may name.
const MAX_NAMED_APPS: usize = 4;
/// Words that are never the name of a program.
const NOT_NAMES: [&str; 16] = [
    "this",
    "that",
    "it",
    "my",
    "the",
    "all",
    "everything",
    "window",
    "windows",
    "app",
    "apps",
    "program",
    "programs",
    "them",
    "these",
    "those",
];

/// "this window", "the current app".
macro_rules! this_window {
    () => {
        r"(?:this|the\s+current|my\s+current|the\s+active|current)(?:\s+(?:window|app|program))?"
    };
}
macro_rules! a_place {
    () => {
        r"((?:top|upper|bottom|lower|left|right|middle|center|centre)(?:[\s-]+(?:left|right|half|side|corner|quarter|third|two\s+thirds|two-thirds|1\/3|2\/3))*)"
    };
}
macro_rules! names {
    () => {
        r"([a-z0-9][a-z0-9 .+#'&,-]{1,60}?)"
    };
}
macro_rules! a_tiling {
    () => {
        r"(side\s+by\s+side|next\s+to\s+each\s+other|horizontally|in\s+columns|stacked|on\s+top\s+of\s+each\s+other|vertically|in\s+a\s+stack|in\s+rows|in\s+a\s+grid|as\s+a\s+grid|in\s+a\s+tile|tiled|in\s+a\s+cascade|cascaded|as\s+a\s+cascade|cascade)"
    };
}

static PLACES: LazyLock<[(Regex, &str); 14]> = LazyLock::new(|| {
    [
        (
            r"^(?:top|upper)[\s-]+left(?:\s+(?:corner|quarter))?$",
            "top-left",
        ),
        (
            r"^(?:top|upper)[\s-]+right(?:\s+(?:corner|quarter))?$",
            "top-right",
        ),
        (
            r"^(?:bottom|lower)[\s-]+left(?:\s+(?:corner|quarter))?$",
            "bottom-left",
        ),
        (
            r"^(?:bottom|lower)[\s-]+right(?:\s+(?:corner|quarter))?$",
            "bottom-right",
        ),
        (
            r"^left\s+two\s+thirds$|^left\s+2\/3$|^left\s+two-thirds$",
            "left-two-thirds",
        ),
        (
            r"^right\s+two\s+thirds$|^right\s+2\/3$|^right\s+two-thirds$",
            "right-two-thirds",
        ),
        (r"^left\s+third$|^left\s+1\/3$", "left-third"),
        (r"^(?:middle|center|centre)\s+third$", "middle-third"),
        (r"^right\s+third$|^right\s+1\/3$", "right-third"),
        (r"^(?:top|upper)(?:\s+half)?$", "top"),
        (r"^(?:bottom|lower)(?:\s+half)?$", "bottom"),
        (r"^left(?:\s+(?:half|side))?$", "left"),
        (r"^right(?:\s+(?:half|side))?$", "right"),
        (r"^(?:the\s+)?(?:center|centre|middle)$", "center"),
    ]
    .map(|(pattern, place)| (js::regex(pattern), place))
});

static TILINGS: LazyLock<[(Regex, &str); 4]> = LazyLock::new(|| {
    [
        (
            r"^(?:side\s+by\s+side|next\s+to\s+each\s+other|horizontally|in\s+columns)$",
            "side-by-side",
        ),
        (
            r"^(?:stacked|on\s+top\s+of\s+each\s+other|vertically|in\s+a\s+stack|in\s+rows)$",
            "stacked",
        ),
        (
            r"^(?:in\s+a\s+grid|as\s+a\s+grid|in\s+a\s+tile|tiled)$",
            "grid",
        ),
        (
            r"^(?:in\s+a\s+cascade|cascaded|as\s+a\s+cascade|cascade)$",
            "cascade",
        ),
    ]
    .map(|(pattern, tiling)| (js::regex(pattern), tiling))
});

static PUT_BACK: LazyLock<[Regex; 6]> = LazyLock::new(|| {
    [
        r"^put\s+(?:my\s+|the\s+)?windows\s+back(?:\s+(?:where\s+they\s+were|as\s+they\s+were|the\s+way\s+they\s+were))?$",
        r"^put\s+(?:this|that|the\s+last)\s+window\s+back$",
        r"^undo\s+(?:the\s+|my\s+|that\s+)?(?:window\s+)?(?:arrangement|layout|snap|snapping|tiling|window\s+(?:moves?|changes?|layout|arrangement))$",
        r"^undo\s+(?:the\s+)?(?:last\s+)?window\s+(?:snap|move|arrangement|layout)$",
        r"^restore\s+(?:my\s+)?(?:window\s+)?(?:layout|arrangement)$",
        r"^put\s+everything\s+back\s+where\s+it\s+was$",
    ]
    .map(js::regex)
});

patterns! {
    SNAP_THIS = concat!(r"^(?:snap|put|move|dock|place|send|set)\s+", this_window!(), r"\s+(?:to\s+|on\s+|in\s+|at\s+|into\s+)?(?:the\s+)?", a_place!(), "$");
    SNAP_SHORT = concat!(r"^snap\s+(?:(?:", this_window!(), r"|(?:window|app|program))\s+)?(?:to\s+)?(?:the\s+)?", a_place!(), "$");
    SNAP_APP = concat!(r"^snap\s+", names!(), r"\s+(?:to\s+|on\s+)?(?:the\s+)?", a_place!(), "$");
    CENTER_THIS = concat!(r"^(?:center|centre)\s+(?:", this_window!(), r"|the\s+window)?$");
    STATE_THIS = concat!(r"^(maximi[sz]e|minimi[sz]e|restore)\s+(?:", this_window!(), r"|the\s+window)$");
    STATE_APP = concat!(r"^(maximi[sz]e|minimi[sz]e)\s+", names!(), "$");
    MINIMIZE_ALL = r"^minimi[sz]e\s+(?:everything|all(?:\s+(?:of\s+)?(?:my\s+|the\s+)?(?:open\s+)?(?:windows|apps|programs)?)?|(?:my\s+|the\s+)?(?:open\s+)?(?:windows|apps|programs))$";
    MONITOR = concat!(r"^(?:move|send|put|throw|push|take)\s+", this_window!(), r"\s+to\s+(?:my\s+|the\s+)?(?:(other|next|previous|last|second|left|right)\s+)?(?:monitor|screen|display)$");
    TILE_ALL = concat!(r"^(?:tile|arrange|organi[sz]e|line\s+up|lay\s+out)\s+(?:all\s+(?:of\s+)?)?(?:my\s+|the\s+)?(?:open\s+)?(?:windows|apps|programs)(?:\s+", a_tiling!(), ")?$");
    TILE_SHORT = r"^(cascade|stack)\s+(?:all\s+(?:of\s+)?)?(?:my\s+|the\s+)?(?:open\s+)?(?:windows|apps|programs)$";
    TILE_NAMED = concat!(r"^(?:put|place|show|arrange|line\s+up|tile|open)\s+", names!(), r"\s+", a_tiling!(), "$");
    BETWEEN_NAMES = r"\s*(?:,|\band\b|&)\s*";
    ONLY_DIGITS = r"^[\d\s]+$";
    ENDS_WITH_A_PREPOSITION = r"(?:^|\s)(?:to|on|at|in|into)$";
    BARE_UNDO = r"^(?:undo|undo\s+that|undo\s+it|put\s+(?:it|them)\s+back)$";
}

fn named_in(list: &[(Regex, &'static str)], words: &str) -> Option<&'static str> {
    let text = js::single_spaces(words.trim());
    list.iter()
        .find(|(pattern, _)| js::test(pattern, &text))
        .map(|&(_, name)| name)
}

/// One to four programs from "chrome, code and notepad"; None when what is there is no list of names.
fn names_of(words: &str) -> Option<Vec<&str>> {
    let parts: Vec<&str> = js::split(&BETWEEN_NAMES, words)
        .into_iter()
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .collect();
    if parts.is_empty() || parts.len() > MAX_NAMED_APPS {
        return None;
    }
    let is_name = |part: &&str| {
        (2..=30).contains(&part.len())
            && !js::test(&ONLY_DIGITS, part)
            && !part.split(' ').any(|word| NOT_NAMES.contains(&word))
            // A short name takes the "to" of "snap x to the left" into itself: that is no name.
            && !js::test(&ENDS_WITH_A_PREPOSITION, part)
    };
    parts.iter().all(is_name).then_some(parts)
}

/// The slots of the words that ask for windows to be arranged or put back (`parseArrange`), or None.
fn parse_arrange(text: &str) -> Option<Value> {
    let words = js::single_spaces(text.trim());
    let arrange = |operation: Value, subject: Value| {
        Some(json!({
            "action": "arrange",
            "request": { "operation": operation, "subject": subject },
        }))
    };
    let snap = |place: &str| json!({ "kind": "snap", "where": place });
    let state = |state: &str| json!({ "kind": "state", "state": state });
    let tile = |how: &str| json!({ "kind": "tile", "how": how });
    let this = || json!({ "kind": "this" });
    let all = || json!({ "kind": "all" });
    let apps = |names: Vec<&str>| json!({ "kind": "apps", "names": names });

    if PUT_BACK.iter().any(|pattern| js::test(pattern, &words)) {
        return Some(json!({ "action": "undo" }));
    }
    if let Some(found) = js::captures(&MONITOR, &words) {
        // "other" is the next one, as is no word at all ("to my monitor").
        let to = match found[1] {
            None | Some("other") => "next",
            Some(to) => to,
        };
        return arrange(json!({ "kind": "monitor", "to": to }), this());
    }
    if js::test(&CENTER_THIS, &words) {
        return arrange(snap("center"), this());
    }
    for pattern in [&SNAP_THIS, &SNAP_SHORT] {
        let place = js::captures(pattern, &words).and_then(|found| named_in(&*PLACES, found[1]?));
        if let Some(place) = place {
            return arrange(snap(place), this());
        }
    }
    if let Some(found) = js::captures(&SNAP_APP, &words)
        && let (Some(names), Some(place)) = (names_of(found[1]?), named_in(&*PLACES, found[2]?))
    {
        return arrange(snap(place), apps(names));
    }
    if let Some(found) = js::captures(&STATE_THIS, &words) {
        let verb = found[1]?;
        let to = if verb.starts_with("maxi") {
            "maximize"
        } else if verb.starts_with("mini") {
            "minimize"
        } else {
            "restore"
        };
        return arrange(state(to), this());
    }
    if js::test(&MINIMIZE_ALL, &words) {
        return arrange(state("minimize"), all());
    }
    if let Some(found) = js::captures(&STATE_APP, &words)
        && let Some(names) = names_of(found[2]?)
    {
        let to = if found[1]?.starts_with("maxi") {
            "maximize"
        } else {
            "minimize"
        };
        return arrange(state(to), apps(names));
    }
    if let Some(found) = js::captures(&TILE_ALL, &words) {
        let how = found[1].and_then(|said| named_in(&*TILINGS, said));
        return arrange(tile(how.unwrap_or("grid")), all());
    }
    if let Some(found) = js::captures(&TILE_SHORT, &words) {
        let how = if found[1]? == "cascade" {
            "cascade"
        } else {
            "stacked"
        };
        return arrange(tile(how), all());
    }
    let found = js::captures(&TILE_NAMED, &words)?;
    let names = names_of(found[1]?)?;
    let how = named_in(&*TILINGS, found[2]?)?;
    if names.len() < 2 {
        return None;
    }
    arrange(tile(how), apps(names))
}

pub(super) fn arrange_windows(input: &Input, context: &Context) -> Option<Found> {
    if let Some(slots) = parse_arrange(&input.text) {
        return Some(Found { score: 0.97, slots });
    }
    // A bare "undo" is about the windows only right after they were arranged.
    let after_arranging = context.turns.last().is_some_and(|last| {
        last.command_id.as_deref() == Some("arrange-windows")
            && context.now - last.at <= FOLLOW_UP_MS
    });
    (after_arranging && js::test(&BARE_UNDO, &input.text)).then(|| Found {
        score: 0.95,
        slots: json!({ "action": "undo" }),
    })
}
