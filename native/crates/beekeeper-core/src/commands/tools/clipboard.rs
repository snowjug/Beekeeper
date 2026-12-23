//! What is done with what was copied: rewriting and translating it (`tools/clipboardWriting.ts`), and pasting it, or what
//! is selected, into an app (`tools/pasteInto.ts`).

use std::sync::LazyLock;

use serde_json::{Value, json};

use crate::commands::web::follows_list;
use crate::commands::web::js::{self, Regex, patterns};
use crate::commands::{Context, Found, Input};

/// The words that name each language that can be translated into, and its code (`LANGUAGE_WORDS`).
const LANGUAGE_WORDS: &[(&str, &str)] = &[
    ("english", "en"),
    ("hindi", "hi"),
    ("हिन्दी", "hi"),
    ("हिंदी", "hi"),
    ("spanish", "es"),
    ("español", "es"),
    ("french", "fr"),
    ("français", "fr"),
    ("german", "de"),
    ("deutsch", "de"),
    ("portuguese", "pt"),
    ("português", "pt"),
    ("italian", "it"),
    ("italiano", "it"),
    ("japanese", "ja"),
    ("日本語", "ja"),
    ("chinese", "zh"),
    ("中文", "zh"),
    ("mandarin", "zh"),
    ("simplified chinese", "zh"),
    ("korean", "ko"),
    ("한국어", "ko"),
    ("arabic", "ar"),
    ("العربية", "ar"),
    ("russian", "ru"),
    ("русский", "ru"),
    ("bengali", "bn"),
    ("বাংলা", "bn"),
    ("bangla", "bn"),
    ("tamil", "ta"),
    ("தமிழ்", "ta"),
    ("telugu", "te"),
    ("తెలుగు", "te"),
    ("marathi", "mr"),
    ("मराठी", "mr"),
    ("gujarati", "gu"),
    ("ગુજરાતી", "gu"),
    ("urdu", "ur"),
    ("اردو", "ur"),
];

fn language_of(word: &str) -> Option<&'static str> {
    LANGUAGE_WORDS
        .iter()
        .find(|(name, _)| *name == word)
        .map(|&(_, code)| code)
}

patterns! {
    CLIPBOARD_NOW = r"^(?:(?:my|the)\s+)?(?:clipboard(?:\s+(?:text|contents?))?|copied\s+text|what\s+i(?:'ve|\s+have)?\s+(?:just\s+)?copied)$";
    ITEM = r"^(?:(?:my|the)\s+)?(?:(clipboard)\s+(?:item|entry|number)|item|entry)\s*#?\s*(\d{1,2})$";
}

/// The copy that the words name, and at what score: the clipboard now, or an item of the history's list (a bare "item 2"
/// only right after that list).
fn source_of(what: &str, context: &Context) -> Option<(Value, f64)> {
    if js::test(&CLIPBOARD_NOW, what) {
        return Some((json!({ "kind": "current" }), 0.97));
    }
    let item = js::captures(&ITEM, what)?;
    let named = item[1].is_some();
    let number: u32 = item[2]?.parse().ok().filter(|&number| number >= 1)?;
    if !named && !follows_list(context) {
        return None;
    }
    let score = if named { 0.97 } else { 0.93 };
    Some((json!({ "kind": "item", "number": number }), score))
}

// `clipboard-writing`

/// The words for each tone (`TONE_WORDS`).
const TONE_WORDS: &[(&str, &str)] = &[
    ("polite", "polite"),
    ("politer", "polite"),
    ("politely", "polite"),
    ("formal", "formal"),
    ("formally", "formal"),
    ("friendly", "friendly"),
    ("friendlier", "friendly"),
    ("casual", "casual"),
    ("casually", "casual"),
    ("professional", "professional"),
    ("professionally", "professional"),
    ("short", "shorter"),
    ("shorter", "shorter"),
    ("concise", "shorter"),
    ("simple", "simpler"),
    ("simpler", "simpler"),
    ("simply", "simpler"),
    ("clear", "clearer"),
    ("clearer", "clearer"),
    ("clearly", "clearer"),
];

fn a_tone() -> String {
    let words: Vec<&str> = TONE_WORDS.iter().map(|&(word, _)| word).collect();
    format!("({})", words.join("|"))
}

static SUMMARIZE: LazyLock<[Regex; 2]> = LazyLock::new(|| {
    [
        r"^(?:summari[sz]e|sum\s+up|tl\s*;?\s*dr(?:\s+of)?)\s+(.+)$",
        r"^(?:(?:give|show|get)\s+me\s+)?(?:a\s+)?(?:(?:short|quick|brief)\s+)?summary\s+of\s+(.+)$",
    ]
    .map(js::regex)
});
static PROOFREAD: LazyLock<[Regex; 2]> = LazyLock::new(|| {
    [
        r"^proof\s*-?\s*read\s+(.+)$",
        r"^(?:fix|correct|check)\s+(?:the\s+)?(?:grammar|spelling|typos|spelling\s+and\s+grammar|grammar\s+and\s+spelling)\s+(?:of|in|on)\s+(.+)$",
    ]
    .map(js::regex)
});
static REWRITE: LazyLock<Regex> = LazyLock::new(|| {
    js::regex(&format!(
        r"^(?:rewrite|reword|rephrase)\s+(.+?)(?:\s+(?:(?:to\s+(?:be|sound)|so\s+(?:that\s+)?it\s+(?:is|sounds)|and\s+make\s+it)\s+)?(?:more\s+)?{})?$",
        a_tone()
    ))
});
static MAKE: LazyLock<Regex> = LazyLock::new(|| {
    js::regex(&format!(
        r"^make\s+(.+?)\s+(?:(?:sound|read)\s+)?(?:more\s+)?{}$",
        a_tone()
    ))
});
patterns! {
    TRANSLATE = r"^translate\s+(.+?)(?:\s+(?:in)?to\s+(.+)|\s+in\s+(.+))?$";
    CHANGE_TO = r"^(shorten|simplify|clarify)\s+(.+)$";
    LANGUAGE_AFTER = r"\s+language$";
}

