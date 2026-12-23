//! The day that a request names, within the 7-day forecast (`lib/days.ts`, `extractDay`).

use std::sync::LazyLock;

use fancy_regex::Regex;

/// From Sunday, as JavaScript counts them.
const WEEKDAYS: [&str; 7] = [
    "sunday",
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
];

/// JavaScript's `\b` before and after a word character.
pub(super) const BEFORE: &str = r"(?<![A-Za-z0-9_])";
pub(super) const AFTER: &str = r"(?![A-Za-z0-9_])";

/// "tomorrow morning", "saturday night": the part of the day does not change the day.
const PART_OF_DAY: &str = r"(?: (?:morning|afternoon|evening|night))?";

enum Rule {
    Offset(u32),
    Weekend,
    Weekday,
    InDays,
}

/// In the order they are tried.
static RULES: LazyLock<[(Regex, Rule); 6]> = LazyLock::new(|| {
    let weekdays = WEEKDAYS.join("|");
    [
        (
            format!("(?:the )?day after tomorrow{PART_OF_DAY}"),
            Rule::Offset(2),
        ),
        (format!("tomorrow(?:'s|s)?{PART_OF_DAY}"), Rule::Offset(1)),
        (
            "(?:today(?:'s|s)?|tonight|this (?:morning|afternoon|evening)|in the (?:morning|afternoon|evening)|later today)"
                .to_string(),
            Rule::Offset(0),
        ),
        (
            "(?:(?:this|on the|over the|for the|the) )?weekend".to_string(),
            Rule::Weekend,
        ),
        (
            format!("(?:(on|this|next|coming|upcoming) )?({weekdays})s?{PART_OF_DAY}"),
            Rule::Weekday,
        ),
        (
            r"in ([0-9]{1,2}|one|two|three|four|five|six|seven) days?".to_string(),
            Rule::InDays,
        ),
    ]
    .map(|(pattern, rule)| {
        let pattern = format!("{BEFORE}{pattern}{AFTER}");
        (Regex::new(&pattern).expect("a pattern of a day"), rule)
    })
});

pub(super) struct DayExtraction {
    /// Days from today (0 to 6), when a day is named.
    pub day: Option<u32>,
    /// A day was named beyond the forecast.
    pub unreachable: bool,
    /// The text without the day.
    pub rest: String,
}

fn number(word: &str) -> u32 {
    const SMALL: [&str; 7] = ["one", "two", "three", "four", "five", "six", "seven"];
    match SMALL.iter().position(|&small| small == word) {
        Some(at) => at as u32 + 1,
        None => word.parse().unwrap_or(u32::MAX),
    }
}

/// The first day phrase of the text, counted from `today` (0 is Sunday).
pub(super) fn extract_day(text: &str, today: u32) -> DayExtraction {
    for (pattern, rule) in RULES.iter() {
        let Some(found) = pattern.captures(text).ok().flatten() else {
            continue;
        };
        let group = |at| found.get(at).map_or("", |part| part.as_str());
        let day = match rule {
            Rule::Offset(day) => *day,
            Rule::Weekend if today == 0 => 0,
            Rule::Weekend => 6 - today,
            Rule::Weekday => {
                let target = WEEKDAYS
                    .iter()
                    .position(|&day| day == group(2))
                    .unwrap_or(0);
                let offset = (target as u32 + 7 - today) % 7;
                if group(1) == "next" && offset == 0 {
                    7
                } else {
                    offset
                }
            }
            Rule::InDays => number(group(1)),
        };
        let whole = found.get(0).map_or(0..0, |part| part.range());
        let rest = format!("{} {}", &text[..whole.start], &text[whole.end..])
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        let unreachable = day > 6;
        return DayExtraction {
            day: (!unreachable).then_some(day),
            unreachable,
            rest,
        };
    }
    DayExtraction {
        day: None,
        unreachable: false,
        rest: text.to_string(),
    }
}
