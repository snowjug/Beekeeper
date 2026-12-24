//! The logic around the speech models, against the Electron app's (generated/speech-cases.json).

use std::cell::RefCell;
use std::fs;
use std::path::PathBuf;

use beekeeper_core::actions::{Battery, ErrorKind, Platform, SystemError, Volume};
use beekeeper_core::apps::{AppKind, InstalledApp};
use beekeeper_core::speech::{
    Told, detect_language, hearable, language, open_mic_settings, pack_ready, packs, recording,
    speak_request, split_for_whisper, transcribe, trim_silence, voice_sid, whisper_size,
};
use serde::Deserialize;
use serde_json::json;

#[derive(Deserialize)]
struct Cases {
    split: Vec<Split>,
    trim: Vec<Trim>,
    languages: Vec<(String, String)>,
}

#[derive(Deserialize)]
struct Split {
    stretches: Vec<(f64, f64)>,
    lengths: Vec<usize>,
}

#[derive(Deserialize)]
struct Trim {
    rate: u32,
    stretches: Vec<(f64, f64)>,
    from: usize,
    length: usize,
}

fn cases() -> Cases {
    serde_json::from_str(include_str!("../generated/speech-cases.json")).expect("the cases")
}

/// As gen/contract.ts makes it: `[seconds, amplitude]` stretches, the samples alternating in sign.
fn signal(stretches: &[(f64, f64)], rate: u32) -> Vec<f32> {
    let mut samples = Vec::new();
    for &(seconds, level) in stretches {
        for _ in 0..(seconds * f64::from(rate)).round() as usize {
            let level = level as f32;
            samples.push(if samples.len() % 2 == 0 {
                level
            } else {
                -level
            });
        }
    }
    samples
}

#[test]
fn cuts_and_trims_as_the_electron_app_does() {
    for case in cases().split {
        let samples = signal(&case.stretches, 16_000);
        let lengths: Vec<_> = split_for_whisper(&samples)
            .iter()
            .map(|c| c.len())
            .collect();
        assert_eq!(lengths, case.lengths, "{:?}", case.stretches);
    }
    for case in cases().trim {
        let samples = signal(&case.stretches, case.rate);
        let kept = trim_silence(&samples, case.rate);
        let from = (kept.as_ptr() as usize - samples.as_ptr() as usize) / 4;
        assert_eq!(
            (from, kept.len()),
            (case.from, case.length),
            "{:?}",
            case.stretches
        );
    }
}

#[test]
fn takes_the_language_that_the_electron_app_does() {
    for (text, lang) in cases().languages {
        assert_eq!(detect_language(&text), lang, "{text:?}");
    }
}

/// What the models were asked: the window's length and the language.
fn heard_as(
    samples: &[f32],
    requested: &str,
    answers: &[(&str, &str)],
) -> (Vec<(usize, String)>, (String, String)) {
    let mut answers = answers.iter();
    let mut asked = Vec::new();
    let said = transcribe::<()>(samples, requested, |chunk, language| {
        asked.push((chunk.len(), language.to_string()));
        let (text, lang) = answers.next().expect("an answer");
        Ok((text.to_string(), lang.to_string()))
    })
    .expect("heard");
    (asked, said)
}

#[test]
fn hears_an_accent_as_english_and_keeps_to_the_first_language() {
    let long = vec![0.1; 16_000 * 40];
    let (asked, said) = heard_as(
        &long,
        "auto",
        &[
            ("Offne die Tur", "de"),
            (" Open the", "en"),
            ("door ", "en"),
        ],
    );
    let languages: Vec<_> = asked.iter().map(|(_, l)| l.as_str()).collect();
    assert_eq!(languages, ["", "en", "en"]);
    assert_eq!(asked[0].0, asked[1].0);
    assert_eq!(said, ("Open the door".into(), "en".into()));

    let (asked, said) = heard_as(&long, "auto", &[("दरवाज़ा", "hi"), ("खोलो", "hi")]);
    assert_eq!(asked[1].1, "hi");
    assert_eq!(said, ("दरवाज़ा खोलो".into(), "hi".into()));
}

#[test]
fn hears_in_the_asked_language() {
    let short = vec![0.1; 16_000];
    let (asked, said) = heard_as(&short, "hi", &[("", "de")]);
    assert_eq!(asked, [(16_000, "hi".to_string())]);
    assert_eq!(said, (String::new(), "hi".into()));
}

#[test]
fn says_which_packs_are_there() {
    let root = std::env::temp_dir().join(format!("beekeeper-packs-{}", std::process::id()));
    let folder: PathBuf = root.join("whisper-base");
    fs::create_dir_all(&folder).expect("a folder");
    assert!(packs().any(|pack| pack == "whisper-base"));
    assert!(!pack_ready(&root, "whisper-base"));
    // Sparse files of the real sizes.
    for (name, bytes) in [
        ("base-encoder.int8.onnx", 29_120_534),
        ("base-decoder.int8.onnx", 130_672_026),
        ("base-tokens.txt", 816_730),
    ] {
        fs::File::create(folder.join(name))
            .and_then(|file| file.set_len(bytes))
            .expect("a file");
    }
    assert!(!pack_ready(&root, "whisper-base"), "no marker yet");
    fs::write(folder.join("pack.json"), "{}").expect("the marker");
    assert!(pack_ready(&root, "whisper-base"));
    assert!(!pack_ready(&root, "whisper-small"));
    assert!(!pack_ready(&root, "nothing"));
    fs::write(folder.join("base-tokens.txt"), "cut off").expect("a change");
    assert!(!pack_ready(&root, "whisper-base"));
    fs::remove_dir_all(&root).expect("removed");
}