/// The task that the words ask for (`asked`), and what they call the copy. A language that is not said, or not known, is
/// a task of its own, which asks for one.
fn asked(text: &str) -> Option<(Value, &str)> {
    let group = |pattern: &Regex| js::captures(pattern, text).and_then(|found| found[1]);
    if let Some(what) = SUMMARIZE.iter().find_map(group) {
        return Some((json!({ "kind": "summarize" }), what));
    }
    if let Some(what) = PROOFREAD.iter().find_map(group) {
        return Some((json!({ "kind": "proofread" }), what));
    }
    if let Some(found) = js::captures(&TRANSLATE, text) {
        let word = found[2].or(found[3]);
        let to = word.and_then(|word| {
            let word = word.trim_end_matches(['.', '?', '!']);
            language_of(js::replace_first(&LANGUAGE_AFTER, word, "").trim())
        });
        let task = match to {
            Some(to) => json!({ "kind": "translate", "to": to }),
            None => json!({ "kind": "language", "word": word }),
        };
        return Some((task, found[1]?));
    }
    let rewrite = |tone: Option<&str>| json!({ "kind": "rewrite", "tone": tone });
    if let Some(change) = js::captures(&CHANGE_TO, text) {
        let tone = match change[1]? {
            "shorten" => "shorter",
            "simplify" => "simpler",
            _ => "clearer",
        };
        return Some((rewrite(Some(tone)), change[2]?));
    }
    let found = js::captures(&REWRITE, text).or_else(|| js::captures(&MAKE, text))?;
    let tone = found[2].and_then(|said| {
        TONE_WORDS
            .iter()
            .find(|&&(word, _)| word == said)
            .map(|&(_, tone)| tone)
    });
    Some((rewrite(tone), found[1]?))
}

pub(super) fn clipboard_writing(input: &Input, context: &Context) -> Option<Found> {
    let (task, what) = asked(&input.text)?;
    let (source, score) = source_of(what, context)?;
    let slots = if task["kind"] == "language" {
        task
    } else {
        json!({ "kind": "task", "task": task, "source": source })
    };
    Some(Found { score, slots })
}

// `paste-into`

patterns! {
    PASTE = r"^(?:paste|put|insert|send|type)\s+(.+?)\s+(?:in\s+to|into|in|to)\s+(?:the\s+|my\s+)?(.+?)(?:\s+(?:app|window|program))?$";
    // What is selected, in the app named after "from" or "in", or in the window that was in front.
    SELECTION = r"^(?:copy|send|put|paste|take)\s+(?:(?:the|my|this)\s+)?(?:(?:selected|highlighted)\s+(?:text|words?)|selection|what\s+i(?:'ve|\s+have)?\s+(?:just\s+)?(?:selected|highlighted))(?:\s+(?:from|in)\s+(?:the\s+)?(.+?)(?:\s+(?:app|window|program))?)?\s+(?:in\s+to|into|in|to)\s+(?:the\s+|my\s+)?(.+?)(?:\s+(?:app|window|program))?$";
    THIS_WINDOW = r"^(?:here|this(?:\s+(?:app|window|program))?)$";
    // A place of Beekeeper's own or a second thing to do, and not an app.
    NOT_AN_APP = r"^(?:clipboard(?:\s+history)?|history|notes?|a\s+(?:file|note))$|\s(?:and|then)\s|,";
}

/// The app that words name (`appNamed`), or None when they name none.
fn app_named(words: &str) -> Option<&str> {
    let app = words.trim_end_matches(['.', '?', '!']).trim();
    (!app.is_empty() && !js::test(&NOT_AN_APP, app) && language_of(app).is_none()).then_some(app)
}

/// The words as a paste of what is selected (`selectionSlots`).
fn selection_slots(text: &str) -> Option<Value> {
    let found = js::captures(&SELECTION, text)?;
    let app = app_named(found[2]?)?;
    let from = match found[1].map(str::trim) {
        Some(named) if !js::test(&THIS_WINDOW, named) => Some(app_named(named)?),
        _ => None,
    };
    Some(json!({ "app": app, "source": { "kind": "selection", "from": from } }))
}

pub(super) fn paste_into(input: &Input, context: &Context) -> Option<Found> {
    if let Some(slots) = selection_slots(&input.text) {
        return Some(Found { score: 0.97, slots });
    }
    let found = js::captures(&PASTE, &input.text)?;
    let (source, score) = source_of(found[1]?, context)?;
    let app = app_named(found[2]?)?;
    Some(Found {
        score,
        slots: json!({ "app": app, "source": source }),
    })
}
