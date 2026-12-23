//! The speech engine, as `SpeechEngine` of the Electron app: each model is loaded when first needed, kept while it is in
//! use, and let go after a few idle minutes, so that an idle Beekeeper costs no model memory.

use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use beekeeper_core::speech::{
    VOICE_PACK, WHISPER_SAMPLE_RATE, detect_language, duration_ms, pack_ready, packs, transcribe,
    trim_silence, whisper_size,
};
use serde_json::{Map, Value, json};

use crate::sherpa::{Sherpa, Voice, Whisper};

const NOT_INSTALLED_VOICE: &str =
    "The natural voice is not installed. Download it in Settings > Voice.";
const NOT_INSTALLED_STT: &str =
    "The speech recognition model is not installed. Download it in Settings > Voice.";
/// Models are released after this long without a request.
const IDLE: Duration = Duration::from_secs(3 * 60);

/// How long an unused model stays loaded: `BEEKEEPER_SPEECH_IDLE_MS` (tests, performance runs) or three minutes.
pub fn idle_after(setting: Option<&str>) -> Duration {
    setting
        .and_then(|ms| ms.parse().ok())
        .filter(|ms| *ms >= 1000)
        .map_or(IDLE, Duration::from_millis)
}

/// The threads that a model uses: half the processors, two to four.
pub fn threads() -> i32 {
    let processors = std::thread::available_parallelism().map_or(4, std::num::NonZero::get);
    i32::try_from((processors / 2).clamp(2, 4)).unwrap_or(2)
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Something loaded when first needed.
struct Kept<T> {
    slot: Mutex<Option<(T, Instant)>>,
    /// Which one is loaded, readable while it is in use.
    label: Mutex<Option<&'static str>>,
}

impl<T> Kept<T> {
    fn new() -> Self {
        Self {
            slot: Mutex::new(None),
            label: Mutex::new(None),
        }
    }

    fn label(&self) -> Option<&'static str> {
        *lock(&self.label)
    }

    /// Uses the loaded one, or the one that `load` gives when none, or another than `label`, is loaded.
    fn with<R>(
        &self,
        label: &'static str,
        load: impl FnOnce() -> Result<T, String>,
        uses: impl FnOnce(&mut T) -> Result<R, String>,
    ) -> Result<R, String> {
        let mut slot = lock(&self.slot);
        if self.label() != Some(label) {
            // Freed before the other is loaded: both would be a lot of memory.
            *slot = None;
            *lock(&self.label) = None;
        }
        let loaded = match slot.take() {
            Some(loaded) => loaded,
            None => (load()?, Instant::now()),
        };
        *lock(&self.label) = Some(label);
        let (value, used) = slot.insert(loaded);
        let result = uses(value);
        *used = Instant::now();
        result
    }

    /// Lets it go when it has not been used for `after`; one in use is kept.
    fn release_idle(&self, now: Instant, after: Duration) {
        if let Ok(mut slot) = self.slot.try_lock()
            && slot
                .as_ref()
                .is_some_and(|(_, used)| now.saturating_duration_since(*used) >= after)
        {
            *slot = None;
            *lock(&self.label) = None;
        }
    }
}

/// What a recording said.
#[derive(Debug, Clone, PartialEq)]
pub struct Transcribed {
    pub text: String,
    pub lang: String,
    pub model: &'static str,
    pub duration_ms: u64,
    pub audio_ms: u64,
}

/// A sentence spoken, without the silence around it.
#[derive(Debug, Clone)]
pub struct Spoken {
    pub samples: Vec<f32>,
    pub sample_rate: u32,
    pub duration_ms: u64,
    pub lang: &'static str,
    pub elapsed_ms: u64,
}

pub struct Engine {
    library: PathBuf,
    models: PathBuf,
    threads: i32,
    idle: Duration,
    sherpa: OnceLock<Result<Sherpa, String>>,
    whisper: Kept<Whisper>,
    voice: Kept<Voice>,
    loading: AtomicUsize,
    failed: Mutex<Option<String>>,
}

