//! `src/main/commands/productivity/reminder.ts`.

use serde_json::{Value, json};

use super::scheduled::{CANCEL_VERBS, REMINDER, parse_manage};
use super::shared::{
    find_answered_time, find_day_word, find_repetition, find_schedule_time, match_set_verb, number,
    pending_question, remaining_text,
};
use crate::commands::time::{Unmarked, word_at};
use crate::commands::web::js::{self, patterns};
use crate::commands::words::match_leading_verb;
use crate::commands::{Context, Found, Input};

const SET_VERBS: &[&str] = &["set", "create", "add", "make", "schedule", "new", "put"];
const FILLERS: &[&str] = &[
    "me", "a", "an", "the", "my", "new", "another", "quick", "one",
];

/// Where the rest of the sentence starts after "remind me" or "set a reminder".
struct Lead {
    from: usize,
    exact: bool,
    explicit: bool,
}

fn leading_reminder(text: &str, tokens: &[String]) -> Option<Lead> {
    if let Some(remind) = match_leading_verb(text, &["remind"]) {
        return (word_at(tokens, 1) == "me").then_some(Lead {
            from: 2,
            exact: remind.exact,
            explicit: true,
        });
    }

    let verb = match_set_verb(text, SET_VERBS);
    let mut index = usize::from(verb.is_some());
    while FILLERS.contains(&word_at(tokens, index)) {
        index += 1;
    }
    let noun = word_at(tokens, index);
    if !REMINDER.is_singular(noun) {
        return None;
    }
    Some(Lead {
        from: index + 1,
        exact: verb.unwrap_or(true) && REMINDER.is_exact(noun),
        explicit: verb.is_some(),
    })
}

/// `slots` with `day` when it is known.
fn with_day(mut slots: Value, day: Option<&str>) -> Value {
    if let Some(day) = day {
        slots["day"] = Value::from(day);
    }
    slots
}

/// Answers to "What should I remind you about?" and "When should I remind you?".
fn match_answer(input: &Input, context: &Context) -> Option<Found> {
    if let Some(asked) = pending_question(context, "reminder", "reminder-text") {
        // An answer that is only politeness ("thank you") is the text as it was said.
        let answer = if input.text.is_empty() {
            input.raw.trim().to_string()
        } else {
            remaining_text(&input.raw, &input.tokens, &[])
        };
        if answer.is_empty() {
            return None;
        }
        let slots = match asked.get("at").filter(|at| at.is_number()) {
            Some(at) => json!({ "text": answer, "at": at }),
            None => with_day(
                json!({ "problem": "missing-time", "text": answer }),
                asked.get("day").and_then(Value::as_str),
            ),
        };
        return Some(Found { score: 0.5, slots });
    }

    let asked = pending_question(context, "reminder", "reminder-time")?;
    let text = asked.get("text").and_then(Value::as_str)?;
    let day = asked.get("day").and_then(Value::as_str);
    let at = find_answered_time(input, context, day, Unmarked::Next)
        .or_else(|| part_of_day_answered(&input.text, context, day))?;
    Some(Found {
        score: 0.6,
        slots: json!({ "text": text, "at": number(at) }),
    })
}

/// A part of a day as the whole answer ("tonight", "tomorrow morning", "in the evening"), or "tomorrow" alone, at the
/// hour that it most often means; the reminder's card says which time it is.
fn part_of_day_answered(text: &str, context: &Context, day: Option<&str>) -> Option<f64> {
    let text = text.strip_prefix("make it ").unwrap_or(text);
    let found = js::captures(&PART_OF_DAY, text)?;
    let group = |at: usize| found.get(at).copied().flatten();
    let part = group(2).unwrap_or("morning");
    let named = group(3).or_else(|| match group(1) {
        Some("this") => Some("today"),
        Some(day) => Some(day),
        None if part == "tonight" => Some(part),
        None => day,
    });
    let hour = match part {
        "morning" => "9 am",
        "afternoon" => "3 pm",
        "evening" => "6 pm",
        _ => "8 pm",
    };
    let words: Vec<String> = named
        .into_iter()
        .chain(["at"])
        .chain(hour.split(' '))
        .map(str::to_string)
        .collect();
    find_schedule_time(&words, context, Unmarked::Next, false).map(|found| found.at)
}

patterns! {
    PART_OF_DAY = r"^(?:(?:in|at|for|by) )?(?:(today|tomorrow|this) )?(?:(?:in|at) )?(?:the )?(morning|afternoon|evening|night|tonight)$|^(tomorrow)$";
}

pub(super) fn match_reminder(input: &Input, context: &Context) -> Option<Found> {
    let Input { raw, text, tokens } = input;
    if text.is_empty() {
        return match_answer(input, context);
    }
    if let Some(manage) = parse_manage(text, &REMINDER, CANCEL_VERBS) {
        return Some(manage.found(0.94));
    }
    let Some(lead) = leading_reminder(text, tokens) else {
        return match_answer(input, context);
    };

    let rest = tokens.get(lead.from..).unwrap_or_default();
    let time = find_schedule_time(rest, context, Unmarked::Next, true);
    let repeat = find_repetition(rest);
    let day_only = if time.is_none() {
        find_day_word(rest)
    } else {
        None
    };
    let mut consumed = repeat.clone();
    consumed.extend(time.iter().flat_map(|t| t.consumed.iter().copied()));
    consumed.extend(day_only.map(|(index, _)| index));
    let content = remaining_text(raw, rest, &consumed);

    if !lead.explicit && (time.is_none() || content.is_empty()) {
        return match_answer(input, context);
    }
    let day = day_only.map(|(_, word)| word);
    let at = time.map(|t| number(t.at));
    if content.is_empty() {
        let slots = match day {
            Some(day) => json!({ "problem": "missing-text", "at": null, "day": day }),
            None => json!({ "problem": "missing-text", "at": at }),
        };
        return Some(Found { score: 0.7, slots });
    }
    let Some(at) = at else {
        return Some(Found {
            score: 0.7,
            slots: with_day(json!({ "problem": "missing-time", "text": content }), day),
        });
    };
    let mut slots = json!({ "text": content, "at": at });
    if !repeat.is_empty() {
        slots["repeating"] = Value::Bool(true);
    }
    Some(Found {
        score: if lead.exact { 0.97 } else { 0.93 },
        slots,
    })
}
