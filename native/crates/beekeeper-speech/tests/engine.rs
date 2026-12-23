//! The speech engine. Against the real library and models when BEEKEEPER_SHERPA_LIB and BEEKEEPER_SPEECH_MODELS say where
//! they are.

use std::path::PathBuf;
use std::time::Duration;

use beekeeper_speech::engine::Engine;

fn env_path(name: &str) -> Option<PathBuf> {
    std::env::var_os(name).map(PathBuf::from)
}

/// The same audio at Whisper's 16 kHz, by linear interpolation: good enough for a test.
fn at_16k(samples: &[f32], rate: u32) -> Vec<f32> {
    let step = f64::from(rate) / 16_000.0;
    (0..(samples.len() as f64 / step) as usize)
        .map(|n| {
            let at = n as f64 * step;
            let (low, part) = (at as usize, at.fract() as f32);
            let high = (low + 1).min(samples.len() - 1);
            samples[low] * (1.0 - part) + samples[high] * part
        })
        .collect()
}

#[test]
fn says_what_is_missing() {
    let engine = Engine::new(
        PathBuf::from("/no/such/library"),
        PathBuf::from("/no/such/models"),
        2,
        Duration::from_secs(60),
    );
    let status = engine.status();
    assert_eq!(status["engine"], "idle");
    for pack in ["supertonic-3", "whisper-small", "whisper-base"] {
        assert_eq!(status["packs"][pack]["state"], "missing");
    }
    assert!(status["loaded"]["stt"].is_null());
    let said = engine.synthesize("Hello.", "auto", 0, 1.0).err();
    assert!(said.is_some_and(|why| why.contains("not installed")));
    let heard = engine.transcribe(&[0.0; 16_000], "auto", "small").err();
    assert!(heard.is_some_and(|why| why.contains("not installed")));
    assert_eq!(
        engine.synthesize("  ", "en", 0, 1.0).err().as_deref(),
        Some("There is nothing to say.")
    );
}

#[test]
fn speaks_and_hears_and_lets_go() {
    let (Some(library), Some(models)) = (
        env_path("BEEKEEPER_SHERPA_LIB"),
        env_path("BEEKEEPER_SPEECH_MODELS"),
    ) else {
        return;
    };
    let engine = Engine::new(library, models, 2, Duration::ZERO);
    let status = engine.status();
    assert_eq!(status["packs"]["supertonic-3"]["state"], "ready");
    engine.preload(true, false, "small");
    assert_eq!(engine.status()["loaded"]["tts"], true);

    let spoken = engine
        .synthesize("What time is it?", "auto", 0, 1.0)
        .expect("speech");
    assert_eq!((spoken.lang, spoken.sample_rate), ("en", 44_100));
    assert_eq!(spoken.duration_ms, spoken.samples.len() as u64 * 10 / 441);
    let heard = engine
        .transcribe(
            &at_16k(&spoken.samples, spoken.sample_rate),
            "auto",
            "small",
        )
        .expect("words");
    assert_eq!(heard.lang, "en");
    assert!(
        heard.text.to_lowercase().contains("time"),
        "{:?}",
        heard.text
    );
    assert_eq!(engine.status()["engine"], "ready");

    engine.release_idle();
    let status = engine.status();
    assert_eq!(
        (status["engine"].as_str(), &status["loaded"]["tts"]),
        (Some("idle"), &false.into())
    );
}
