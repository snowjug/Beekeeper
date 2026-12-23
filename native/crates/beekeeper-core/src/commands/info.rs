//! Time and date, weather, battery, sums, conversions and the other questions (`src/main/commands/info`).

mod battery;
mod briefing;
mod calculate;
mod convert;
mod days;
pub(crate) mod math;
mod system_info;
pub(crate) mod units;
mod weather;

use super::Matcher;

pub const MATCHERS: &[(&str, Matcher)] = &[
    ("datetime", super::datetime::match_datetime),
    ("weather", weather::weather),
    ("battery", battery::battery),
    ("calculate", calculate::calculate),
    ("convert", convert::convert),
    ("system-info", system_info::system_info),
    ("briefing", briefing::briefing),
];
