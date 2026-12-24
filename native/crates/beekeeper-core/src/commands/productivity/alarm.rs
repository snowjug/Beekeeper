//! `src/main/commands/productivity/alarm.ts`.

use std::sync::LazyLock;

use chrono::Timelike;
use fancy_regex::Regex;
use serde_json::{Value, json};

use super::scheduled::{ALARM, Manage, Target, parse_manage};
use super::shared::{
    find_answered_time, find_day_word, find_repetition, find_schedule_time, match_set_verb, number,
    pending_question,
};
use crate::commands::time::{Unmarked, find_clock_time, is_match, regex, word_at};
use crate::commands::words::{match_leading_verb, reads_exactly};
use crate::commands::{Context, Found, Input};

/// What may stand before "alarm" in a heard request that has no "set", besides its time.
static LEAD_WORD: LazyLock<Regex> = LazyLock::new(|| {
    regex(
        r"^(?:a|an|the|my|new|another|daily|early|morning|evening|today|tomorrow|tonight|[0-9]+)$",
    )
});

/// Whether the words before "alarm" only say which one: its time, as the clock is read, and words such as "a" or "daily".
fn says_which_alarm(words: &[String], context: &Context) -> bool {
    let time =
        find_clock_time(words, context, Unmarked::Morning, false).map(|clock| clock.consumed);
    words.iter().enumerate().all(|(at, word)| {
        time.as_ref().is_some_and(|time| time.contains(&at)) || is_match(&LEAD_WORD, word)
    })
}

const SET_VERBS: &[&str] = &[
    "set", "create", "add", "make", "schedule", "new", "put", "start",
];
/// Without "stop": that silences a ringing alarm and must not delete the next one.
const CANCEL_VERBS: &[&str] = &[
    "cancel",
    "delete",
    "remove",
    "clear",
    "discard",
    "turn off",
    "switch off",
];

struct Lead {
    /// The first token after the introduction; the time usually follows.
    from: usize,
    /// The tokens between the verb and the alarm word ("set a 7 am alarm").
    before: (usize, usize),
    exact: bool,
    /// Clearly about an alarm ("set an alarm", "wake me up"), so a missing time is asked for.
    explicit: bool,
}

/// Where the sentence introduces an alarm: "set an alarm ...", "7 am alarm", "wake me up ...".
fn leading_alarm(text: &str, tokens: &[String], context: &Context) -> Option<Lead> {
    if let Some(wake) = match_leading_verb(text, &["wake"])
        && matches!(word_at(tokens, 1), "me" | "up")
    {
        let mut from = 1;
        if word_at(tokens, from) == "me" {
            from += 1;
        }
        if word_at(tokens, from) == "up" {
            from += 1;
        }
        return Some(Lead {
            from,
            before: (0, 0),
            exact: wake.exact,
            explicit: from == tokens.len(),
        });
    }

    let verb = match_set_verb(text, SET_VERBS);
    let first = usize::from(verb.is_some());
    let last = tokens.len().min(first + if verb.is_none() { 4 } else { 5 });
    let noun_at = (first..last).find(|&at| ALARM.is_singular(&tokens[at]))?;
    // Heard with no "set" to lead it, only words that say which alarm may stand before "alarm" ("seven am alarm"):
    // another sentence that has the word in it ("sat an alarm ...") sets none.
    if reads_exactly() && verb.is_none() && !says_which_alarm(&tokens[..noun_at], context) {
        return None;
    }
    let clock = usize::from(word_at(tokens, noun_at + 1) == "clock");
    Some(Lead {
        from: noun_at + 1 + clock,
        before: (first, noun_at),
        exact: verb.unwrap_or(true) && ALARM.is_exact(&tokens[noun_at]),
        explicit: verb.is_some(),
    })
}

pub(super) fn match_alarm(input: &Input, context: &Context) -> Option<Found> {
    let Input { text, tokens, .. } = input;

    if let Some(manage) = parse_manage(text, &ALARM, CANCEL_VERBS) {
        if matches!(
            manage,
            Manage::Cancel(Target::Latest | Target::Duration(_) | Target::Label(_))
        ) && let Some(clock) = find_clock_time(tokens, context, Unmarked::Morning, false)
        {
            let at = context.zone.local(clock.at);
            let minute_of_day = at.hour() * 60 + at.minute();
            return Some(Found {
                score: 0.93,
                slots: json!({ "action": "cancel", "target": { "kind": "clock", "minuteOfDay": minute_of_day } }),
            });
        }
        return Some(manage.found(0.93));
    }

    let Some(lead) = leading_alarm(text, tokens, context) else {
        return match_answer(input, context);
    };

    let rest = tokens.get(lead.from..).unwrap_or_default();
    let time = find_schedule_time(rest, context, Unmarked::Morning, false).or_else(|| {
        let before = &tokens[lead.before.0..lead.before.1];
        find_schedule_time(before, context, Unmarked::Morning, false)
    });
    let Some(time) = time else {
        if !lead.explicit {
            return match_answer(input, context);
        }
        let mut slots = json!({ "problem": "missing-time" });
        if let Some((_, day)) = find_day_word(rest) {
            slots["day"] = Value::from(day);
        }
        return Some(Found { score: 0.7, slots });
    };
    let mut slots = json!({ "at": number(time.at) });
    if !find_repetition(tokens).is_empty() {
        slots["repeating"] = Value::Bool(true);
    }
    Some(Found {
        score: if lead.exact { 0.95 } else { 0.91 },
        slots,
    })
}

/// The answer to "What time should I set the alarm for?".
fn match_answer(input: &Input, context: &Context) -> Option<Found> {
    let asked = pending_question(context, "alarm", "alarm-time")?;
    let day = asked.get("day").and_then(Value::as_str);
    let at = find_answered_time(input, context, day, Unmarked::Morning)?;
    Some(Found {
        score: 0.6,
        slots: json!({ "at": number(at) }),
    })
}
