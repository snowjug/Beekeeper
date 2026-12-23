//! Time and date, weather, battery, sums, conversions and the other questions (`src/main/commands/info`).

mod battery;
mod calculate;
mod convert;
mod days;
pub(crate) mod math;
pub(crate) mod units;
mod weather;

use super::Matcher;

pub const MATCHERS: &[(&str, Matcher)] = &[
    ("datetime", super::datetime::match_datetime),
    ("weather", weather::weather),
    ("battery", battery::battery),
    ("calculate", calculate::calculate),
    ("convert", convert::convert),
];
