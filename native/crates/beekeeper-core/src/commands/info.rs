//! Time and date, weather, battery and the other questions (`src/main/commands/info`).

use super::Matcher;

pub const MATCHERS: &[(&str, Matcher)] = &[("datetime", super::datetime::match_datetime)];
