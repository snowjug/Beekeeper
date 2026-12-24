//! The speech channels of the pages, answered by `beekeeper_speech::engine` with the models that the Electron app
//! downloaded and sherpa-onnx beside the program (or BEEKEEPER_SHERPA_LIB and BEEKEEPER_SPEECH_MODELS).

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use beekeeper_core::speech::{SpeakRequest, Told, voice_sid};
use beekeeper_speech::engine::{Engine, idle_after, threads};
use beekeeper_speech::sherpa::LIBRARY_NAME;
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use crate::shell::Shell;

/// How often idle models are looked for, at most.
const LOOK: Duration = Duration::from_secs(30);

pub struct Speech {
    engine: Arc<Engine>,
    told: Mutex<Told>,
}

impl Speech {
    pub fn open(electron_data: Option<&Path>) -> Self {
        let library = std::env::var_os("BEEKEEPER_SHERPA_LIB")
            .map(PathBuf::from)
            .or_else(|| {
                std::env::current_exe()
                    .ok()
                    .map(|exe| exe.with_file_name(LIBRARY_NAME))
            })
            .unwrap_or_default();
        let models = std::env::var_os("BEEKEEPER_SPEECH_MODELS")
            .map(PathBuf::from)
            .or_else(|| electron_data.map(|data| data.join("models").join("speech")))
            .unwrap_or_default();
        let idle = std::env::var("BEEKEEPER_SPEECH_IDLE_MS").ok();
        let engine = Arc::new(Engine::new(
            library,
            models,
            threads(),
            idle_after(idle.as_deref()),
        ));
        let weak = Arc::downgrade(&engine);
        let reaper = std::thread::Builder::new()
            .name("speech-idle".into())
            .spawn(move || {
                while let Some(engine) = weak.upgrade() {
                    engine.release_idle();
                    let pause = engine.idle().min(LOOK);
                    drop(engine);
                    std::thread::sleep(pause);
                }
            });
        if let Err(error) = reaper {
            eprintln!("Speech models stay loaded: {error}");
        }
        Speech {
            engine,
            told: Mutex::default(),
        }
    }

    fn told(&self) -> MutexGuard<'_, Told> {
        self.told.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// `speech:status`, which `page` asked for.
    pub fn status_for(&self, page: &str) -> Value {
        let state = self.engine.status();
        self.told().heard(page, &state);
        state
    }

    /// The state to send `page`, when it changed since the page heard of it: packs that the Electron app installs or
    /// removes while Beekeeper runs.
    pub fn news_for(&self, page: &str) -> Option<Value> {
        self.told().news(page, self.engine.status())
    }

    /// Whether what is said to the bar can be turned into text.
    pub fn hears(&self) -> bool {
        self.engine.can_hear()
    }

    /// Loads in the background what the page says it will need.
    pub fn preload(&self, input: &Value, settings: &Value) {
        let (tts, stt) = (input["tts"] == true, input["stt"] == true);
        let preferred = preferred(settings);
        let engine = Arc::clone(&self.engine);
        let spawned = std::thread::Builder::new()
            .name("speech-preload".into())
            .spawn(move || engine.preload(tts, stt, &preferred));
        if let Err(error) = spawned {
            eprintln!("Speech is loaded when it is used: {error}");
        }
    }
}

fn preferred(settings: &Value) -> String {
    settings["voice"]["whisperModel"]
        .as_str()
        .unwrap_or("small")
        .to_string()
}

/// `speech:synthesize`: the audio after its description, as ui/bridge.js takes them apart.
pub fn synthesize(app: &AppHandle, request: &SpeakRequest) -> Result<Vec<u8>, String> {
    let settings = app.state::<Shell>().settings();
    let voice = request
        .voice
        .as_deref()
        .or_else(|| settings["voice"]["naturalVoice"].as_str())
        .unwrap_or_default();
    let speed = request.speed.unwrap_or_else(|| {
        settings["voice"]["naturalSpeed"]
            .as_f64()
            .map_or(1.0, |s| s as f32)
    });
    let spoken = app.state::<Speech>().engine.synthesize(
        &request.text,
        request.lang,
        voice_sid(voice),
        speed,
    )?;
    let about = json!({ "format": "f32", "sampleRate": spoken.sample_rate,
        "durationMs": spoken.duration_ms, "engine": "natural", "lang": spoken.lang,
        "elapsedMs": spoken.elapsed_ms })
    .to_string();
    let length = u32::try_from(about.len()).map_err(|_| "Too much to say")?;
    let mut answer = Vec::with_capacity(4 + about.len() + spoken.samples.len() * 4);
    answer.extend(length.to_le_bytes());
    answer.extend(about.as_bytes());
    answer.extend(spoken.samples.iter().flat_map(|s| s.to_le_bytes()));
    Ok(answer)
}

/// `speech:transcribe`, unless the microphone is switched off (GU-01), whatever the page does.
pub fn transcribe(
    app: &AppHandle,
    samples: &[f32],
    language: Option<&str>,
) -> Result<Value, String> {
    let settings = app.state::<Shell>().settings();
    if settings["voice"]["microphoneAllowed"] == false {
        return Err("The microphone is off in Settings > Guardian.".to_string());
    }
    let language = language
        .or_else(|| settings["voice"]["language"].as_str())
        .unwrap_or("auto");
    let heard =
        app.state::<Speech>()
            .engine
            .transcribe(samples, language, &preferred(&settings))?;
    Ok(
        json!({ "text": heard.text, "lang": heard.lang, "model": heard.model,
        "durationMs": heard.duration_ms, "audioMs": heard.audio_ms }),
    )
}
