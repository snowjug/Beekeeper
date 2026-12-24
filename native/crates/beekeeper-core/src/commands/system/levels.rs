//! The volume and the brightness: levels from 0 to 100 (`system-control/levels.ts`, `volume.ts`, `brightness.ts`). Every
//! word of the request must belong to the grammar, so "the volume of a sphere" is no volume command.

use std::sync::LazyLock;

use fancy_regex::{Captures, Regex};
use serde_json::{Value, json};

use crate::commands::{Context, Found, Input, words};

struct Vocabulary {
    /// Pattern (no anchors) of the thing being adjusted.
    noun: &'static str,
    /// Plain words of it: a near miss is read as the word.
    typo_words: &'static [&'static str],
    /// Words that mean a direction on their own, with that direction.
    comparatives: &'static [(&'static str, &'static str)],
    /// Pattern of the objects of "make ... <comparative>" besides it, this and that.
    objects: Option<&'static str>,
    /// Verbs that carry the direction themselves.
    implied_verbs: &'static [(&'static str, &'static str)],
    /// Whether "turn it up" is meant of this level.
    pronoun_turn: bool,
    /// "loud" for "how loud is it".
    how: &'static str,
}

/// Points that a plain "volume up" moves the level.
const DEFAULT_STEP: f64 = 10.0;

const ART: &str = r"(?:(?:the|my|our)\s+)?";
const SOFTENER: &str =
    r"(?:\s+(?:a\s+(?:little\s+)?(?:bit|little|lot)|slightly|some|a\s+notch|more))?";
/// "by 20", "20 percent": the number is # by then.
const AMOUNT: &str = r"(?:\s+(?:by\s+)?#(?:\s+(?:percent|points?))?)?";
const SET_VERB: &str = r"(?:(?:set|change|adjust|make|put|bring|turn)\s+)?";
const NAMED: &str = "max|maximum|full|half|min|minimum|lowest|highest|zero";

fn named_level(name: &str) -> u32 {
    match name {
        "max" | "maximum" | "full" | "highest" => 100,
        "half" => 50,
        _ => 0,
    }
}

fn regex(pattern: &str) -> Regex {
    Regex::new(pattern).expect("a pattern of a level")
}

fn captures<'t>(pattern: &Regex, text: &'t str) -> Option<Captures<'t, str>> {
    pattern.captures(text).ok().flatten()
}

/// The first of these groups that took part in the match.
fn group<'t>(found: &Captures<'t, str>, names: &[&str]) -> Option<&'t str> {
    names
        .iter()
        .find_map(|name| found.name(name))
        .map(|part| part.as_str())
}

struct Parser {
    vocabulary: &'static Vocabulary,
    set_number: Regex,
    set_named: Regex,
    step: Regex,
    comparative: Regex,
    pronoun_turn: Option<Regex>,
    implied: Option<Regex>,
    query: Regex,
}

fn keys(words: &[(&str, &str)]) -> String {
    words
        .iter()
        .map(|(word, _)| *word)
        .collect::<Vec<_>>()
        .join("|")
}

impl Parser {
    fn new(vocabulary: &'static Vocabulary) -> Parser {
        let noun = format!("{ART}{}", vocabulary.noun);
        let how = vocabulary.how;
        let comparatives = keys(vocabulary.comparatives);
        let objects = match vocabulary.objects {
            Some(objects) => format!("it|this|that|{objects}"),
            None => "it|this|that".to_string(),
        };
        let implied = keys(vocabulary.implied_verbs);
        Parser {
            vocabulary,
            set_number: regex(&format!(
                r"^{SET_VERB}{noun}(?:\s+(?:to|at))?\s+#(?:\s+percent)?$|^(?:turn|bring|crank)\s+{noun}\s+(?:up|down)\s+to\s+#(?:\s+percent)?$"
            )),
            set_named: regex(&format!(
                r"^{SET_VERB}{noun}\s+(?:to|at)\s+(?<named>{NAMED})$|^(?<named2>{NAMED})\s+{noun}$"
            )),
            step: regex(&format!(
                r"^(?:(?:turn|crank|bump|pump|bring|take)\s+(?<d1>up|down)\s+{noun}|(?<d2>increase|raise|boost|lower|decrease|reduce|drop|lessen)\s+{noun}|(?:(?:turn|crank|bump|pump|bring|take|make|set)\s+)?{noun}\s+(?<d3>up|down|higher|lower|{comparatives})){SOFTENER}{AMOUNT}$"
            )),
            comparative: regex(&format!(
                r"^(?:(?:make|turn|get)\s+(?:{objects})\s+)?(?:(?:a\s+(?:little\s+)?(?:bit|little)|much|slightly|way)\s+)?(?<c>{comparatives})$"
            )),
            pronoun_turn: vocabulary.pronoun_turn.then(|| {
                regex(&format!(
                    r"^(?:turn|crank|bump|bring|take|pump)\s+(?:it|this|that)\s+(?<d>up|down){SOFTENER}{AMOUNT}$"
                ))
            }),
            implied: (!implied.is_empty()).then(|| {
                regex(&format!(
                    r"^(?<v>{implied})(?:\s+(?:{objects}))?{SOFTENER}{AMOUNT}$"
                ))
            }),
            query: regex(&format!(
                r"^(?<lead>(?:what(?:'s|s)?|what\s+is|how\s+{how}\s+is|tell\s+me|show\s+me|check|get|read\s+out)\s+)?{ART}(?<current>current\s+)?{noun}(?:\s+(?:level|setting))?(?:\s+(?:right\s+)?(?:now|currently|at|set\s+to))?$"
            )),
        }
    }

