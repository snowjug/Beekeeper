//! The recogniser against the real library and model. Runs when the environment says where they are:
//! BEEKEEPER_VOSK_LIB (the library file), BEEKEEPER_VOSK_MODEL (the unpacked model folder) and BEEKEEPER_VOSK_WAV
//! (16-bit mono audio of someone saying "hey beekeeper").

use std::path::PathBuf;

use beekeeper_speech::vosk::{Heard, Vosk};

const GRAMMAR: &str = r#"["hey beekeeper","hey bee keeper","[unk]"]"#;

fn env_path(name: &str) -> Option<PathBuf> {
    std::env::var_os(name).map(PathBuf::from)
}

fn read_wav(path: PathBuf) -> (Vec<f32>, u32) {
    let mut reader = hound::WavReader::open(path).expect("a WAV file");
    let spec = reader.spec();
    assert_eq!((spec.channels, spec.bits_per_sample), (1, 16));
    let samples = reader
        .samples::<i16>()
        .map(|s| f32::from(s.expect("a sample")) / 32768.0)
        .collect();
    (samples, spec.sample_rate)
}

#[test]
fn hears_the_wake_phrase_and_nothing_in_silence() {
    let (Some(library), Some(folder), Some(wav)) = (
        env_path("BEEKEEPER_VOSK_LIB"),
        env_path("BEEKEEPER_VOSK_MODEL"),
        env_path("BEEKEEPER_VOSK_WAV"),
    ) else {
        eprintln!(
            "skipped: BEEKEEPER_VOSK_LIB, BEEKEEPER_VOSK_MODEL or BEEKEEPER_VOSK_WAV is not set"
        );
        return;
    };
    let vosk = Vosk::load(&library).expect("libvosk");
    let model = vosk.model(&folder).expect("the model");
    let (speech, rate) = read_wav(wav);

    let mut recognizer = model.recognizer(rate, GRAMMAR).expect("a recogniser");
    let silence = vec![0.0; rate as usize];
    assert_eq!(
        recognizer
            .accept(&silence)
            .map(|h| h.text)
            .unwrap_or_default(),
        ""
    );
    assert_eq!(recognizer.flush().text, "");

    let mut heard: Vec<Heard> = Vec::new();
    let pause = vec![0.0; rate as usize / 2];
    for chunk in pause
        .chunks(rate as usize / 10)
        .chain(speech.chunks(rate as usize / 10))
        .chain(pause.chunks(rate as usize / 10))
    {
        heard.extend(recognizer.accept(chunk));
    }
    heard.push(recognizer.flush());
    let words: Vec<_> = heard.iter().flat_map(|h| &h.words).collect();
    let text = words
        .iter()
        .map(|w| w.word.as_str())
        .collect::<Vec<_>>()
        .join(" ");
    assert!(
        text.contains("hey beekeeper") || text.contains("hey bee keeper"),
        "heard: {text:?}"
    );
    assert!(
        words
            .iter()
            .all(|w| (0.0..=1.0).contains(&w.conf) && w.end >= w.start)
    );
}

#[test]
fn word_times_count_from_the_first_audio_of_the_recogniser() {
    let (Some(library), Some(folder), Some(wav)) = (
        env_path("BEEKEEPER_VOSK_LIB"),
        env_path("BEEKEEPER_VOSK_MODEL"),
        env_path("BEEKEEPER_VOSK_WAV"),
    ) else {
        return;
    };
    let model = Vosk::load(&library)
        .expect("libvosk")
        .model(&folder)
        .expect("the model");
    let (speech, rate) = read_wav(wav);
    let mut recognizer = model.recognizer(rate, GRAMMAR).expect("a recogniser");
    let silence = vec![0.0; rate as usize];
    let mut starts = Vec::new();
    for _ in 0..2 {
        let mut heard: Vec<Heard> = Vec::new();
        for chunk in speech
            .chunks(rate as usize / 10)
            .chain(silence.chunks(rate as usize / 10))
        {
            heard.extend(recognizer.accept(chunk));
        }
        heard.push(recognizer.flush());
        let first = heard.iter().flat_map(|h| &h.words).next().expect("a word");
        starts.push(first.start);
    }
    // The wake listener cuts the audio of a phrase by these times.
    let second = starts[1] - (speech.len() + silence.len()) as f32 / rate as f32;
    assert!((second - starts[0]).abs() < 0.3, "{starts:?}");
}

#[test]
fn says_why_it_cannot_load() {
    let error = Vosk::load(&PathBuf::from("/no/such/libvosk"))
        .err()
        .expect("no library");
    assert!(error.to_string().contains("libvosk"));
}
