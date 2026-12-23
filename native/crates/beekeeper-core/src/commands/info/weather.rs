//! The weather command: what is asked (general, rain, temperature), of which place and day, and short follow-ups such
//! as "what about tomorrow" (`info/weather.ts`, `lib/weather-phrases.ts`).

use std::sync::LazyLock;

use chrono::Datelike;
use fancy_regex::Regex;
use serde_json::{Value, json};

use super::days::{self, AFTER, BEFORE};
use crate::commands::{Context, Found, Input, words};

const VOCABULARY: [&str; 15] = [
    "weather",
    "forecast",
    "temperature",
    "tomorrow",
    "tonight",
    "today",
    "umbrella",
    "raining",
    "sunday",
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
];

const WEATHER_WORDS: &[&str] = &["weather", "forecast", "forecasts"];
const WEATHER_SUFFIXES: &[&str] = &[
    "forecast",
    "forecasts",
    "report",
    "update",
    "conditions",
    "outlook",
];
const RAIN_WORDS: &[&str] = &[
    "rain",
    "raining",
    "rainy",
    "rains",
    "umbrella",
    "drizzle",
    "drizzling",
    "shower",
    "showers",
    "snow",
    "snowing",
    "snowy",
    "storm",
    "storms",
    "stormy",
    "thunderstorm",
    "thunderstorms",
    "sleet",
    "hail",
];
const TEMPERATURE_WORDS: &[&str] = &["temperature", "temperatures", "temp", "temps"];
const TEMPERATURE_ADJECTIVES: &[&str] = &[
    "hot", "cold", "warm", "cool", "chilly", "freezing", "boiling",
];
const SKY_ADJECTIVES: &[&str] = &["sunny", "cloudy", "windy", "foggy", "humid", "overcast"];
/// Words that make "rain" a question rather than a topic.
const RAIN_FRAME: &[&str] = &[
    "will", "is", "are", "does", "do", "should", "chance", "chances", "any", "going", "gonna",
    "need", "bring", "take",
];
const ADJECTIVE_FRAME_START: &[&str] = &["how", "is", "are", "will"];
/// Words that may surround the keywords of a weather question.
const FILLERS: &[&str] = &[
    "what",
    "how",
    "is",
    "are",
    "will",
    "be",
    "it",
    "the",
    "a",
    "an",
    "going",
    "gonna",
    "to",
    "like",
    "there",
    "do",
    "does",
    "i",
    "need",
    "should",
    "bring",
    "take",
    "my",
    "me",
    "tell",
    "show",
    "give",
    "get",
    "check",
    "see",
    "pull",
    "up",
    "find",
    "out",
    "let",
    "know",
    "for",
    "of",
    "in",
    "at",
    "on",
    "this",
    "next",
    "current",
    "currently",
    "now",
    "and",
    "chance",
    "chances",
    "report",
    "update",
    "conditions",
    "outlook",
    "expected",
    "looking",
    "look",
    "about",
    "any",
    "kind",
    "much",
    "many",
    "again",
    "also",
    "too",
];
const PLACE_PREPOSITIONS: &[&str] = &["in", "at", "for", "near", "around"];
const DANGLING: &[&str] = &[
    "for", "on", "at", "in", "this", "next", "the", "a", "an", "of", "to", "and",
];
/// Places that mean "where I am".
const DEFAULT_PLACES: &[&str] = &[
    "me",
    "here",
    "home",
    "area",
    "my area",
    "my location",
    "my current location",
    "current location",
    "my city",
    "my town",
    "my place",
    "my neighborhood",
    "my neighbourhood",
    "this area",
    "where i am",
    "where i live",
];
/// Words that show a candidate is not a place name.
const NOT_PLACE_WORDS: &[&str] = &[
    "week",
    "weekend",
    "month",
    "hour",
    "hours",
    "minute",
    "minutes",
    "morning",
    "afternoon",
    "evening",
    "night",
    "today",
    "tomorrow",
    "tonight",
    "yesterday",
    "day",
    "days",
    "trip",
    "vacation",
    "holiday",
    "holidays",
    "picnic",
    "party",
    "wedding",
    "game",
    "run",
    "walk",
    "drive",
    "flight",
    "commute",
    "app",
    "apps",
    "channel",
    "station",
    "widget",
    "radar",
    "map",
    "maps",
    "news",
    "weather",
    "forecast",
    "rain",
    "snow",
    "temperature",
    "that",
    "this",
    "it",
    "them",
    "you",
    "we",
    "i",
    "my",
    "our",
    "your",
    "his",
    "her",
    "their",
    "a",
    "an",
    "some",
    "any",
    "no",
    "not",
    "then",
    "so",
    "and",
    "or",
    "but",
    "what",
    "how",
    "why",
    "when",
    "who",
    "which",
    "with",
    "without",
    "be",
    "is",
    "are",
    "was",
    "will",
    "would",
    "could",
    "should",
    "can",
    "do",
    "does",
    "did",
    "have",
    "has",
];
const MAX_PLACE_WORDS: usize = 5;
const MAX_UNMARKED_PLACE_WORDS: usize = 3;

