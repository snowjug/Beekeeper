//! Times of day ("7am", "half past 7", "quarter to nine", "tomorrow at 9") and when they come next.

use std::collections::BTreeSet;
use std::sync::LazyLock;

use chrono::{Days, NaiveDateTime};
use fancy_regex::{Captures, Regex};

use super::duration::{half_heard, is_article, misheard_lengths, unit_ms};
use super::{Piece, hour_word, is_match, number_at, regex, to_pieces, word_at, word_before};
use crate::commands::Context;
use crate::commands::words::{levenshtein, reads_exactly};

const MINUTES_PER_DAY: i32 = 24 * 60;
/// Readings before 06:00 are not guessed for hours written without am or pm.
const SMALL_HOURS_END: i32 = 6 * 60;

const CLOCK_PREPOSITIONS: &[&str] = &["at", "for", "by", "around", "about", "on"];
const BARE_PREPOSITIONS: &[&str] = &["at", "by", "around"];
const PART_INTRO_WORDS: &[&str] = &["in", "at", "this"];
const PAST_WORDS: &[&str] = &["past", "after"];
const TO_WORDS: &[&str] = &["to", "before", "till", "of"];
const MINUTE_WORDS: &[&str] = &["minute", "minutes", "min", "mins"];

static COLON_TIME: LazyLock<Regex> = LazyLock::new(|| regex(r"^([0-9]{1,2}):([0-9]{2})$"));
static DOTTED_TIME: LazyLock<Regex> = LazyLock::new(|| regex(r"^([0-9]{1,2})\.([0-9]{2})$"));
static HOUR_DIGITS: LazyLock<Regex> = LazyLock::new(|| regex(r"^[0-9]{1,2}$"));

