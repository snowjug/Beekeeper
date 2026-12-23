//! How matchers read words: the port of `src/main/commands/text.ts`, `lib/fuzzy.ts` and `lib/numbers.ts`. With no typo
//! tolerance while heard words are read (`exactly`).

use std::cell::Cell;

thread_local! {
    static EXACT: Cell<bool> = const { Cell::new(false) };
}

/// Whether typos are not forgiven now.
pub fn reads_exactly() -> bool {
    EXACT.get()
}

/// Runs `read` with no typo tolerance when `exact` is true.
pub fn exactly<T>(exact: bool, read: impl FnOnce() -> T) -> T {
    let before = EXACT.replace(exact);
    let result = read();
    EXACT.set(before);
    result
}

/// Edit distance (insert, delete, substitute, swap neighbours) in UTF-16 units, as JavaScript counts (an emoji is two);
/// `max + 1` once it is more than `max`.
pub fn levenshtein(a: &str, b: &str, max: usize) -> usize {
    if a == b {
        return 0;
    }
    let a: Vec<u16> = a.encode_utf16().collect();
    let b: Vec<u16> = b.encode_utf16().collect();
    if a.len().abs_diff(b.len()) > max {
        return max.saturating_add(1);
    }
    if a.is_empty() {
        return b.len();
    }
    if b.is_empty() {
        return a.len();
    }
    let mut before_previous: Vec<usize> = Vec::new();
    let mut previous: Vec<usize> = (0..=b.len()).collect();
    for i in 1..=a.len() {
        let mut current = vec![i];
        let mut row_min = i;
        for j in 1..=b.len() {
            let cost = usize::from(a[i - 1] != b[j - 1]);
            let mut value = (previous[j] + 1)
                .min(current[j - 1] + 1)
                .min(previous[j - 1] + cost);
            if i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1] {
                value = value.min(before_previous[j - 2] + 1);
            }
            current.push(value);
            row_min = row_min.min(value);
        }
        if row_min > max {
            return max.saturating_add(1);
        }
        before_previous = previous;
        previous = current;
    }
    previous[b.len()]
}

/// 0 to 1, by edit distance.
pub fn similarity(a: &str, b: &str) -> f64 {
    if a == b {
        return 1.0;
    }
    let longest = a.encode_utf16().count().max(b.encode_utf16().count());
    if longest == 0 {
        return 1.0;
    }
    1.0 - levenshtein(a, b, usize::MAX) as f64 / longest as f64
}

/// The typos forgiven in a phrase of this length.
pub fn typo_budget(length: usize) -> usize {
    if reads_exactly() || length < 5 {
        0
    } else {
        (length / 5).min(3)
    }
}

pub fn fuzzy_equals(text: &str, phrase: &str) -> bool {
    let budget = typo_budget(phrase.chars().count());
    text == phrase || levenshtein(text, phrase, budget) <= budget
}

/// The phrase that the whole text is, an exact one first.
pub fn match_phrase<'a>(text: &str, phrases: &[&'a str]) -> Option<&'a str> {
    phrases
        .iter()
        .find(|&&phrase| phrase == text)
        .or_else(|| phrases.iter().find(|&&phrase| fuzzy_equals(text, phrase)))
        .copied()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LeadingVerb<'a> {
    /// The verb of the list that matched.
    pub verb: &'a str,
    /// The text after it, which may be empty.
    pub rest: String,
    /// False when the verb matched only through typo tolerance.
    pub exact: bool,
}

fn verb_tolerance(verb: &str) -> usize {
    match verb.chars().count() {
        _ if reads_exactly() => 0,
        8.. => 2,
        4.. => 1,
        _ => 0,
    }
}

/// One of `verbs` at the start of `text`; a one-word verb of four letters or more forgives typos after its first letter.
pub fn match_leading_verb<'a>(text: &str, verbs: &[&'a str]) -> Option<LeadingVerb<'a>> {
    let tokens: Vec<&str> = if text.is_empty() {
        Vec::new()
    } else {
        text.split(' ').collect()
    };
    let mut ordered: Vec<&'a str> = verbs.to_vec();
    // Longest first, keeping the order of the list among equals.
    ordered.sort_by(|a, b| {
        let words = |v: &str| v.split(' ').count();
        words(b).cmp(&words(a)).then(b.len().cmp(&a.len()))
    });
    for &verb in &ordered {
        let count = verb.split(' ').count();
        if tokens.len() >= count && tokens[..count].join(" ") == verb {
            return Some(LeadingVerb {
                verb,
                rest: tokens[count..].join(" "),
                exact: true,
            });
        }
    }
    for &verb in &ordered {
        if verb.contains(' ') {
            continue;
        }
        let Some(&first) = tokens.first() else {
            continue;
        };
        if first.chars().next() != verb.chars().next() {
            continue;
        }
        let tolerance = verb_tolerance(verb);
        if tolerance > 0 && levenshtein(first, verb, tolerance) <= tolerance {
            return Some(LeadingVerb {
                verb,
                rest: tokens[1..].join(" "),
                exact: false,
            });
        }
    }
    None
}