#[test]
fn a_pack_installed_while_it_runs_is_told_to_the_page_before_it_listens() {
    let root =
        PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join(format!("told-{}", std::process::id()));
    let state = || json!({ "whisper-base": pack_ready(&root, "whisper-base") });
    let mut told = Told::default();
    // The page asks at its start, when there is no pack.
    told.heard("assistant", &state());
    assert_eq!(told.news("assistant", state()), None);

    // The Electron app installs it meanwhile.
    let folder = root.join("whisper-base");
    fs::create_dir_all(&folder).expect("a folder");
    for (name, bytes) in [
        ("base-encoder.int8.onnx", 29_120_534),
        ("base-decoder.int8.onnx", 130_672_026),
        ("base-tokens.txt", 816_730),
    ] {
        fs::File::create(folder.join(name))
            .and_then(|file| file.set_len(bytes))
            .expect("a file");
    }
    fs::write(folder.join("pack.json"), "{}").expect("the marker");

    let ready = json!({ "whisper-base": true });
    assert_eq!(told.news("assistant", state()), Some(ready.clone()));
    assert_eq!(told.news("assistant", state()), None);
    // Each page heard what it heard.
    assert_eq!(told.news("dictation", state()), Some(ready));
    fs::remove_dir_all(&root).expect("removed");
}

/// Notes what is launched; `refuses` makes it fail.
#[derive(Default)]
struct Launcher {
    launched: RefCell<Vec<(AppKind, String)>>,
    refuses: bool,
}

impl Platform for Launcher {
    fn open_url(&self, _: &str) -> bool {
        false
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
    fn launch_app(&self, app: &InstalledApp) -> Result<(), SystemError> {
        self.launched
            .borrow_mut()
            .push((app.kind, app.target.clone()));
        if self.refuses {
            return Err(SystemError::new(ErrorKind::Failed, "Refused."));
        }
        Ok(())
    }
}

#[test]
fn opens_the_microphone_privacy_settings_or_says_where_they_are() {
    for (os, page) in [
        ("windows", "ms-settings:privacy-microphone"),
        (
            "macos",
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
        ),
    ] {
        let platform = Launcher::default();
        assert_eq!(open_mic_settings(&platform, os), Ok(()));
        assert_eq!(
            *platform.launched.borrow(),
            [(AppKind::Builtin, page.to_string())]
        );
    }

    let platform = Launcher::default();
    let said = open_mic_settings(&platform, "linux").expect_err("no page to open");
    assert!(said.contains("microphone"), "{said}");
    assert!(platform.launched.borrow().is_empty());

    let refused = Launcher {
        refuses: true,
        ..Launcher::default()
    };
    assert_eq!(
        open_mic_settings(&refused, "windows"),
        Err("Refused.".to_string())
    );
}

#[test]
fn takes_only_what_the_contract_does() {
    let spoken =
        speak_request(&json!({ "text": "Hi", "voice": "meera", "speed": 1.5 })).expect("a request");
    assert_eq!(spoken.lang, "auto");
    assert_eq!(spoken.voice.as_deref(), Some("meera"));
    assert_eq!(spoken.speed, Some(1.5));
    for wrong in [
        json!({}),
        json!({ "text": "" }),
        json!({ "text": "a".repeat(4001) }),
        json!({ "text": "Hi", "lang": "fr" }),
        json!({ "text": "Hi", "voice": "nobody" }),
        json!({ "text": "Hi", "voice": null }),
        json!({ "text": "Hi", "speed": 2.5 }),
    ] {
        assert_eq!(speak_request(&wrong), None, "{wrong}");
    }
    assert_eq!(language(Some(&json!("hi"))), Some("hi"));
    assert_eq!(language(Some(&json!(1))), None);

    let samples: Vec<u8> = (0..1600).flat_map(|_| 0.5f32.to_le_bytes()).collect();
    assert_eq!(recording(&samples), Some(vec![0.5; 1600]));
    assert_eq!(recording(&samples[4..]), None, "too short");
    assert_eq!(recording(&[samples.as_slice(), &[0]].concat()), None);
}

#[test]
fn picks_the_model_and_the_voice() {
    assert_eq!(whisper_size("small", |_| true), Some("small"));
    assert_eq!(
        whisper_size("small", |pack| pack == "whisper-base"),
        Some("base")
    );
    assert_eq!(whisper_size("base", |_| true), Some("base"));
    assert_eq!(whisper_size("base", |_| false), None);
    assert_eq!(voice_sid("meera"), 3);
    assert_eq!(voice_sid("nobody"), 0);
    assert!(!hearable(1599) && hearable(1600) && hearable(960_000) && !hearable(960_001));
}
