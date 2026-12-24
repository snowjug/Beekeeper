//! Dictation's text and audio, against the Electron app's (generated/dictation-cases.json).

use beekeeper_core::bar::Rect;
use beekeeper_core::dictation::text::post_process;
use beekeeper_core::dictation::{
    AudioFacts, Key, abort_message, analyze_audio, keys, messages, pill_bounds, privileged,
    transcribe_error_message,
};
use serde::Deserialize;

#[derive(Deserialize)]
struct Cases {
    clips: Clips,
    text: Vec<Vec<String>>,
    audio: Vec<Recording>,
}

#[derive(Deserialize)]
struct Clips {
    loud: AudioFacts,
    short: AudioFacts,
    faint: AudioFacts,
}

#[derive(Deserialize)]
struct Recording {
    stretches: Vec<(f64, f64)>,
    facts: AudioFacts,
}

fn cases() -> Cases {
    serde_json::from_str(include_str!("../generated/dictation-cases.json")).expect("the cases")
}

/// As gen/contract.ts makes it: `[seconds, amplitude]` stretches, the samples alternating in sign.
fn signal(stretches: &[(f64, f64)]) -> Vec<f32> {
    let mut samples = Vec::new();
    for &(seconds, level) in stretches {
        for _ in 0..(seconds * 16_000.0).round() as usize {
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
fn types_what_the_electron_app_types() {
    let cases = cases();
    let clips = [cases.clips.loud, cases.clips.short, cases.clips.faint];
    let mut wrong = Vec::new();
    for case in &cases.text {
        let raw = &case[0];
        let mut got = vec![
            post_process(raw, true, None),
            post_process(raw, false, None),
        ];
        got.extend(
            clips
                .iter()
                .map(|&clip| post_process(raw, true, Some(clip))),
        );
        if got != case[1..] {
            wrong.push(format!("{raw:?}: {got:?}, not {:?}", &case[1..]));
        }
    }
    assert!(
        wrong.is_empty(),
        "{} wrong:\n{}",
        wrong.len(),
        wrong.join("\n")
    );
}

#[test]
fn measures_a_recording_as_the_electron_app_does() {
    for recording in cases().audio {
        let got = analyze_audio(&signal(&recording.stretches), 16_000);
        let expected = recording.facts;
        assert_eq!(
            (got.duration_ms, got.voiced_ms),
            (expected.duration_ms, expected.voiced_ms),
            "{:?}",
            recording.stretches
        );
        assert!((got.peak_rms - expected.peak_rms).abs() < 1e-9);
    }
}

#[test]
fn keys_type_line_breaks_as_enter_and_skip_controls() {
    assert_eq!(
        keys("a\r\nb\n\tc\u{7}é😀\r"),
        [
            (Some(Key::Char('a')), 1),
            (Some(Key::Enter), 2),
            (Some(Key::Char('b')), 1),
            (Some(Key::Enter), 1),
            (Some(Key::Tab), 1),
            (Some(Key::Char('c')), 1),
            (None, 1),
            (Some(Key::Char('é')), 1),
            (Some(Key::Char('😀')), 1),
            (Some(Key::Enter), 1),
        ]
    );
}

#[test]
fn the_pill_stays_inside_the_work_area_at_any_scaling() {
    let area = |x, y, width, height| Rect {
        x,
        y,
        width,
        height,
    };
    assert_eq!(
        pill_bounds(area(0.0, 0.0, 1920.0, 1040.0), 1.0),
        area(780.0, 928.0, 360.0, 84.0)
    );
    for (work, scale) in [
        // A portrait screen left of and above the first, at 400 %: the pill would be 1440 wide.
        (area(-1080.0, -1920.0, 1080.0, 1872.0), 4.0),
        // A work area lower than the pill and its margin.
        (area(1920.0, -300.0, 800.0, 90.0), 1.0),
        (area(0.0, 0.0, 300.0, 60.0), 1.25),
    ] {
        let pill = pill_bounds(work, scale);
        assert!(
            pill.x >= work.x
                && pill.y >= work.y
                && pill.x + pill.width <= work.x + work.width
                && pill.y + pill.height <= work.y + work.height,
            "{pill:?} in {work:?}"
        );
    }
}

#[test]
fn keeps_out_of_other_users_windows_and_administrator_prompts() {
    let status = |uid: u32| format!("Name:\tx\nUid:\t{uid}\t{uid}\t{uid}\t{uid}\nGid:\t1000\n");
    let own = status(1000);
    assert!(!privileged(
        &own,
        &status(1000),
        b"/usr/bin/gedit\0pkexec.md\0"
    ));
    // A setuid-root program that the user started.
    let setuid = "Uid:\t1000\t0\t0\t0\n".to_string();
    for (status, cmdline) in [
        (status(0), "/usr/bin/gedit\0"),
        (status(1001), "/usr/bin/gedit\0"),
        (setuid, "/usr/bin/gedit\0"),
        (String::new(), "/usr/bin/gedit\0"),
        (
            own.clone(),
            "/usr/lib/policykit-1-gnome/polkit-gnome-authentication-agent-1\0",
        ),
        (own.clone(), "/usr/bin/lxqt-policykit-agent\0"),
    ] {
        assert!(
            privileged(&own, &status, cmdline.as_bytes()),
            "{status:?} {cmdline:?}"
        );
    }
    assert!(privileged("", &status(1000), b"/usr/bin/gedit\0"));
}

#[test]
fn says_what_went_wrong() {
    assert_eq!(
        transcribe_error_message("The speech recognition model is not installed."),
        messages::NO_MODEL
    );
    assert_eq!(
        transcribe_error_message("sherpa-onnx could not be loaded"),
        messages::FAILED
    );
    assert_eq!(
        transcribe_error_message("The engine stopped"),
        messages::ENGINE
    );
    assert_eq!(abort_message("mic-busy"), Some(messages::MIC_BUSY));
    assert_eq!(abort_message("tired"), None);
}
