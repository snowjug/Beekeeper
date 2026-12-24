//! The weather answers, from canned Open-Meteo and location replies.

use std::cell::RefCell;
use std::sync::Mutex;

use beekeeper_core::actions::{
    Battery, FetchError, Outcome, Platform, Run, Stops, SystemError, Volume, WeatherCache, answer,
};
use beekeeper_core::commands::{Context, Intent, normalize::normalize};
use chrono::Utc;
use serde_json::{Value, json};

/// Monday 15 June 2026, 10:30 UTC.
const NOW: i64 = 1_781_519_400_000;

#[derive(Default)]
struct Web {
    asked: RefCell<Vec<String>>,
    offline: bool,
    /// The day of the forecast that comes without its values (0 today, 1 tomorrow).
    gap: Option<usize>,
}

fn forecast() -> Value {
    let dates: Vec<String> = (15..22).map(|day| format!("2026-06-{day}")).collect();
    json!({
        "utc_offset_seconds": 7200,
        "current": {
            "temperature_2m": 18.5, "apparent_temperature": -0.4, "relative_humidity_2m": 60,
            "weather_code": 2, "is_day": 1, "wind_speed_10m": 11.2
        },
        "daily": {
            "time": dates,
            "weather_code": [1, 63, 3, 3, 3, 3, 3],
            "temperature_2m_max": [21.4, 17.5, 20, 20, 20, 20, 20],
            "temperature_2m_min": [12, 11, 12, 12, 12, 12, 12],
            "precipitation_probability_max": [10, 80, 0, 0, 0, 0, 0]
        }
    })
}

impl Platform for Web {
    fn open_url(&self, _: &str) -> bool {
        true
    }
    fn get_json(&self, url: &str, _: u64) -> Result<Value, FetchError> {
        self.asked.borrow_mut().push(url.to_string());
        if self.offline {
            return Err(FetchError::Network);
        }
        Ok(match url {
            _ if url
                .starts_with("https://geocoding-api.open-meteo.com/v1/search?name=atlantis") =>
            {
                json!({})
            }
            _ if url.starts_with("https://geocoding-api.open-meteo.com") => json!({ "results": [{
                "name": "Paris", "latitude": 48.85341, "longitude": 2.3488, "country": "France",
                "country_code": "FR", "admin1": "Île-de-France"
            }] }),
            "https://ipwho.is/" => json!({ "success": false }),
            "https://get.geojs.io/v1/ip/geo.json" => json!({
                "city": "Pune", "country": "India", "latitude": "18.52", "longitude": "73.86"
            }),
            _ if self.gap.is_some() => {
                let mut reply = forecast();
                reply["daily"]["temperature_2m_max"][self.gap.unwrap_or_default()] = Value::Null;
                reply
            }
            _ => forecast(),
        })
    }
    fn volume(&self) -> Result<Volume, SystemError> {
        unreachable!()
    }
    fn set_volume(&self, _: u8) -> Result<Volume, SystemError> {
        unreachable!()
    }
    fn adjust_volume(&self, _: i16) -> Result<Volume, SystemError> {
        unreachable!()
    }
    fn set_muted(&self, _: bool) -> Result<Volume, SystemError> {
        unreachable!()
    }
    fn brightness(&self) -> Result<Option<u8>, SystemError> {
        unreachable!()
    }
    fn set_brightness(&self, _: u8) -> Result<u8, SystemError> {
        unreachable!()
    }
    fn battery(&self) -> Result<Battery, SystemError> {
        unreachable!()
    }
    fn lock(&self) -> Result<(), SystemError> {
        unreachable!()
    }
}

fn ask(web: &Web, cache: &Mutex<WeatherCache>, slots: Value) -> Outcome {
    let context = Context {
        now: NOW,
        zone: &Utc,
        heard: false,
        turns: &[],
    };
    let intent = Intent {
        id: "weather",
        score: 1.0,
        slots,
        input: normalize("weather"),
    };
    let general = json!({ "units": "metric", "weatherLocation": { "mode": "auto", "city": "" } });
    let run = Run {
        context: &context,
        zone_name: "UTC",
        read_only: &|| true,
        local_only: false,
        cover_captures: false,
        platform: web,
        new_id: &|| "1".to_string(),
        general: &general,
        weather: cache,
        timers: &Mutex::default(),
        notes: &Mutex::default(),
        confirms: &Mutex::default(),
        ticket: &Stops::default().request(),
        last_answer: None,
    };
    answer("weather", Some(&intent), &run)
}

