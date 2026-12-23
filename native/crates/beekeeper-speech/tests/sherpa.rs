//! The natural voice and Whisper against the real library and models. Runs when the environment says where they are:
//! BEEKEEPER_SHERPA_LIB (the library file) and BEEKEEPER_SPEECH_MODELS (the folder of the packs).

use std::path::PathBuf;

use beekeeper_speech::sherpa::{Sherpa, SherpaError};

fn env_path(name: &str) -> Option<PathBuf> {
    std::env::var_os(name).map(PathBuf::from)
}

/// The same audio at Whisper's 16 kHz, by linear interpolation: good enough for a test.
fn at_16k(samples: &[f32], rate: u32) -> Vec<f32> {
    let step = f64::from(rate) / 16_000.0;
    (0..(samples.len() as f64 / step) as usize)
        .map(|n| {
            let at = n as f64 * step;
            let (low, part) = (at as usize, (at.fract()) as f32);
            let high = (low + 1).min(samples.len() - 1);
            samples[low] * (1.0 - part) + samples[high] * part
        })
        .collect()
}

#[test]
fn the_voice_is_heard_by_whisper() {
    let (Some(library), Some(models)) = (
        env_path("BEEKEEPER_SHERPA_LIB"),
        env_path("BEEKEEPER_SPEECH_MODELS"),
    ) else {
        eprintln!("skipped: BEEKEEPER_SHERPA_LIB or BEEKEEPER_SPEECH_MODELS is not set");
        return;
    };
    let sherpa = Sherpa::load(&library).expect("sherpa-onnx");
    let mut voice = sherpa
        .voice(&models.join("supertonic-3"), 2)
        .expect("the voice");
    let size = if models.join("whisper-small").is_dir() {
        "small"
    } else {
        "base"
    };
    let mut whisper = sherpa
        .whisper(&models.join(format!("whisper-{size}")), size, 2)
        .expect("Whisper");

    let (english, rate) = voice
        .say("Open the calculator, please.", "en", 0, 1.0)
        .expect("speech");
    eprintln!("english: {} samples at {rate}", english.len());
    assert!(english.len() > rate as usize / 2, "{}", english.len());
    let (text, lang) = whisper.hear(&at_16k(&english, rate), "").expect("words");
    assert_eq!(lang, "en", "{text}");
    assert!(text.to_lowercase().contains("calculator"), "{text:?}");

    // Whisper base is weak in Hindi (the Electron app hears the same): only the language is checked.
    let (hindi, rate) = voice.say("आज मौसम कैसा है?", "hi", 5, 1.0).expect("speech");
    eprintln!("hindi: {} samples at {rate}", hindi.len());
    let (text, lang) = whisper.hear(&at_16k(&hindi, rate), "hi").expect("words");
    assert_eq!(lang, "hi", "{text}");
    assert!(!text.is_empty());
}

#[test]
fn says_why_it_cannot_load() {
    let error = Sherpa::load(&PathBuf::from("/no/such/libsherpa-onnx-c-api.so"))
        .err()
        .expect("no library");
    assert!(matches!(&error, SherpaError::Library(why) if why.contains("not found")));
}