fn regex(pattern: &str) -> Regex {
    Regex::new(pattern).expect("a pattern of the weather command")
}

static APOSTROPHE: LazyLock<Regex> =
    LazyLock::new(|| regex(&format!("{BEFORE}(what|how|it|there|that)'?s{AFTER}")));
static NOISE: LazyLock<Regex> = LazyLock::new(|| {
    regex(&format!(
        "{BEFORE}(?:at the moment|at present|right now|these days|outside|outdoors|out there){AFTER}"
    ))
});
static FOLLOW_UP_LEAD: LazyLock<Regex> =
    LazyLock::new(|| regex(r"^(?:(?:what|how) about|what if(?: it(?: is)?)?)\s+"));
static LEADING_THE: LazyLock<Regex> = LazyLock::new(|| regex(r"^(?:the\s+)+"));
static SPACES: LazyLock<Regex> = LazyLock::new(|| regex(r"\s+"));
static PLACE_SHAPE: LazyLock<Regex> = LazyLock::new(|| regex(r"^[\p{L}\p{N}][\p{L}\p{N} .,'-]*$"));
static DATE: LazyLock<Regex> = LazyLock::new(|| regex(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$"));

/// The place that `raw` names: `Some(None)` for "here" or "near me", `None` when it is no place.
fn clean_place(raw: &str) -> Option<Option<String>> {
    let text = LEADING_THE.replace(raw, "");
    let text = text.trim_matches(|c: char| c.is_whitespace() || c == ',');
    let text = SPACES.replace_all(text, " ").into_owned();
    if DEFAULT_PLACES.contains(&text.as_str()) {
        return Some(None);
    }
    // The length as JavaScript counts it.
    if !(2..=60).contains(&text.encode_utf16().count()) {
        return None;
    }
    if !PLACE_SHAPE.is_match(&text).unwrap_or(false) {
        return None;
    }
    let parts: Vec<&str> = text
        .split(|c: char| c.is_whitespace() || c == ',')
        .filter(|word| !word.is_empty())
        .collect();
    if parts.len() > MAX_PLACE_WORDS || parts.iter().any(|word| NOT_PLACE_WORDS.contains(word)) {
        return None;
    }
    Some(Some(text))
}

/// The text with no noise and its near misses of the words of the weather repaired; true when one was.
fn prepare(text: &str) -> (String, bool) {
    let spaced = APOSTROPHE.replace_all(text, "$1");
    let spaced = NOISE.replace_all(&spaced, " ");
    let tokens: Vec<String> = spaced
        .split(' ')
        .filter(|token| !token.is_empty())
        .map(str::to_string)
        .collect();
    let (tokens, corrected) = words::correct_tokens(&tokens, &VOCABULARY, |_, _| true);
    (tokens.join(" "), corrected)
}

/// The words of what is left, without those that dangle at the end.
fn words_of(text: &str) -> Vec<&str> {
    let mut list: Vec<&str> = text.split(' ').filter(|word| !word.is_empty()).collect();
    strip_dangling(&mut list);
    list
}

fn strip_dangling(list: &mut Vec<&str>) {
    while list.last().is_some_and(|word| DANGLING.contains(word)) {
        list.pop();
    }
}

fn is_keyword(word: &str) -> bool {
    [
        WEATHER_WORDS,
        RAIN_WORDS,
        TEMPERATURE_WORDS,
        TEMPERATURE_ADJECTIVES,
        SKY_ADJECTIVES,
    ]
    .iter()
    .any(|set| set.contains(&word))
}

struct Phrase {
    place: Option<String>,
    day: Option<u32>,
    question: &'static str,
    /// The words are unmistakable ("weather" itself rather than "is it hot").
    sure: bool,
    corrected: bool,
}

/// "weather in paris", "will it rain tomorrow", "how hot is it"; None when the text is no weather question.
fn parse_phrase(text: &str, today: u32) -> Option<Phrase> {
    let (prepared, corrected) = prepare(text);
    let extraction = days::extract_day(&prepared, today);
    if extraction.unreachable {
        return None;
    }
    let mut list = words_of(&extraction.rest);

    let mut place = None;
    let mut named_place = false;
    let preposition = (0..list.len().saturating_sub(1))
        .rev()
        .find(|&at| PLACE_PREPOSITIONS.contains(&list[at]));
    if let Some(at) = preposition {
        place = clean_place(&list[at + 1..].join(" "))?;
        named_place = true;
        list.truncate(at);
        strip_dangling(&mut list);
    }

    // "weather forecast" and "weather report" are just "weather".
    let mut compact: Vec<&str> = Vec::new();
    for word in list {
        if compact.last() != Some(&"weather") || !WEATHER_SUFFIXES.contains(&word) {
            compact.push(word);
        }
    }
    // "paris weather", "weather paris": a few unknown words right next to "weather".
    let unknown: Vec<usize> = (0..compact.len())
        .filter(|&at| !FILLERS.contains(&compact[at]) && !is_keyword(compact[at]))
        .collect();
    if let (Some(&first), Some(&last)) = (unknown.first(), unknown.last()) {
        let contiguous = last - first + 1 == unknown.len();
        let next_to_weather = (first > 0 && compact[first - 1] == "weather")
            || compact.get(last + 1) == Some(&"weather");
        if named_place
            || !contiguous
            || !next_to_weather
            || unknown.len() > MAX_UNMARKED_PLACE_WORDS
        {
            return None;
        }
        place = clean_place(&compact[first..=last].join(" "))?;
        named_place = true;
    }

    let has = |set: &[&str]| compact.iter().any(|word| set.contains(word));
    let weather = has(WEATHER_WORDS);
    let rain = has(RAIN_WORDS);
    let temperature = has(TEMPERATURE_WORDS);
    let hot = has(TEMPERATURE_ADJECTIVES);
    if !(weather || rain || temperature || hot || has(SKY_ADJECTIVES)) {
        return None;
    }
    let mut sure = true;
    if !weather && !temperature {
        if rain {
            let framed = has(RAIN_FRAME);
            if !framed && extraction.day.is_none() && !named_place {
                return None;
            }
            sure = framed;
        } else {
            let framed = compact
                .first()
                .is_some_and(|word| ADJECTIVE_FRAME_START.contains(word));
            if !framed || !compact.contains(&"it") {
                return None;
            }
            sure = false;
        }
    }
    let question = if rain {
        "rain"
    } else if temperature || hot {
        "temperature"
    } else {
        "general"
    };
    Some(Phrase {
        place,
        day: extraction.day,
        question,
        sure,
        corrected,
    })
}

struct FollowUp {
    place: Option<String>,
    day: Option<u32>,
    corrected: bool,
}

/// What only makes sense right after a weather answer: "what about tomorrow", "and in london".
fn parse_follow_up(text: &str, today: u32) -> Option<FollowUp> {
    let (prepared, corrected) = prepare(text);
    let lead = FOLLOW_UP_LEAD.find(&prepared).ok().flatten();
    let body = &prepared[lead.map_or(0, |lead| lead.end())..];
    let extraction = days::extract_day(body, today);
    if extraction.unreachable {
        return None;
    }
    let list = words_of(&extraction.rest);
    let Some(&first) = list.first() else {
        return extraction.day.map(|day| FollowUp {
            place: None,
            day: Some(day),
            corrected,
        });
    };
    let candidate = if PLACE_PREPOSITIONS.contains(&first) {
        list[1..].join(" ")
    } else if lead.is_some() {
        list.join(" ")
    } else {
        return None;
    };
    Some(FollowUp {
        place: Some(clean_place(&candidate).flatten()?),
        day: extraction.day,
        corrected,
    })
}

/// What the turn before asked, when it was answered with the weather.
struct Previous<'a> {
    place: Option<&'a str>,
    day: Option<&'a Value>,
    date: Option<&'a str>,
    question: Option<&'a str>,
}

fn previous<'a>(context: &Context<'a>) -> Option<Previous<'a>> {
    let last = context.turns.last()?;
    if last.command_id.as_deref() != Some("weather") {
        return None;
    }
    let text = |key| last.context.get(key).and_then(Value::as_str);
    Some(Previous {
        place: text("place").filter(|place| !place.is_empty()),
        day: last
            .context
            .get("focusDay")
            .filter(|day| day.as_f64().is_some_and(|day| (0.0..=6.0).contains(&day))),
        date: text("focusDate").filter(|date| DATE.is_match(date).unwrap_or(false)),
        question: last
            .slots
            .get("question")
            .and_then(Value::as_str)
            .filter(|question| ["general", "rain", "temperature"].contains(question)),
    })
}