#[test]
fn a_named_place_and_a_question_about_rain() {
    let web = Web::default();
    let cache = Mutex::new(WeatherCache::default());
    let rain = ask(
        &web,
        &cache,
        json!({ "place": "paris", "day": 1, "question": "rain" }),
    );
    let card = &rain.cards[0];
    assert_eq!(card["place"], "Paris, France");
    assert_eq!(card["verdict"], "Yes — rain is likely tomorrow (80%)");
    assert_eq!(
        rain.speech.as_deref(),
        Some("Yes: an 80 percent chance of rain tomorrow in Paris.")
    );
    let labels: Vec<&str> = (0..3)
        .filter_map(|i| card["days"][i]["label"].as_str())
        .collect();
    assert_eq!(labels, ["Today", "Tomorrow", "Wed"]);
    assert_eq!(card["current"]["feelsLike"], 0);
    assert_eq!(card["days"][1]["tempMax"], 18);
    assert_eq!(
        rain.context,
        Some(json!({ "place": "Paris, France", "focusDay": 1, "focusDate": "2026-06-16" }))
    );
}

#[test]
fn where_this_pc_is_asked_once_and_the_answer_is_kept() {
    let web = Web::default();
    let cache = Mutex::new(WeatherCache::default());
    let here = ask(&web, &cache, json!({ "day": 0, "question": "general" }));
    assert_eq!(here.cards[0]["place"], "Pune, India");
    assert_eq!(
        here.speech.as_deref(),
        Some("It's 19 degrees and partly cloudy in Pune.")
    );
    let asked = web.asked.borrow().len();
    ask(&web, &cache, json!({ "day": 0, "question": "general" }));
    assert_eq!(web.asked.borrow().len(), asked);
}

#[test]
fn a_day_without_values_is_not_another_days() {
    let web = Web {
        gap: Some(1),
        ..Web::default()
    };
    let cache = Mutex::new(WeatherCache::default());
    let tomorrow = ask(&web, &cache, json!({ "day": 1, "question": "general" }));
    assert_ne!(tomorrow.cards[0]["kind"], "weather", "{:?}", tomorrow.cards);
    let after = ask(&web, &cache, json!({ "day": 2, "question": "rain" }));
    assert_eq!(after.context.unwrap()["focusDate"], "2026-06-17");
    assert_eq!(
        after.speech.as_deref(),
        Some("No, rain isn't expected on Wednesday in Pune.")
    );
    // Without today, tomorrow is first in the list: it is still tomorrow, not what it is like now.
    let web = Web {
        gap: Some(0),
        ..Web::default()
    };
    let slots = json!({ "day": 1, "question": "temperature" });
    let tomorrow = ask(&web, &Mutex::default(), slots);
    assert_eq!(
        tomorrow.speech.as_deref(),
        Some("Tomorrow in Pune, the high is 18 and the low is 11.")
    );
}

#[test]
fn what_cannot_be_looked_up_is_said() {
    let cache = Mutex::new(WeatherCache::default());
    let unknown = ask(
        &Web::default(),
        &cache,
        json!({ "place": "atlantis", "day": 0, "question": "general" }),
    );
    assert_eq!(
        unknown.cards[0]["title"],
        "I couldn't find a place called Atlantis"
    );
    let offline = Web {
        offline: true,
        ..Web::default()
    };
    let unreachable = ask(&offline, &cache, json!({ "day": 0, "question": "general" }));
    // Offline, no provider says where this PC is.
    assert_eq!(
        unreachable.cards[0]["title"],
        "I couldn't work out where you are"
    );
    let named = ask(
        &offline,
        &cache,
        json!({ "place": "paris", "day": 0, "question": "general" }),
    );
    assert_eq!(
        named.cards[0]["title"],
        "I couldn't reach the weather service"
    );
}