/// How an hour written without am or pm ("at 8") is read: the soonest daytime one, or always the morning one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Unmarked {
    Next,
    Morning,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Meridiem {
    Am,
    Pm,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Day {
    Today,
    Tomorrow,
    Tonight,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PartOfDay {
    Am,
    Pm,
    Night,
}

struct Spec {
    /// Minutes after midnight of each reading: AM then PM when ambiguous.
    readings: Vec<i32>,
    ambiguous: bool,
    hour12: u32,
}

struct Core {
    spec: Spec,
    end: usize,
    /// A lone number such as "at 8", trusted only after a preposition.
    bare: bool,
}

fn core(spec: Spec, end: usize) -> Core {
    Core {
        spec,
        end,
        bare: false,
    }
}

fn wrap_minutes(value: i32) -> i32 {
    value.rem_euclid(MINUTES_PER_DAY)
}

fn fixed(minutes: i32) -> Spec {
    Spec {
        readings: vec![wrap_minutes(minutes)],
        ambiguous: false,
        hour12: 0,
    }
}

fn twelve_hour(hour12: u32, minutes: i32, meridiem: Option<Meridiem>) -> Spec {
    let base = (hour12 % 12) as i32 * 60 + minutes;
    match meridiem {
        Some(Meridiem::Am) => fixed(base),
        Some(Meridiem::Pm) => fixed(base + 720),
        None => Spec {
            readings: vec![wrap_minutes(base), wrap_minutes(base + 720)],
            ambiguous: true,
            hour12,
        },
    }
}

fn meridiem_at(words: &[String], index: usize) -> Option<Meridiem> {
    match word_at(words, index) {
        "am" => Some(Meridiem::Am),
        "pm" => Some(Meridiem::Pm),
        _ => None,
    }
}

fn is_valid_hour12(hour: u32) -> bool {
    (1..=12).contains(&hour)
}

/// An hour in words or digits, and whether it was spoken as a word.
fn hour_token(word: &str) -> Option<(u32, bool)> {
    if let Some(hour) = hour_word(word) {
        return Some((hour, true));
    }
    if !is_match(&HOUR_DIGITS, word) {
        return None;
    }
    Some((word.parse().ok()?, false))
}

/// Minutes spoken after an hour ("thirty", "oh five", "30"): their value, the index after them and whether they were
/// words.
fn minutes_at(words: &[String], index: usize) -> Option<(i32, usize, bool)> {
    if word_at(words, index) == "oh" {
        let digit = hour_word(word_at(words, index + 1))?;
        return (digit <= 9).then_some((digit as i32, index + 2, true));
    }
    let (value, end) = number_at(words, index)?;
    if value.fract() != 0.0 || !(10.0..=59.0).contains(&value) {
        return None;
    }
    let spoken = !word_at(words, index).bytes().all(|b| b.is_ascii_digit());
    Some((value as i32, end, spoken))
}

fn scan_special(words: &[String], index: usize) -> Option<Core> {
    match word_at(words, index) {
        "noon" | "midday" => Some(core(fixed(720), index + 1)),
        "midnight" => Some(core(fixed(0), index + 1)),
        "12" | "twelve" => match word_at(words, index + 1) {
            "noon" | "midday" => Some(core(fixed(720), index + 2)),
            "midnight" => Some(core(fixed(0), index + 2)),
            _ => None,
        },
        _ => None,
    }
}

/// "half past 7", "quarter to nine", "ten past three", "twenty to 8 pm".
fn scan_relative(words: &[String], index: usize) -> Option<Core> {
    let mut cursor = index;
    let offset;
    if word_at(words, cursor) == "half" {
        offset = 30;
        cursor += 1;
    } else {
        if is_article(word_at(words, cursor)) && word_at(words, cursor + 1) == "quarter" {
            cursor += 1;
        }
        if word_at(words, cursor) == "quarter" {
            offset = 15;
            cursor += 1;
        } else {
            let (value, end) = number_at(words, cursor)?;
            if value.fract() != 0.0 || !(5.0..=55.0).contains(&value) || value % 5.0 != 0.0 {
                return None;
            }
            offset = value as i32;
            cursor = end;
            if MINUTE_WORDS.contains(&word_at(words, cursor)) {
                cursor += 1;
            }
        }
    }

    let direction = word_at(words, cursor);
    let sign = if PAST_WORDS.contains(&direction) {
        1
    } else if offset != 30 && TO_WORDS.contains(&direction) {
        -1
    } else {
        return None;
    };
    cursor += 1;

    let target = word_at(words, cursor);
    if target == "noon" || target == "midnight" {
        let at = if target == "noon" { 720 } else { 0 };
        return Some(core(fixed(at + sign * offset), cursor + 1));
    }
    let (hour, _) = hour_token(target).filter(|&(hour, _)| is_valid_hour12(hour))?;
    let meridiem = meridiem_at(words, cursor + 1);
    Some(core(
        twelve_hour(hour, sign * offset, meridiem),
        cursor + if meridiem.is_none() { 1 } else { 2 },
    ))
}

fn number_of(captures: &Captures<str>, group: usize) -> u32 {
    captures
        .get(group)
        .and_then(|m| m.as_str().parse().ok())
        .unwrap_or(u32::MAX)
}

fn scan_numeric(words: &[String], index: usize) -> Option<Core> {
    let word = word_at(words, index);

    if let Ok(Some(colon)) = COLON_TIME.captures(word) {
        let hour = number_of(&colon, 1);
        let minute = number_of(&colon, 2);
        if minute > 59 || hour > 23 {
            return None;
        }
        if let Some(meridiem) = meridiem_at(words, index + 1) {
            return is_valid_hour12(hour)
                .then(|| core(twelve_hour(hour, minute as i32, Some(meridiem)), index + 2));
        }
        let written_with_zero = colon.get(1).is_some_and(|m| m.as_str().starts_with('0'));
        let spec = if hour == 0 || hour >= 12 || written_with_zero {
            fixed((hour * 60 + minute) as i32)
        } else {
            twelve_hour(hour, minute as i32, None)
        };
        return Some(core(spec, index + 1));
    }

    if let Ok(Some(dotted)) = DOTTED_TIME.captures(word) {
        let hour = number_of(&dotted, 1);
        let minute = number_of(&dotted, 2);
        if minute > 59 || hour > 23 {
            return None;
        }
        if let Some(meridiem) = meridiem_at(words, index + 1) {
            return is_valid_hour12(hour)
                .then(|| core(twelve_hour(hour, minute as i32, Some(meridiem)), index + 2));
        }
        // "6.15" is a time after a word that says so ("at 6.15"); on its own it may be any number.
        let previous = index.checked_sub(1).map_or("", |at| word_at(words, at));
        if !BARE_PREPOSITIONS.contains(&previous) && !(previous == "for" && index == 1) {
            return None;
        }
        if unit_ms(word_at(words, index + 1)).is_some() {
            return None;
        }
        let written_with_zero = dotted.get(1).is_some_and(|m| m.as_str().starts_with('0'));
        let spec = if hour == 0 || hour >= 12 || written_with_zero {
            fixed((hour * 60 + minute) as i32)
        } else {
            twelve_hour(hour, minute as i32, None)
        };
        return Some(core(spec, index + 1));
    }

    let (hour, spoken) = hour_token(word)?;
    let next = index + 1;
    if unit_ms(word_at(words, next)).is_some() {
        return None;
    }

    if let Some(meridiem) = meridiem_at(words, next) {
        return is_valid_hour12(hour).then(|| core(twelve_hour(hour, 0, Some(meridiem)), next + 1));
    }
    if word_at(words, next) == "oclock" {
        if !is_valid_hour12(hour) {
            return None;
        }
        let after = meridiem_at(words, next + 1);
        let end = next + if after.is_none() { 1 } else { 2 };
        return Some(core(twelve_hour(hour, 0, after), end));
    }

    if is_valid_hour12(hour)
        && let Some((minutes, end, minutes_spoken)) = minutes_at(words, next)
        && unit_ms(word_at(words, end)).is_none()
    {
        let after = meridiem_at(words, end);
        if after.is_some() || spoken || minutes_spoken {
            let end = end + usize::from(after.is_some());
            return Some(core(twelve_hour(hour, minutes, after), end));
        }
    }

    let spec = if is_valid_hour12(hour) {
        twelve_hour(hour, 0, None)
    } else if !spoken && (13..=23).contains(&hour) {
        fixed((hour * 60) as i32)
    } else {
        return None;
    };
    Some(Core {
        spec,
        end: next,
        bare: true,
    })
}

fn scan_clock(words: &[String], index: usize) -> Option<Core> {
    scan_special(words, index)
        .or_else(|| scan_relative(words, index))
        .or_else(|| scan_numeric(words, index))
}

fn day_word_of(word: &str) -> Option<Day> {
    match word {
        "today" => return Some(Day::Today),
        "tomorrow" | "tmrw" | "2morrow" => return Some(Day::Tomorrow),
        "tonight" | "tonite" => return Some(Day::Tonight),
        _ => {}
    }
    if word.encode_utf16().count() >= 6 && word.starts_with("to") && !reads_exactly() {
        if levenshtein(word, "tomorrow", 2) <= 2 {
            return Some(Day::Tomorrow);
        }
        if levenshtein(word, "tonight", 1) <= 1 {
            return Some(Day::Tonight);
        }
    }
    None
}

/// Whether the word is "today", "tomorrow", "tonight" or a usual misspelling of one.
pub fn is_day_word(word: &str) -> bool {
    day_word_of(word).is_some()
}

fn part_of_day(word: &str) -> Option<PartOfDay> {
    match word {
        "morning" => Some(PartOfDay::Am),
        "afternoon" | "evening" => Some(PartOfDay::Pm),
        "night" => Some(PartOfDay::Night),
        _ => None,
    }
}

/// "in the morning", "this evening", "at night" from `index`: the part, the index after it and whether it means today.
fn part_of_day_at(words: &[String], index: usize) -> Option<(PartOfDay, usize, bool)> {
    let mut cursor = index;
    let intro = word_at(words, cursor);
    if PART_INTRO_WORDS.contains(&intro) {
        cursor += 1;
    }
    if word_at(words, cursor) == "the" {
        cursor += 1;
    }
    let part = part_of_day(word_at(words, cursor))?;
    Some((part, cursor + 1, intro == "this"))
}

/// The first clock expression. A lone number counts only after "at", "by" or "around" (or a leading "for"), before a
/// part of the day or before "tonight".
fn locate_core(words: &[String]) -> Option<(usize, Core)> {
    let mut bare = None;
    for index in 0..words.len() {
        let Some(hit) = scan_clock(words, index) else {
            continue;
        };
        if !hit.bare {
            return Some((index, hit));
        }
        let previous = word_before(words, index);
        let trusted = BARE_PREPOSITIONS.contains(&previous)
            || (previous == "for" && index == 1)
            || part_of_day_at(words, hit.end).is_some()
            || day_word_of(word_at(words, hit.end)) == Some(Day::Tonight);
        if trusted && bare.is_none() {
            bare = Some((index, hit));
        }
    }
    bare
}

fn pick_readings(spec: &Spec, hint: Option<PartOfDay>, unmarked: Unmarked) -> Vec<i32> {
    if !spec.ambiguous {
        return spec.readings.clone();
    }
    let (am, pm) = (spec.readings[0], spec.readings[1]);
    match hint {
        Some(PartOfDay::Am) => return vec![am],
        Some(PartOfDay::Pm) => return vec![pm],
        Some(PartOfDay::Night) => {
            return vec![if (6..=11).contains(&spec.hour12) {
                pm
            } else {
                am
            }];
        }
        None => {}
    }
    if unmarked == Unmarked::Morning {
        return vec![if spec.hour12 == 12 { pm } else { am }];
    }
    let daytime: Vec<i32> = spec
        .readings
        .iter()
        .copied()
        .filter(|&minutes| minutes >= SMALL_HOURS_END)
        .collect();
    if daytime.is_empty() {
        spec.readings.clone()
    } else {
        daytime
    }
}

/// The instant of `minutes` after midnight, `day_offset` days after today.
fn at_minutes(context: &Context, today: NaiveDateTime, day_offset: u64, minutes: i32) -> i64 {
    let local = today
        .date()
        .checked_add_days(Days::new(day_offset))
        .and_then(|date| date.and_hms_opt(minutes as u32 / 60, minutes as u32 % 60, 0));
    local.map_or(context.now, |local| context.zone.epoch_ms(local))
}

fn resolve_instant(context: &Context, readings: &[i32], day: Option<Day>) -> i64 {
    let today = context.zone.local(context.now);
    let at = |offset, minutes| at_minutes(context, today, offset, minutes);
    let fallback = || at(1, readings.first().copied().unwrap_or(0));
    match day {
        Some(Day::Tomorrow) => readings
            .iter()
            .map(|&m| at(1, m))
            .min()
            .unwrap_or_else(fallback),
        Some(Day::Today | Day::Tonight) => {
            let dated: Vec<i64> = readings
                .iter()
                .map(|&m| {
                    let next = day == Some(Day::Tonight) && m < SMALL_HOURS_END;
                    at(u64::from(next), m)
                })
                .collect();
            let upcoming = dated.iter().copied().filter(|&t| t > context.now).min();
            upcoming
                .or_else(|| dated.iter().copied().max())
                .unwrap_or_else(fallback)
        }
        None => readings
            .iter()
            .flat_map(|&m| [at(0, m), at(1, m)])
            .filter(|&t| t > context.now)
            .min()
            .unwrap_or_else(fallback),
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct ClockTime {
    /// The next time it comes, in milliseconds since the epoch. Only in the past when "today" was said.
    pub at: i64,
    /// Indices of the tokens of the time (with "at" and day words), in order.
    pub consumed: Vec<usize>,
}

/// A clock time inside a sentence, with an optional day word. `subjects`: the words may go on to say what a reminder
/// is about, so a misheard length that opens them may be its subject.
pub fn find_clock_time(
    tokens: &[String],
    context: &Context,
    unmarked: Unmarked,
    subjects: bool,
) -> Option<ClockTime> {
    let pieces = to_pieces(tokens);
    let words: Vec<String> = pieces.iter().map(|piece| piece.word.clone()).collect();
    let (mut start, found) = locate_core(&words)?;
    let core_start = start;
    let mut end = found.end;
    let mut hint = None;
    let mut day = None;

    if CLOCK_PREPOSITIONS.contains(&word_before(&words, start)) {
        start -= 1;
    }

    if let Some(part) = part_of_day(word_before(&words, start)) {
        hint = Some(part);
        start -= 1;
        if word_before(&words, start) == "this" {
            day = Some(Day::Today);
            start -= 1;
        }
    }
    if day.is_none()
        && let Some(before) = day_word_of(word_before(&words, start))
    {
        day = Some(before);
        start -= 1;
        if CLOCK_PREPOSITIONS.contains(&word_before(&words, start)) {
            start -= 1;
        }
    }

    if let Some((part, after, today)) = part_of_day_at(&words, end) {
        hint = hint.or(Some(part));
        if today {
            day = day.or(Some(Day::Today));
        }
        end = after;
    }
    if day.is_none()
        && let Some(after) = day_word_of(word_at(&words, end))
    {
        day = Some(after);
        end += 1;
    }
    if half_heard(&misheard_lengths(&words, subjects), &words, core_start, end) {
        return None;
    }

    let mut consumed_pieces: BTreeSet<usize> = (start..end).collect();
    if day.is_none() {
        for edge in [Some(0), words.len().checked_sub(1)].into_iter().flatten() {
            if consumed_pieces.contains(&edge) {
                continue;
            }
            if let Some(edge_day) = day_word_of(word_at(&words, edge)) {
                day = Some(edge_day);
                consumed_pieces.insert(edge);
                break;
            }
        }
    }

    let hint = hint.or((day == Some(Day::Tonight)).then_some(PartOfDay::Night));
    let readings = pick_readings(&found.spec, hint, unmarked);
    let consumed: BTreeSet<usize> = consumed_pieces
        .iter()
        .filter_map(|&index| pieces.get(index))
        .flat_map(|&Piece { first, last, .. }| first..=last)
        .collect();
    Some(ClockTime {
        at: resolve_instant(context, &readings, day),
        consumed: consumed.into_iter().collect(),
    })
}