pub(super) fn weather(input: &Input, context: &Context) -> Option<Found> {
    let today = context
        .zone
        .local(context.now)
        .weekday()
        .num_days_from_sunday();
    if let Some(phrase) = parse_phrase(&input.text, today) {
        let base = if phrase.sure { 0.95 } else { 0.9 };
        let mut slots = json!({ "day": phrase.day.unwrap_or(0), "question": phrase.question });
        if let Some(place) = phrase.place {
            slots["place"] = place.into();
        }
        let score = if phrase.corrected { base - 0.1 } else { base };
        return Some(Found { score, slots });
    }

    let previous = previous(context)?;
    let follow_up = parse_follow_up(&input.text, today)?;
    let day = match (follow_up.day, previous.day) {
        (Some(day), _) => json!(day),
        (None, Some(day)) => day.clone(),
        (None, None) => json!(0),
    };
    let mut slots = json!({ "day": day, "question": previous.question.unwrap_or("general") });
    if follow_up.day.is_none()
        && let Some(date) = previous.date
    {
        slots["date"] = date.into();
    }
    if let Some(place) = follow_up.place.as_deref().or(previous.place) {
        slots["place"] = place.into();
    }
    Some(Found {
        score: if follow_up.corrected { 0.8 } else { 0.9 },
        slots,
    })
}
