//! Dictation: speech typed into the app that has the keyboard. Ported from src/main/dictation of the Electron app.

pub mod controller;
pub mod text;

use std::sync::LazyLock;

use regex_lite::Regex;

use crate::bar::Rect;

/// The pill's window in logical pixels, and how far above the bottom of the work area it sits.
pub const PILL_SIZE: (f64, f64) = (360.0, 84.0);
const BOTTOM_MARGIN: f64 = 28.0;

/// The pill's window on a screen, in its pixels: at the bottom middle of the work area, no larger than it and wholly
/// inside it.
pub fn pill_bounds(work: Rect, scale: f64) -> Rect {
    let width = (PILL_SIZE.0 * scale).round().min(work.width);
    let height = (PILL_SIZE.1 * scale).round().min(work.height);
    let x = (work.x + (work.width - width) / 2.0).round();
    let y = (work.y + work.height - height - BOTTOM_MARGIN * scale)
        .round()
        .max(work.y);
    Rect {
        x,
        y,
        width,
        height,
    }
}

/// Programs that ask for administrator rights, whose windows no words are typed into.
const RIGHTS_PROMPTS: [&str; 5] = ["polkit", "policykit", "pkexec", "gksu", "kdesu"];

/// Whether dictation must not type into a window of the program whose `/proc/<pid>/status` and `cmdline` these are: its
/// user cannot be told, is root or not ours (as our own status says), or it asks for administrator rights.
pub fn privileged(own_status: &str, status: &str, cmdline: &[u8]) -> bool {
    // The real, effective, saved and file system's users.
    let users = |status: &str| -> Vec<u32> {
        let line = status.lines().find_map(|line| line.strip_prefix("Uid:"));
        line.into_iter()
            .flat_map(str::split_whitespace)
            .filter_map(|user| user.parse().ok())
            .collect()
    };
    let (ours, theirs) = (users(own_status), users(status));
    let program = cmdline.split(|&byte| byte == 0).next().unwrap_or_default();
    let program = program
        .rsplit(|&byte| byte == b'/')
        .next()
        .unwrap_or_default();
    let program = String::from_utf8_lossy(program).to_lowercase();
    theirs.is_empty()
        || theirs.iter().any(|user| *user == 0 || !ours.contains(user))
        || RIGHTS_PROMPTS.iter().any(|prompt| program.contains(prompt))
}

/// Frames quieter than this never count as voiced (matches the recorder's detector).
const MIN_VOICED_RMS: f64 = 0.012;
/// How far above the background (the quietest tenth of the frames) speech has to rise.
const FLOOR_MARGIN: f64 = 3.2;
const FRAME_MS: u64 = 20;

/// A key that types a part of a text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Key {
    Enter,
    Tab,
    Char(char),
}

/// The keys that type `text`, each with how many of its characters it stands for; control characters type nothing.
pub fn keys(text: &str) -> Vec<(Option<Key>, usize)> {
    let mut chars = text.chars().peekable();
    let mut keys = Vec::new();
    while let Some(c) = chars.next() {
        keys.push(match c {
            '\r' if chars.next_if_eq(&'\n').is_some() => (Some(Key::Enter), 2),
            '\r' | '\n' => (Some(Key::Enter), 1),
            '\t' => (Some(Key::Tab), 1),
            c if c.is_control() => (None, 1),
            c => (Some(Key::Char(c)), 1),
        });
    }
    keys
}

/// Facts about a recording that help to tell speech from the noise Whisper likes to "transcribe".
#[derive(Debug, Clone, Copy, PartialEq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioFacts {
    pub duration_ms: u64,
    /// Milliseconds of audio that is clearly louder than the background.
    pub voiced_ms: u64,
    /// RMS of the loudest 20 ms frame (0..1).
    pub peak_rms: f64,
}

/// Measures a mono recording: its length, its loudest moment and how much of it is speech-like.
pub fn analyze_audio(samples: &[f32], sample_rate: u32) -> AudioFacts {
    let duration_ms = crate::speech::duration_ms(samples.len(), sample_rate);
    if samples.is_empty() {
        return AudioFacts {
            duration_ms,
            voiced_ms: 0,
            peak_rms: 0.0,
        };
    }
    let frame = (f64::from(sample_rate) * FRAME_MS as f64 / 1000.0)
        .round()
        .max(1.0) as usize;
    let mut levels: Vec<f64> = samples
        .chunks(frame)
        .map(|chunk| {
            let sum: f64 = chunk.iter().map(|&s| f64::from(s) * f64::from(s)).sum();
            (sum / chunk.len() as f64).sqrt()
        })
        .collect();
    levels.sort_by(f64::total_cmp);
    let floor = levels[(levels.len() as f64 * 0.1).floor() as usize];
    let threshold = MIN_VOICED_RMS.max(floor * FLOOR_MARGIN);
    let voiced = levels.iter().filter(|&&level| level > threshold).count() as u64;
    AudioFacts {
        duration_ms,
        voiced_ms: voiced * FRAME_MS,
        peak_rms: levels.last().copied().unwrap_or(0.0),
    }
}

/// What the pill says. Short on purpose: the pill is a few hundred pixels wide.
pub mod messages {
    pub const DISABLED: &str = "Dictation is off in Settings";
    pub const NO_MODEL: &str = "Download the voice model in Settings > Voice";
    pub const ENGINE: &str = "The speech engine could not start. See Settings > Voice";
    pub const NOTHING_HEARD: &str = "I didn't catch that. Try again";
    pub const NO_TARGET: &str = "Click where you want to type, then try again";
    pub const COPIED: &str = if cfg!(target_os = "macos") {
        "Copied — press ⌘V"
    } else {
        "Copied — press Ctrl+V"
    };
    pub const LOST: &str = "Couldn't type or copy that. Try again";
    pub const FAILED: &str = "Dictation hit a problem. Try again";
    pub const UNRESPONSIVE: &str = "The dictation window did not respond. Try again";
    pub const MIC_DENIED: &str = "Microphone access is off. See Settings > Guardian and Windows";
    pub const MIC_OFF: &str = "The microphone is off in Settings > Guardian";
    pub const MIC_MISSING: &str = "No microphone found. Pick one in Settings > Voice";
    pub const MIC_BUSY: &str = "Another app is using the microphone";
}

/// What a failed transcription shows.
pub fn transcribe_error_message(error: &str) -> &'static str {
    static NO_MODEL: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)not installed|download (?:it|the)|no (?:speech )?(?:recognition )?model")
            .expect("a pattern")
    });
    static ENGINE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)could not start|reinstall|engine").expect("a pattern"));
    if NO_MODEL.is_match(error) {
        messages::NO_MODEL
    } else if ENGINE.is_match(error) {
        messages::ENGINE
    } else {
        messages::FAILED
    }
}

/// Why the pill gave up before it had audio (`dictation:abort`), and what it shows for it.
pub fn abort_message(reason: &str) -> Option<&'static str> {
    Some(match reason {
        "no-speech" => messages::NOTHING_HEARD,
        "mic-denied" => messages::MIC_DENIED,
        "mic-missing" => messages::MIC_MISSING,
        "mic-busy" => messages::MIC_BUSY,
        "error" => messages::FAILED,
        _ => return None,
    })
}