    fn direction(&self, word: &str) -> &'static str {
        if let Some((_, direction)) = self
            .vocabulary
            .comparatives
            .iter()
            .find(|(w, _)| *w == word)
        {
            direction
        } else if matches!(word, "up" | "higher" | "increase" | "raise" | "boost") {
            "up"
        } else {
            "down"
        }
    }

    /// One reading of the text as it is.
    fn read(&self, text: &str) -> Option<Found> {
        let (shaped, value) = prepare(text)?;
        let amount = clamp_percent(value.unwrap_or(DEFAULT_STEP)).max(1);
        let step = |score, direction: &str| {
            found(
                score,
                json!({ "action": "step", "direction": direction, "amount": amount }),
            )
        };
        let set = |percent| found(0.95, json!({ "action": "set", "percent": percent }));

        if let Some(value) = value
            && self.set_number.is_match(&shaped).unwrap_or(false)
        {
            return Some(set(clamp_percent(value)));
        }
        if let Some(named) = captures(&self.set_named, &shaped)
            && let Some(level) = group(&named, &["named", "named2"])
        {
            return Some(set(named_level(level)));
        }
        if let Some(stepped) = captures(&self.step, &shaped)
            && let Some(word) = group(&stepped, &["d1", "d2", "d3"])
        {
            return Some(step(0.95, self.direction(word)));
        }
        if let Some(turned) = self
            .pronoun_turn
            .as_ref()
            .and_then(|p| captures(p, &shaped))
            && let Some(word) = group(&turned, &["d"])
        {
            return Some(step(0.92, self.direction(word)));
        }
        if let Some(compared) = captures(&self.comparative, &shaped)
            && let Some(word) = group(&compared, &["c"])
        {
            return Some(step(0.92, self.direction(word)));
        }
        if let Some(implied) = self.implied.as_ref().and_then(|p| captures(p, &shaped))
            && let Some(verb) = group(&implied, &["v"])
        {
            let direction = self
                .vocabulary
                .implied_verbs
                .iter()
                .find(|(v, _)| *v == verb)
                .map_or("down", |(_, direction)| direction);
            return Some(step(0.92, direction));
        }
        let asked = captures(&self.query, &shaped)?;
        let explicit = asked.name("lead").is_some() || asked.name("current").is_some();
        Some(found(
            if explicit { 0.9 } else { 0.7 },
            json!({ "action": "get" }),
        ))
    }

    fn parse(&self, text: &str) -> Option<Found> {
        if let Some(exact) = self.read(text) {
            return Some(exact);
        }
        // A misspelt noun still counts, but a little less than the exact spelling.
        let tokens: Vec<String> = text.split_whitespace().map(str::to_string).collect();
        let (tokens, corrected) =
            words::correct_tokens(&tokens, self.vocabulary.typo_words, |_, _| true);
        if !corrected {
            return None;
        }
        let mut repaired = self.read(&tokens.join(" "))?;
        repaired.score = repaired.score.min(0.85);
        Some(repaired)
    }
}

fn found(score: f64, slots: Value) -> Found {
    Found { score, slots }
}

static PERCENT_SIGN: LazyLock<Regex> = LazyLock::new(|| regex(r"([0-9])\s*%"));

