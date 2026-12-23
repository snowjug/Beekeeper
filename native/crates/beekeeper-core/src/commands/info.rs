//! Time and date, weather, battery and the other questions (`src/main/commands/info`).

mod battery;
mod days;
mod weather;

use super::Matcher;

pub const MATCHERS: &[(&str, Matcher)] = &[
    ("datetime", super::datetime::match_datetime),
    ("weather", weather::weather),
    ("battery", battery::battery),
];