/// Without a leading "the", "a", "an", "my" or "our".
pub fn strip_articles(text: &str) -> &str {
    for article in ["the", "a", "an", "my", "our"] {
        if let Some(rest) = text.strip_prefix(article)
            && rest.starts_with(char::is_whitespace)
        {
            return rest.trim();
        }
    }
    text.trim()
}

fn swapped(a: &[u16], b: &[u16]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let at = a.iter().zip(b).take_while(|(x, y)| x == y).count();
    at + 1 < a.len() && a[at] == b[at + 1] && a[at + 1] == b[at] && a[at + 2..] == b[at + 2..]
}

/// Whether `token` is `word` with a small typo (the first letter must match).
pub fn fuzzy_word(token: &str, word: &str) -> bool {
    if token == word {
        return true;
    }
    if reads_exactly() {
        return false;
    }
    let t: Vec<u16> = token.encode_utf16().collect();
    let w: Vec<u16> = word.encode_utf16().collect();
    if w.len() <= 3 || t.len() < 3 || t[0] != w[0] || t.len().abs_diff(w.len()) > 1 {
        return false;
    }
    if w.len() == 4 {
        return if t.len() == 3 {
            levenshtein(token, word, 1) <= 1
        } else {
            swapped(&t, &w)
        };
    }
    let budget = if w.len() >= 8 { 2 } else { 1 };
    levenshtein(token, word, budget) <= budget
}

/// Tokens that are near misses of a word of `vocabulary` replaced by it, where `may` allows; true when one was.
pub fn correct_tokens(
    tokens: &[String],
    vocabulary: &[&str],
    may: impl Fn(usize, usize) -> bool,
) -> (Vec<String>, bool) {
    let mut corrected = false;
    let result = tokens
        .iter()
        .enumerate()
        .map(|(index, token)| {
            if vocabulary.contains(&token.as_str()) || !may(index, tokens.len()) {
                return token.clone();
            }
            match vocabulary.iter().find(|word| fuzzy_word(token, word)) {
                Some(word) => {
                    corrected = true;
                    (*word).to_string()
                }
                None => token.clone(),
            }
        })
        .collect();
    (result, corrected)
}

/// "new york" -> "New York".
pub fn title_case(text: &str) -> String {
    let mut start = true;
    text.chars()
        .map(|c| {
            let out = if start && c.is_alphabetic() {
                c.to_uppercase().collect::<String>()
            } else {
                c.to_string()
            };
            start = c.is_whitespace() || c == '-';
            out
        })
        .collect()
}

fn unit(word: &str) -> Option<u32> {
    const UNITS: [&str; 20] = [
        "zero",
        "one",
        "two",
        "three",
        "four",
        "five",
        "six",
        "seven",
        "eight",
        "nine",
        "ten",
        "eleven",
        "twelve",
        "thirteen",
        "fourteen",
        "fifteen",
        "sixteen",
        "seventeen",
        "eighteen",
        "nineteen",
    ];
    UNITS.iter().position(|&u| u == word).map(|n| n as u32)
}

fn ten(word: &str) -> Option<u32> {
    const TENS: [&str; 8] = [
        "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety",
    ];
    TENS.iter()
        .position(|&t| t == word)
        .map(|n| (n as u32 + 2) * 10)
}