impl Engine {
    /// `library` is sherpa-onnx's C library, `models` the folder of the speech packs (the app's models/speech).
    pub fn new(library: PathBuf, models: PathBuf, threads: i32, idle: Duration) -> Self {
        Self {
            library,
            models,
            threads,
            idle,
            sherpa: OnceLock::new(),
            whisper: Kept::new(),
            voice: Kept::new(),
            loading: AtomicUsize::new(0),
            failed: Mutex::new(None),
        }
    }

    fn ready(&self, pack: &str) -> bool {
        pack_ready(&self.models, pack)
    }

    fn size(&self, preferred: &str) -> Option<&'static str> {
        whisper_size(preferred, |pack| self.ready(pack))
    }

    /// Whether there is a Whisper model to hear with, and the library to run it.
    pub fn can_hear(&self) -> bool {
        self.library.is_file() && self.size("small").is_some()
    }

    /// The `SpeechState` of the app's pages. A pack is ready only where its library is there to run it.
    pub fn status(&self) -> Value {
        let usable = self.library.is_file();
        let packs: Map<String, Value> = packs()
            .map(|id| {
                let state = if usable && self.ready(id) {
                    "ready"
                } else {
                    "missing"
                };
                let pack = json!({ "id": id, "state": state, "receivedBytes": 0, "totalBytes": 0,
                    "bytesPerSecond": 0, "etaSeconds": null });
                (id.to_string(), pack)
            })
            .collect();
        let stt = self.whisper.label();
        let tts = self.voice.label().is_some();
        let failed = lock(&self.failed).clone();
        let engine = if self.loading.load(Ordering::SeqCst) > 0 {
            "loading"
        } else if failed.is_some() {
            "error"
        } else if tts || stt.is_some() {
            "ready"
        } else {
            "idle"
        };
        let mut state =
            json!({ "packs": packs, "engine": engine, "loaded": { "tts": tts, "stt": stt } });
        if let Some(why) = failed {
            state["engineMessage"] = why.into();
        }
        state
    }

    fn load<T>(&self, run: impl FnOnce(&Sherpa) -> Result<T, String>) -> Result<T, String> {
        self.loading.fetch_add(1, Ordering::SeqCst);
        *lock(&self.failed) = None;
        let result = self
            .sherpa
            .get_or_init(|| Sherpa::load(&self.library).map_err(|error| error.to_string()))
            .as_ref()
            .map_err(Clone::clone)
            .and_then(run);
        self.loading.fetch_sub(1, Ordering::SeqCst);
        if let Err(why) = &result {
            *lock(&self.failed) = Some(why.clone());
        }
        result
    }

    fn with_whisper<R>(
        &self,
        size: &'static str,
        uses: impl FnOnce(&mut Whisper) -> Result<R, String>,
    ) -> Result<R, String> {
        let load = || {
            self.load(|sherpa| {
                let folder = self.models.join(format!("whisper-{size}"));
                let mut whisper = sherpa
                    .whisper(&folder, size, self.threads)
                    .map_err(|error| error.to_string())?;
                // The first decoding pays for starting up: done now, not while the user waits.
                whisper
                    .hear(&[0.0; WHISPER_SAMPLE_RATE as usize], "")
                    .map_err(|error| error.to_string())?;
                Ok(whisper)
            })
        };
        self.whisper.with(size, load, uses)
    }

    fn with_voice<R>(
        &self,
        uses: impl FnOnce(&mut Voice) -> Result<R, String>,
    ) -> Result<R, String> {
        let load = || {
            self.load(|sherpa| {
                let mut voice = sherpa
                    .voice(&self.models.join(VOICE_PACK), self.threads)
                    .map_err(|error| error.to_string())?;
                voice
                    .say("Hello.", "en", 0, 1.0)
                    .map_err(|error| error.to_string())?;
                Ok(voice)
            })
        };
        self.voice.with(VOICE_PACK, load, uses)
    }

    /// Loads what will be needed soon. Failures show in the status, and when it is used.
    pub fn preload(&self, tts: bool, stt: bool, preferred: &str) {
        if tts && self.ready(VOICE_PACK) {
            let _ = self.with_voice(|_| Ok(()));
        }
        if stt && let Some(size) = self.size(preferred) {
            let _ = self.with_whisper(size, |_| Ok(()));
        }
    }

    /// The words of a recording at 16 kHz, heard in `language` (`auto`, `en` or `hi`) by the preferred Whisper model, or
    /// the other one where only that is there.
    pub fn transcribe(
        &self,
        samples: &[f32],
        language: &str,
        preferred: &str,
    ) -> Result<Transcribed, String> {
        let started = Instant::now();
        let size = self.size(preferred).ok_or(NOT_INSTALLED_STT)?;
        let (text, lang) = self.with_whisper(size, |whisper| {
            transcribe(samples, language, |chunk, language| {
                whisper
                    .hear(chunk, language)
                    .map_err(|error| error.to_string())
            })
        })?;
        Ok(Transcribed {
            text,
            lang,
            model: size,
            duration_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
            audio_ms: duration_ms(samples.len(), WHISPER_SAMPLE_RATE),
        })
    }

    /// `text` in the natural voice of speaker `sid`, in `lang` (`en`, `hi`, or `auto` to tell from the words).
    pub fn synthesize(
        &self,
        text: &str,
        lang: &str,
        sid: i32,
        speed: f32,
    ) -> Result<Spoken, String> {
        let started = Instant::now();
        let text = text.trim();
        if text.is_empty() {
            return Err("There is nothing to say.".to_string());
        }
        let lang = match lang {
            "en" => "en",
            "hi" => "hi",
            _ => detect_language(text),
        };
        if !self.ready(VOICE_PACK) {
            return Err(NOT_INSTALLED_VOICE.to_string());
        }
        let (samples, sample_rate) = self.with_voice(|voice| {
            voice
                .say(text, lang, sid, speed)
                .map_err(|error| error.to_string())
        })?;
        let samples = trim_silence(&samples, sample_rate).to_vec();
        Ok(Spoken {
            duration_ms: duration_ms(samples.len(), sample_rate),
            samples,
            sample_rate,
            lang,
            elapsed_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
        })
    }

    /// Lets go of the models that have not been used for a while.
    pub fn release_idle(&self) {
        let now = Instant::now();
        self.whisper.release_idle(now, self.idle);
        self.voice.release_idle(now, self.idle);
    }

    /// How long an unused model stays loaded.
    pub fn idle(&self) -> Duration {
        self.idle
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loads_once_and_lets_go_once_idle() {
        let kept: Kept<u32> = Kept::new();
        let loads = std::cell::Cell::new(0);
        let load = || {
            loads.set(loads.get() + 1);
            Ok(loads.get())
        };
        assert_eq!(kept.with("small", load, |v| Ok(*v)), Ok(1));
        assert_eq!(kept.with("small", load, |v| Ok(*v)), Ok(1));
        // Another is wanted: the first goes.
        assert_eq!(kept.with("base", load, |v| Ok(*v)), Ok(2));
        assert_eq!(kept.label(), Some("base"));

        let idle = Duration::from_secs(60);
        kept.release_idle(Instant::now(), idle);
        assert_eq!(kept.label(), Some("base"), "used a moment ago");
        let later = Instant::now() + idle;
        // One in use is kept.
        let _ = kept.with("base", load, |_| {
            kept.release_idle(later, idle);
            Ok(())
        });
        assert_eq!(kept.label(), Some("base"));
        kept.release_idle(Instant::now() + idle, idle);
        assert_eq!(kept.label(), None);
        assert_eq!(kept.with("base", load, |v| Ok(*v)), Ok(3));
    }

    #[test]
    fn a_failed_load_leaves_nothing() {
        let kept: Kept<u32> = Kept::new();
        let failed = kept.with("small", || Err("no model".to_string()), |v| Ok(*v));
        assert_eq!(failed, Err("no model".to_string()));
        assert_eq!(kept.label(), None);
        assert_eq!(kept.with("small", || Ok(4), |v| Ok(*v)), Ok(4));
    }

    #[test]
    fn reads_the_idle_time() {
        assert_eq!(idle_after(None), IDLE);
        assert_eq!(idle_after(Some("999")), IDLE);
        assert_eq!(idle_after(Some("2000")), Duration::from_secs(2));
    }
}
