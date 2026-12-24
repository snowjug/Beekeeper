//! The weather (`commands/info/weather.ts`, `services/weather.ts`, `services/geolocation.ts`): Open-Meteo forecasts for
//! a named place, the city of the settings or where the network address says this PC is.

use chrono::{DateTime, Datelike, NaiveDate, TimeDelta};
use chrono_tz::Tz;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::info::title_case;
use super::web::encode_component;
use super::{FetchError, Outcome, Run};

const GEOCODING_URL: &str = "https://geocoding-api.open-meteo.com/v1/search";
const FORECAST_URL: &str = "https://api.open-meteo.com/v1/forecast";
const TIMEOUT_MS: u64 = 8000;
const PROVIDER_TIMEOUT_MS: u64 = 3000;
const FORECAST_CACHE_MS: i64 = 10 * 60 * 1000;
const LOCATION_CACHE_MS: i64 = 6 * 60 * 60 * 1000;
const CACHE_SIZE: usize = 10;

/// What was fetched lately: forecasts for ten minutes, where this PC is for six hours.
#[derive(Default)]
pub struct WeatherCache {
    /// The request's key, when it was fetched and what came.
    forecasts: Vec<(String, i64, Forecast)>,
    location: Option<(i64, Place)>,
}

#[derive(Debug, Clone, PartialEq)]
struct Place {
    latitude: f64,
    longitude: f64,
    label: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Current {
    temp: i64,
    feels_like: i64,
    condition: &'static str,
    summary: &'static str,
    is_day: bool,
    humidity: i64,
    wind_speed: i64,
    wind_unit: &'static str,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Day {
    date: String,
    label: String,
    condition: &'static str,
    summary: &'static str,
    temp_max: i64,
    temp_min: i64,
    precip_chance: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
struct Forecast {
    kind: &'static str,
    place: String,
    units: &'static str,
    current: Current,
    days: Vec<Day>,
    /// Every date of the forecast, one without values too: the day asked about is a calendar day.
    #[serde(skip)]
    dates: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WeatherError {
    NoNetwork,
    NotFound,
    NoLocation,
    BadResponse,
}

#[derive(Deserialize)]
struct Geocoding {
    results: Option<Vec<GeocodingResult>>,
}

#[derive(Deserialize)]
struct GeocodingResult {
    name: String,
    latitude: f64,
    longitude: f64,
    country: Option<String>,
    country_code: Option<String>,
    admin1: Option<String>,
}

#[derive(Deserialize)]
struct Reply {
    utc_offset_seconds: Option<f64>,
    timezone: Option<String>,
    current: ReplyCurrent,
    daily: ReplyDaily,
}

#[derive(Deserialize)]
struct ReplyCurrent {
    time: Option<String>,
    temperature_2m: f64,
    apparent_temperature: f64,
    relative_humidity_2m: f64,
    weather_code: f64,
    is_day: f64,
    wind_speed_10m: f64,
}

#[derive(Deserialize)]
struct ReplyDaily {
    time: Vec<String>,
    weather_code: Vec<Option<f64>>,
    temperature_2m_max: Vec<Option<f64>>,
    temperature_2m_min: Vec<Option<f64>>,
    precipitation_probability_max: Option<Vec<Option<f64>>>,
}

/// JavaScript's `Math.round`.
fn round(value: f64) -> i64 {
    (value + 0.5).floor() as i64
}

/// The WMO weather codes as Open-Meteo returns them.
fn describe(code: f64) -> (&'static str, &'static str) {
    match round(code) {
        0 => ("clear", "Clear sky"),
        1 => ("clear", "Mainly clear"),
        2 => ("partly-cloudy", "Partly cloudy"),
        3 => ("cloudy", "Overcast"),
        45 => ("fog", "Fog"),
        48 => ("fog", "Freezing fog"),
        51 => ("drizzle", "Light drizzle"),
        53 => ("drizzle", "Drizzle"),
        55 => ("drizzle", "Heavy drizzle"),
        56 => ("drizzle", "Light freezing drizzle"),
        57 => ("drizzle", "Freezing drizzle"),
        61 => ("rain", "Light rain"),
        63 => ("rain", "Rain"),
        65 => ("rain", "Heavy rain"),
        66 => ("rain", "Light freezing rain"),
        67 => ("rain", "Freezing rain"),
        71 => ("snow", "Light snow"),
        73 => ("snow", "Snow"),
        75 => ("snow", "Heavy snow"),
        77 => ("snow", "Snow grains"),
        80 => ("rain", "Light rain showers"),
        81 => ("rain", "Rain showers"),
        82 => ("rain", "Heavy rain showers"),
        85 => ("snow", "Light snow showers"),
        86 => ("snow", "Heavy snow showers"),
        95 => ("thunderstorm", "Thunderstorm"),
        96 => ("thunderstorm", "Thunderstorm with hail"),
        99 => ("thunderstorm", "Thunderstorm with heavy hail"),
        _ => ("cloudy", "Cloudy"),
    }
}

/// Open-Meteo leaves the probability out for some regions; the weather code still says a lot.
fn implied_precipitation(condition: &str) -> i64 {
    match condition {
        "drizzle" => 40,
        "rain" | "thunderstorm" => 70,
        "snow" => 60,
        _ => 0,
    }
}

fn request(run: &Run, url: &str, timeout: u64) -> Result<Value, WeatherError> {
    run.platform
        .get_json(url, timeout)
        .map_err(|error| match error {
            FetchError::Network | FetchError::Timeout => WeatherError::NoNetwork,
            FetchError::Status(_) | FetchError::Json => WeatherError::BadResponse,
        })
}

/// "Austin, Texas, United States" in the countries where the region is part of a name.
fn place_label(found: &GeocodingResult) -> String {
    let region = found.admin1.as_deref().unwrap_or_default();
    let code = found.country_code.as_deref().unwrap_or_default();
    let country = found.country.as_deref().unwrap_or(code);
    let mut parts = vec![found.name.as_str()];
    if !region.is_empty() && region != found.name && ["US", "CA", "AU"].contains(&code) {
        parts.push(region);
    }
    parts.push(country);
    parts.retain(|part| !part.is_empty());
    parts.join(", ")
}

fn geocode(run: &Run, name: &str) -> Result<Place, WeatherError> {
    let query = name.trim();
    if query.encode_utf16().count() < 2 {
        return Err(WeatherError::NotFound);
    }
    let url = format!(
        "{GEOCODING_URL}?name={}&count=1&language=en&format=json",
        encode_component(query)
    );
    let reply: Geocoding = serde_json::from_value(request(run, &url, TIMEOUT_MS)?)
        .map_err(|_| WeatherError::BadResponse)?;
    let first = reply
        .results
        .and_then(|results| results.into_iter().next())
        .ok_or(WeatherError::NotFound)?;
    Ok(Place {
        latitude: first.latitude,
        longitude: first.longitude,
        label: place_label(&first),
    })
}

/// Providers disagree on numbers and strings for coordinates, and give 0,0 when they have no idea.
fn read_location(json: &Value, country: &str) -> Option<Place> {
    let coordinate = |key: &str, limit: f64| {
        let value = match &json[key] {
            Value::Number(n) => n.as_f64(),
            Value::String(s) => s.trim().parse().ok(),
            _ => None,
        }?;
        (value.is_finite() && value.abs() <= limit).then_some(value)
    };
    let latitude = coordinate("latitude", 90.0)?;
    let longitude = coordinate("longitude", 180.0)?;
    if latitude == 0.0 && longitude == 0.0 {
        return None;
    }
    let text = |key: &str| json[key].as_str().map(str::trim).unwrap_or_default();
    let city = Some(text("city")).filter(|city| !city.is_empty());
    let label = [city.unwrap_or_else(|| text("region")), text(country)]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(", ");
    Some(Place {
        latitude,
        longitude,
        label: if label.is_empty() {
            "your location".into()
        } else {
            label
        },
    })
}

/// Where the network address says this PC is: the providers are asked one after another, never at once, so that the
/// address is shared no more than it takes.
fn locate(run: &Run, cache: &mut WeatherCache) -> Result<Place, WeatherError> {
    let now = run.context.now;
    if let Some((at, place)) = &cache.location
        && now - at < LOCATION_CACHE_MS
    {
        return Ok(place.clone());
    }
    let providers: [(&str, &str, &str); 3] = [
        ("https://ipwho.is/", "success", "country"),
        ("https://get.geojs.io/v1/ip/geo.json", "", "country"),
        ("https://ipapi.co/json/", "error", "country_name"),
    ];
    for (url, flag, country) in providers {
        let Ok(json) = run.platform.get_json(url, PROVIDER_TIMEOUT_MS) else {
            continue;
        };
        let refused = (flag == "success" && json["success"] == false)
            || (flag == "error" && json["error"] == true);
        if let Some(place) = (!refused).then(|| read_location(&json, country)).flatten() {
            cache.location = Some((now, place.clone()));
            return Ok(place);
        }
    }
    Err(WeatherError::NoLocation)
}

fn default_place(
    run: &Run,
    cache: &mut WeatherCache,
    mode: &str,
    city: &str,
) -> Result<Place, WeatherError> {
    if mode == "manual" && !city.is_empty() {
        return geocode(run, city);
    }
    match locate(run, cache) {
        Err(WeatherError::NoLocation) if !city.is_empty() => geocode(run, city),
        found => found,
    }
}

fn forecast_url(place: &Place, units: &str) -> String {
    let mut url = format!(
        "{FORECAST_URL}?latitude={:.4}&longitude={:.4}&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,is_day,wind_speed_10m&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=7",
        place.latitude, place.longitude
    );
    if units == "imperial" {
        url.push_str("&temperature_unit=fahrenheit&wind_speed_unit=mph");
    }
    url
}

/// Today's date at the place, from what the reply says of its zone.
fn local_today(reply: &Reply, now: i64) -> Option<String> {
    let date =
        |at: i64| DateTime::from_timestamp_millis(at).map(|time| time.date_naive().to_string());
    if let Some(offset) = reply.utc_offset_seconds {
        return date(now + (offset * 1000.0) as i64);
    }
    if let Some(zone) = reply.timezone.as_deref().and_then(|z| z.parse::<Tz>().ok()) {
        return DateTime::from_timestamp_millis(now)
            .map(|time| time.with_timezone(&zone).date_naive().to_string());
    }
    let clock = reply.current.time.as_deref().and_then(|t| t.get(..10));
    clock
        .map(str::to_string)
        .or_else(|| reply.daily.time.first().cloned())
}

/// The weekday of a "YYYY-MM-DD" date, "" when it is none.
fn weekday(date: &str) -> &'static str {
    const NAMES: [&str; 7] = [
        "Sunday",
        "Monday",
        "Tuesday",
        "Wednesday",
        "Thursday",
        "Friday",
        "Saturday",
    ];
    date.get(..10)
        .and_then(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").ok())
        .map_or("", |d| NAMES[d.weekday().num_days_from_sunday() as usize])
}

fn day_label(date: &str, today: Option<&str>) -> String {
    let short = || weekday(date).get(..3).unwrap_or_default().to_string();
    let Some(today) = today else {
        return short();
    };
    if date == today {
        return "Today".into();
    }
    let tomorrow = NaiveDate::parse_from_str(today, "%Y-%m-%d")
        .ok()
        .and_then(|d| d.checked_add_signed(TimeDelta::days(1)))
        .map(|d| d.to_string());
    if tomorrow.as_deref() == Some(date) {
        "Tomorrow".into()
    } else {
        short()
    }
}

fn read_forecast(
    reply: Reply,
    place: String,
    units: &'static str,
    now: i64,
) -> Result<Forecast, WeatherError> {
    let today = local_today(&reply, now);
    let daily = &reply.daily;
    let days: Vec<Day> = daily
        .time
        .iter()
        .enumerate()
        .filter_map(|(at, date)| {
            let code = daily.weather_code.get(at).copied().flatten()?;
            let high = daily.temperature_2m_max.get(at).copied().flatten()?;
            let low = daily.temperature_2m_min.get(at).copied().flatten()?;
            let (condition, summary) = describe(code);
            let probability = daily
                .precipitation_probability_max
                .as_ref()
                .and_then(|p| p.get(at).copied().flatten());
            Some(Day {
                date: date.clone(),
                label: day_label(date, today.as_deref()),
                condition,
                summary,
                temp_max: round(high),
                temp_min: round(low),
                precip_chance: probability.map_or_else(
                    || implied_precipitation(condition),
                    |p| round(p).clamp(0, 100),
                ),
            })
        })
        .collect();
    if days.is_empty() {
        return Err(WeatherError::BadResponse);
    }
    let current = &reply.current;
    let (condition, summary) = describe(current.weather_code);
    Ok(Forecast {
        kind: "weather",
        place,
        units,
        current: Current {
            temp: round(current.temperature_2m),
            feels_like: round(current.apparent_temperature),
            condition,
            summary,
            is_day: current.is_day == 1.0,
            humidity: round(current.relative_humidity_2m),
            wind_speed: round(current.wind_speed_10m),
            wind_unit: if units == "imperial" { "mph" } else { "km/h" },
        },
        days,
        dates: daily.time.clone(),
    })
}

fn forecast(run: &Run, asked: Option<&str>) -> Result<Forecast, WeatherError> {
    let units = if run.general["units"] == "imperial" {
        "imperial"
    } else {
        "metric"
    };
    let location = &run.general["weatherLocation"];
    let mode = location["mode"].as_str().unwrap_or("auto");
    let city = location["city"].as_str().unwrap_or_default().trim();
    let asked = asked.map(str::trim).filter(|place| !place.is_empty());
    let key = match asked {
        Some(place) => format!("{units}|place:{}", place.to_lowercase()),
        None => format!("{units}|default:{mode}:{}", city.to_lowercase()),
    };
    let now = run.context.now;
    let mut cache = run
        .weather
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if let Some(at) = cache.forecasts.iter().position(|(k, _, _)| *k == key) {
        let entry = cache.forecasts.remove(at);
        if now - entry.1 < FORECAST_CACHE_MS {
            let value = entry.2.clone();
            cache.forecasts.push(entry);
            return Ok(value);
        }
    }
    let place = match asked {
        Some(place) => geocode(run, place)?,
        None => default_place(run, &mut cache, mode, city)?,
    };
    let reply: Reply =
        serde_json::from_value(request(run, &forecast_url(&place, units), TIMEOUT_MS)?)
            .map_err(|_| WeatherError::BadResponse)?;
    let value = read_forecast(reply, place.label, units, now)?;
    cache.forecasts.push((key, now, value.clone()));
    if cache.forecasts.len() > CACHE_SIZE {
        cache.forecasts.remove(0);
    }
    Ok(value)
}

/// The day of the forecast that is asked about: the calendar day that a follow-up keeps, wherever midnight has put it,
/// and otherwise the offset from today. None when the forecast has that date without its values.
fn day_of(forecast: &Forecast, slots: &Value) -> Option<usize> {
    let days = &forecast.days;
    let at = |date: &str| days.iter().position(|day| day.date == date);
    if let Some(date) = slots["date"].as_str() {
        if let Some(kept) = at(date) {
            return Some(kept);
        }
        if forecast.dates.iter().any(|listed| listed == date) {
            return None;
        }
        // A day that has passed is not in a forecast any more: today is what there is of it.
        if days.first().is_some_and(|first| date < first.date.as_str()) {
            return Some(0);
        }
    }
    let asked = slots["day"].as_f64().unwrap_or(0.0).max(0.0) as usize;
    let last = forecast.dates.len().saturating_sub(1);
    at(forecast.dates.get(asked.min(last))?)
}

fn degrees(value: i64) -> String {
    if value < 0 {
        format!("minus {}", value.unsigned_abs())
    } else {
        value.to_string()
    }
}

fn rain_verdict(day: &Day, focus: usize, city: &str) -> (String, String) {
    let noun = if day.condition == "snow" {
        "snow"
    } else {
        "rain"
    };
    let name = weekday(&day.date);
    let when = match focus {
        0 => "today".to_string(),
        1 => "tomorrow".to_string(),
        _ if !name.is_empty() => format!("on {name}"),
        _ => day.label.to_lowercase(),
    };
    let percent = day.precip_chance;
    let text = percent.to_string();
    let article = if text.starts_with('8') || text.starts_with("11") || text.starts_with("18") {
        "an"
    } else {
        "a"
    };
    let chance = format!("{article} {percent} percent chance");
    if percent >= 60 {
        (
            format!("Yes — {noun} is likely {when} ({percent}%)"),
            format!("Yes: {chance} of {noun} {when} in {city}."),
        )
    } else if percent >= 30 {
        (
            format!("Possibly — there's a {percent}% chance of {noun} {when}"),
            format!("Possibly: {chance} of {noun} {when} in {city}."),
        )
    } else if percent >= 10 {
        (
            format!("Probably not — only a {percent}% chance of {noun} {when}"),
            format!("Probably not: only {chance} of {noun} {when} in {city}."),
        )
    } else {
        (
            format!("No — {noun} isn't expected {when} ({percent}%)"),
            format!("No, {noun} isn't expected {when} in {city}."),
        )
    }
}

fn speech_for(forecast: &Forecast, day: &Day, question: &str, focus: usize, city: &str) -> String {
    let current = &forecast.current;
    if focus == 0 {
        if question == "temperature" {
            return format!(
                "It's {} degrees in {city}, feels like {}.",
                degrees(current.temp),
                degrees(current.feels_like)
            );
        }
        return format!(
            "It's {} degrees and {} in {city}.",
            degrees(current.temp),
            current.summary.to_lowercase()
        );
    }
    let name = weekday(&day.date);
    let when = match focus {
        1 => "Tomorrow",
        _ if !name.is_empty() => name,
        _ => &day.label,
    };
    if question == "temperature" {
        return format!(
            "{when} in {city}, the high is {} and the low is {}.",
            degrees(day.temp_max),
            degrees(day.temp_min)
        );
    }
    format!(
        "{when} in {city}: {}, high {}, low {}, {} percent chance of rain.",
        day.summary.to_lowercase(),
        degrees(day.temp_max),
        degrees(day.temp_min),
        day.precip_chance
    )
}

fn copy_text(forecast: &Forecast) -> String {
    let unit = if forecast.units == "imperial" {
        "F"
    } else {
        "C"
    };
    let current = &forecast.current;
    let mut lines = vec![format!(
        "Weather in {}: {}°{unit}, {} (feels like {}°{unit})",
        forecast.place,
        current.temp,
        current.summary.to_lowercase(),
        current.feels_like
    )];
    if let Some(today) = forecast.days.first() {
        lines.push(format!(
            "Today: {}, high {}°{unit}, low {}°{unit}, {}% chance of rain",
            today.summary.to_lowercase(),
            today.temp_max,
            today.temp_min,
            today.precip_chance
        ));
    }
    lines.join("\n")
}

fn failed(error: WeatherError, slots: &Value, run: &Run) -> Outcome {
    let (icon, title, detail) = match error {
        WeatherError::NoNetwork => (
            "wifi",
            "I couldn't reach the weather service".to_string(),
            "Check your connection.",
        ),
        WeatherError::NotFound => (
            "weather",
            format!(
                "I couldn't find a place called {}",
                title_case(slots["place"].as_str().unwrap_or("that"))
            ),
            "Try another spelling or a nearby city.",
        ),
        WeatherError::NoLocation => (
            "weather",
            "I couldn't work out where you are".to_string(),
            "Ask for a city, like \"weather in Paris\", or set your city in Settings.",
        ),
        WeatherError::BadResponse => (
            "weather",
            "The weather service had a problem".to_string(),
            "Please try again in a moment.",
        ),
    };
    let speech = match error {
        WeatherError::NoLocation => "Say a city, like weather in Paris.".to_string(),
        WeatherError::NotFound | WeatherError::NoNetwork | WeatherError::BadResponse => {
            format!("{title}.")
        }
    };
    Outcome {
        cards: vec![run.status("error", icon, &title, Some(detail))],
        speech: Some(speech),
        ..Outcome::default()
    }
}

pub(super) fn weather(slots: &Value, run: &Run) -> Outcome {
    let forecast = match forecast(run, slots["place"].as_str()) {
        Ok(forecast) => forecast,
        Err(error) => return failed(error, slots, run),
    };
    let Some((focus, day)) =
        day_of(&forecast, slots).and_then(|focus| Some((focus, forecast.days.get(focus)?)))
    else {
        return failed(WeatherError::BadResponse, slots, run);
    };
    let city = forecast
        .place
        .split(',')
        .next()
        .map_or(forecast.place.as_str(), str::trim);
    let question = slots["question"].as_str().unwrap_or("general");
    // Named by the calendar (the label), not by its place in the list: a day without values leaves a gap there.
    let ahead = match day.label.as_str() {
        "Today" => 0,
        "Tomorrow" => 1,
        _ => 2,
    };
    let verdict = (question == "rain").then(|| rain_verdict(day, ahead, city));
    let url = format!(
        "https://www.bing.com/search?q={}",
        encode_component(&format!("weather {}", forecast.place))
    );
    let mut fields = serde_json::to_value(&forecast).unwrap_or_default();
    fields["focusDay"] = json!(focus);
    fields["copyText"] = json!(copy_text(&forecast));
    fields["openUrl"] = json!(url);
    fields["verdict"] = json!(verdict.as_ref().map(|(text, _)| text));
    let speech = verdict.map_or_else(
        || speech_for(&forecast, day, question, ahead, city),
        |(_, speech)| speech,
    );
    let mut context = json!({ "focusDay": focus, "focusDate": day.date });
    if !slots["place"].is_null() {
        context["place"] = json!(forecast.place);
    }
    Outcome {
        cards: vec![run.card("weather", fields)],
        speech: Some(speech),
        context: Some(context),
        ..Outcome::default()
    }
}