fn scale(word: &str) -> Option<u32> {
    match word {
        "hundred" => Some(100),
        "thousand" => Some(1000),
        _ => None,
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Number {
    pub value: f64,
    /// Index of its first token, and after its last.
    pub start: usize,
    pub end: usize,
}

fn digits(token: &str) -> Option<f64> {
    let bytes = token.strip_prefix('-').unwrap_or(token);
    let all = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let (whole, fraction) = match bytes.split_once('.') {
        Some((whole, fraction)) => (whole, Some(fraction)),
        None => (bytes, None),
    };
    if fraction.is_some_and(|f| !all(f)) {
        return None;
    }
    let grouped = whole.split(',').collect::<Vec<_>>();
    let fine = match grouped.as_slice() {
        [""] => fraction.is_some(),
        [only] => all(only),
        [first, rest @ ..] => {
            all(first) && first.len() <= 3 && rest.iter().all(|g| g.len() == 3 && all(g))
        }
        [] => false,
    };
    if !fine {
        return None;
    }
    token
        .replace(',', "")
        .parse()
        .ok()
        .filter(|v: &f64| v.is_finite())
}

/// The first number (digits or number words) at or after token `from`.
pub fn find_number(tokens: &[String], from: usize) -> Option<Number> {
    for start in from..tokens.len() {
        let token = tokens[start].as_str();
        if let Some(value) = digits(token) {
            return Some(Number {
                value,
                start,
                end: start + 1,
            });
        }
        if token == "a" || token == "an" {
            if let Some(value) = tokens.get(start + 1).and_then(|next| scale(next)) {
                return Some(Number {
                    value: f64::from(value),
                    start,
                    end: start + 2,
                });
            }
            continue;
        }
        if unit(token).is_none() && ten(token).is_none() && scale(token).is_none() {
            continue;
        }
        // As in JavaScript, "hundred hundred hundred" only grows (to infinity), which whole numbers would not hold.
        let mut total = 0.0_f64;
        let mut current = 0.0_f64;
        let mut end = start;
        for index in start..tokens.len() {
            let word = tokens[index].as_str();
            if let Some(n) = unit(word).or_else(|| ten(word)) {
                current += f64::from(n);
            } else if word == "hundred" {
                current = current.max(1.0) * 100.0;
            } else if word == "thousand" {
                total += current.max(1.0) * 1000.0;
                current = 0.0;
            } else if word == "and"
                && index > start
                && tokens
                    .get(index + 1)
                    .is_some_and(|next| unit(next).or_else(|| ten(next)).is_some())
            {
                end = index + 1;
                continue;
            } else {
                break;
            }
            end = index + 1;
        }
        return Some(Number {
            value: total + current,
            start,
            end,
        });
    }
    None
}

/// The digits of a finite number that is not zero, exactly, and the power of ten of the first.
fn exact_digits(value: f64) -> (Vec<u8>, i32) {
    // 800 digits hold any f64 exactly.
    let text = format!("{:.800e}", value.abs());
    let (mantissa, exponent) = text.split_once('e').expect("the exponent form");
    let digits = mantissa
        .bytes()
        .filter(u8::is_ascii_digit)
        .map(|digit| digit - b'0')
        .collect();
    (digits, exponent.parse().expect("an exponent"))
}

/// The first `keep` digits, as text, rounded half away from zero as JavaScript's `toFixed`, `toPrecision` and
/// `toExponential` round (Rust's formatting rounds half to even). A carry out of the first digit adds one.
fn round_half_up(digits: &[u8], keep: usize) -> String {
    let mut kept = digits[..keep].to_vec();
    if digits[keep] >= 5 {
        let nines = kept.iter().rev().take_while(|&&digit| digit == 9).count();
        let at = keep - nines;
        kept[at..].fill(0);
        match at.checked_sub(1) {
            Some(before) => kept[before] += 1,
            None => kept.insert(0, 1),
        }
    }
    kept.iter().map(|&digit| char::from(b'0' + digit)).collect()
}

fn parse_exact(text: &str) -> f64 {
    text.parse().expect("digits and an exponent")
}

/// `Number(value.toPrecision(precision))`.
pub fn to_precision(value: f64, precision: usize) -> f64 {
    if value == 0.0 {
        return 0.0;
    }
    if !value.is_finite() {
        return value;
    }
    let (digits, exponent) = exact_digits(value);
    let kept = round_half_up(&digits, precision);
    let last = exponent + 1 - precision as i32;
    parse_exact(&format!("{kept}e{last}")).copysign(value)
}

/// `Number(value.toFixed(decimals))`, of a number below 1e21.
fn to_fixed(value: f64, decimals: usize) -> f64 {
    if value == 0.0 {
        return 0.0;
    }
    let (digits, exponent) = exact_digits(value);
    let keep = usize::try_from(exponent + 1 + decimals as i32);
    let kept = keep.map_or(String::new(), |keep| round_half_up(&digits, keep));
    parse_exact(&format!("0{kept}e-{decimals}")).copysign(value)
}

/// `value.toExponential(6)` without the trailing zeros of its mantissa and the "+" of its exponent.
fn exponential(value: f64) -> String {
    let (digits, mut exponent) = exact_digits(value);
    let mut kept = round_half_up(&digits, 7);
    if kept.len() > 7 {
        exponent += 1;
        kept.truncate(7);
    }
    let (first, rest) = kept.split_at(1);
    let mantissa = format!("{first}.{rest}");
    let mantissa = mantissa.trim_end_matches('0').trim_end_matches('.');
    let sign = if value < 0.0 { "-" } else { "" };
    format!("{sign}{mantissa}e{exponent}")
}

/// The shortest digits that read back as a finite number that is not zero, and the power of ten of the first, as
/// JavaScript writes them: of two that are as near, the even one (Rust takes the upper one).
fn shortest_digits(value: f64) -> (String, i32) {
    let value = value.abs();
    let text = format!("{value:e}");
    let (mantissa, exponent) = text.split_once('e').expect("the exponent form");
    let digits = mantissa.replace('.', "");
    let exponent: i32 = exponent.parse().expect("an exponent");
    if digits.ends_with(['1', '3', '5', '7', '9']) {
        let (exact, _) = exact_digits(value);
        let (below, rest) = exact.split_at(digits.len());
        if rest[0] == 5 && rest[1..].iter().all(|&digit| digit == 0) {
            let below: String = below.iter().map(|&d| char::from(b'0' + d)).collect();
            let last = exponent + 1 - below.len() as i32;
            if parse_exact(&format!("{below}e{last}")) == value {
                return (below, exponent);
            }
        }
    }
    (digits, exponent)
}

/// The whole part and the decimals of a number from 1e-6 to 1e21 (or 0), without its sign, as JavaScript writes it.
fn positional(value: f64) -> (String, String) {
    if value == 0.0 {
        return ("0".into(), String::new());
    }
    let (digits, exponent) = shortest_digits(value);
    match usize::try_from(exponent) {
        Ok(exponent) => {
            let split = digits.len().min(exponent + 1);
            let (whole, fraction) = digits.split_at(split);
            let zeros = "0".repeat(exponent + 1 - split);
            (format!("{whole}{zeros}"), fraction.to_string())
        }
        Err(_) => {
            let zeros = "0".repeat(exponent.unsigned_abs() as usize - 1);
            ("0".into(), format!("{zeros}{digits}"))
        }
    }
}

fn point(whole: &str, fraction: &str) -> String {
    if fraction.is_empty() {
        whole.to_string()
    } else {
        format!("{whole}.{fraction}")
    }
}

/// `String(value)` of a number.
pub fn js_string(value: f64) -> String {
    if value.is_nan() {
        return "NaN".into();
    }
    let sign = if value < 0.0 { "-" } else { "" };
    if value.is_infinite() {
        return format!("{sign}Infinity");
    }
    if value == 0.0 || (1e-6..1e21).contains(&value.abs()) {
        let (whole, fraction) = positional(value);
        return format!("{sign}{}", point(&whole, &fraction));
    }
    let (digits, exponent) = shortest_digits(value);
    let (first, rest) = digits.split_at(1);
    format!("{sign}{}e{exponent:+}", point(first, rest))
}

/// A number with at most `max_fraction_digits` decimals and no trailing zeros, with thousands separators ("1,234.5"),
/// as `Number(value.toFixed(n)).toLocaleString('en-US')` writes it.
pub fn format_number(value: f64, max_fraction_digits: usize) -> String {
    if !value.is_finite() {
        return js_string(value);
    }
    let rounded = to_fixed(value, max_fraction_digits);
    let (whole, fraction) = positional(rounded);
    let mut grouped = String::new();
    for (at, c) in whole.chars().enumerate() {
        if at > 0 && (whole.len() - at) % 3 == 0 {
            grouped.push(',');
        }
        grouped.push(c);
    }
    let sign = if rounded.is_sign_negative() { "-" } else { "" };
    format!("{sign}{}", point(&grouped, &fraction))
}

/// `formatValue` of `lib/numbers.ts`: up to `fraction_digits` decimals (more below 1, to keep the significant digits),
/// and an exponent at the extremes.
pub fn format_value(value: f64, fraction_digits: usize) -> String {
    if !value.is_finite() {
        return js_string(value);
    }
    if value == 0.0 {
        return "0".into();
    }
    let magnitude = value.abs();
    if !(1e-9..1e15).contains(&magnitude) {
        return exponential(value);
    }
    let extra = if magnitude < 1.0 {
        (-magnitude.log10().floor() - 1.0).max(0.0) as usize
    } else {
        0
    };
    format_number(value, (fraction_digits + extra).min(12))
}