/// "set volume two thirty": "to" as it is often heard, before the number of the level. A number on its own ("volume
/// two") stays one.
static HEARD_TO: LazyLock<Regex> = LazyLock::new(|| {
    regex(
        r"\b(volume|sound|brightness|level)\s+(?:two|too)\s+(?=(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|a\s+hundred|hundred|[0-9]+)\b)",
    )
});

/// The text with its one number as "#", and that number. None when it has two ("volume 40 50").
fn prepare(text: &str) -> Option<(String, Option<f64>)> {
    let heard = HEARD_TO.replace_all(text, "$1 to ");
    let spelled = PERCENT_SIGN
        .replace_all(&heard, "$1 percent")
        .replace('%', " percent ");
    let tokens: Vec<String> = spelled.split_whitespace().map(str::to_string).collect();
    let Some(number) = words::find_number(&tokens, 0) else {
        return Some((tokens.join(" "), None));
    };
    let mut shaped = tokens[..number.start].to_vec();
    shaped.push("#".to_string());
    shaped.extend_from_slice(&tokens[number.end..]);
    match words::find_number(&shaped, 0) {
        Some(_) => None,
        None => Some((shaped.join(" "), Some(number.value))),
    }
}

fn clamp_percent(value: f64) -> u32 {
    value.round().clamp(0.0, 100.0) as u32
}

static VOLUME: LazyLock<Parser> = LazyLock::new(|| {
    Parser::new(&Vocabulary {
        noun: r"volume(?:\s+level)?",
        typo_words: &["volume"],
        comparatives: &[("louder", "up"), ("quieter", "down"), ("softer", "down")],
        objects: None,
        implied_verbs: &[],
        pronoun_turn: true,
        how: "loud",
    })
});

static BRIGHTNESS: LazyLock<Parser> = LazyLock::new(|| {
    Parser::new(&Vocabulary {
        noun: r"(?:(?:screen|display|monitor|laptop)\s+)?brightness(?:\s+level)?",
        typo_words: &["brightness"],
        comparatives: &[("brighter", "up"), ("dimmer", "down"), ("darker", "down")],
        objects: Some(
            r"(?:(?:the|my)\s+)?(?:(?:laptop|computer|pc)\s+)?(?:screen|display|monitor)",
        ),
        implied_verbs: &[("dim", "down"), ("brighten", "up")],
        pronoun_turn: false,
        how: "bright",
    })
});

// Things that can be muted: "mute my pc" is fine, "turn off my pc" is the power command.
static MUTE: LazyLock<Regex> = LazyLock::new(|| {
    regex(
        r"^(?<un>un\s?)?mute(?:\s+(?:the\s+|my\s+)?(?:volume|sound|audio|speakers?|pc|computer|laptop|system))?$",
    )
});
static TURN_SOUND: LazyLock<[Regex; 3]> = LazyLock::new(|| {
    let sound = r"(?:the\s+|my\s+)?(?:volume|sound|audio|speakers?)";
    [
        // "turn the sound off", and said shorter: "sound off", "volume on".
        format!(r"^(?:(?:turn|switch)\s+)?{sound}\s+(?<state>off|on)$"),
        format!(r"^(?:turn|switch)\s+(?<state>off|on)\s+{sound}$"),
        // "volume mute", "speakers unmute".
        format!(r"^{sound}\s+(?<un>un\s?)?mute$"),
    ]
    .map(|pattern| regex(&pattern))
});

fn mute(text: &str) -> Option<&'static str> {
    let action = |found: Captures<'_, str>| {
        if found.name("un").is_none() {
            "mute"
        } else {
            "unmute"
        }
    };
    if let Some(found) = captures(&MUTE, text).or_else(|| captures(&TURN_SOUND[2], text)) {
        return Some(action(found));
    }
    let state = TURN_SOUND[..2]
        .iter()
        .find_map(|pattern| captures(pattern, text))?
        .name("state")?
        .as_str();
    Some(if state == "off" { "mute" } else { "unmute" })
}

pub(super) fn volume(input: &Input, _: &Context) -> Option<Found> {
    if let Some(action) = mute(&input.text) {
        let score = if action == "unmute" { 0.95 } else { 0.92 };
        return Some(found(score, json!({ "action": action })));
    }
    VOLUME.parse(&input.text)
}

pub(super) fn brightness(input: &Input, _: &Context) -> Option<Found> {
    BRIGHTNESS.parse(&input.text)
}
