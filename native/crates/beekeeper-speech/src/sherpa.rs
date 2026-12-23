//! Whisper (speech to text) and Supertonic (the natural voice) with sherpa-onnx, the library that the Electron app's
//! `sherpa-onnx-node` is built on, loaded when it is needed. The structs are those of its version 2.0.1, so no other is
//! taken.

use std::ffi::{CStr, CString, c_char, c_void};
use std::fmt;
use std::path::{Path, PathBuf};
use std::ptr::null_mut;
use std::sync::Arc;

use libloading::Library;

use crate::library;
use crate::sherpa_ffi as ffi;

/// The file of the library on this system.
pub const LIBRARY_NAME: &str = if cfg!(windows) {
    "sherpa-onnx-c-api.dll"
} else if cfg!(target_os = "macos") {
    "libsherpa-onnx-c-api.dylib"
} else {
    "libsherpa-onnx-c-api.so"
};

/// onnxruntime lies beside it. Windows has an older one of its own, so this one is loaded first.
const BESIDE: &[&str] = &[if cfg!(windows) {
    "onnxruntime.dll"
} else {
    "libonnxruntime.so"
}];

/// Silence added around a recording: Whisper decides where an utterance ends from what follows it, and without it often
/// stops early, losing the last words.
const PAD_LEAD: usize = 6400;
const PAD_TAIL: usize = 19_200;

#[derive(Debug)]
pub enum SherpaError {
    /// The library could not be loaded, or is not sherpa-onnx.
    Library(String),
    /// Another version of sherpa-onnx, whose structs may differ.
    Version(String),
    /// A file of a model is not there.
    Missing(PathBuf),
    /// sherpa-onnx took no model from this folder.
    Model(PathBuf),
    Failed(&'static str),
}

impl fmt::Display for SherpaError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            SherpaError::Library(why) => write!(f, "sherpa-onnx could not be loaded: {why}"),
            SherpaError::Version(found) => {
                write!(f, "sherpa-onnx {found}, not {}", ffi::VERSION)
            }
            SherpaError::Missing(file) => write!(f, "No model file {}", file.display()),
            SherpaError::Model(folder) => write!(f, "No model in {}", folder.display()),
            SherpaError::Failed(what) => write!(f, "sherpa-onnx could not {what}"),
        }
    }
}

impl std::error::Error for SherpaError {}

type Callback = unsafe extern "C" fn(*const f32, i32, f32, *mut c_void) -> i32;

struct Api {
    create_recognizer: unsafe extern "C" fn(*const ffi::OfflineRecognizerConfig) -> *const c_void,
    destroy_recognizer: unsafe extern "C" fn(*const c_void),
    set_config: unsafe extern "C" fn(*const c_void, *const ffi::OfflineRecognizerConfig),
    create_stream: unsafe extern "C" fn(*const c_void) -> *const c_void,
    destroy_stream: unsafe extern "C" fn(*const c_void),
    accept: unsafe extern "C" fn(*const c_void, i32, *const f32, i32),
    decode: unsafe extern "C" fn(*const c_void, *const c_void),
    result: unsafe extern "C" fn(*const c_void) -> *const ffi::OfflineRecognizerResult,
    destroy_result: unsafe extern "C" fn(*const ffi::OfflineRecognizerResult),
    create_tts: unsafe extern "C" fn(*const ffi::OfflineTtsConfig) -> *const c_void,
    destroy_tts: unsafe extern "C" fn(*const c_void),
    generate: unsafe extern "C" fn(
        *const c_void,
        *const c_char,
        *const ffi::GenerationConfig,
        Option<Callback>,
        *mut c_void,
    ) -> *const ffi::GeneratedAudio,
    destroy_audio: unsafe extern "C" fn(*const ffi::GeneratedAudio),
    /// Kept so that the functions above stay loaded.
    _library: Library,
}

impl Api {
    fn load(path: &Path) -> Result<Api, SherpaError> {
        let library = library::open(path, BESIDE).map_err(SherpaError::Library)?;
        let symbol = |error| SherpaError::Library(library::unloaded(&error, path));
        // SAFETY: the names and signatures are those of c-api.h; a version's string is static.
        unsafe {
            let version: unsafe extern "C" fn() -> *const c_char =
                *library.get(b"SherpaOnnxGetVersionStr\0").map_err(symbol)?;
            let version = owned(version());
            if version != ffi::VERSION {
                return Err(SherpaError::Version(version));
            }
            Ok(Api {
                create_recognizer: *library
                    .get(b"SherpaOnnxCreateOfflineRecognizer\0")
                    .map_err(symbol)?,
                destroy_recognizer: *library
                    .get(b"SherpaOnnxDestroyOfflineRecognizer\0")
                    .map_err(symbol)?,
                set_config: *library
                    .get(b"SherpaOnnxOfflineRecognizerSetConfig\0")
                    .map_err(symbol)?,
                create_stream: *library
                    .get(b"SherpaOnnxCreateOfflineStream\0")
                    .map_err(symbol)?,
                destroy_stream: *library
                    .get(b"SherpaOnnxDestroyOfflineStream\0")
                    .map_err(symbol)?,
                accept: *library
                    .get(b"SherpaOnnxAcceptWaveformOffline\0")
                    .map_err(symbol)?,
                decode: *library
                    .get(b"SherpaOnnxDecodeOfflineStream\0")
                    .map_err(symbol)?,
                result: *library
                    .get(b"SherpaOnnxGetOfflineStreamResult\0")
                    .map_err(symbol)?,
                destroy_result: *library
                    .get(b"SherpaOnnxDestroyOfflineRecognizerResult\0")
                    .map_err(symbol)?,
                create_tts: *library
                    .get(b"SherpaOnnxCreateOfflineTts\0")
                    .map_err(symbol)?,
                destroy_tts: *library
                    .get(b"SherpaOnnxDestroyOfflineTts\0")
                    .map_err(symbol)?,
                generate: *library
                    .get(b"SherpaOnnxOfflineTtsGenerateWithConfig\0")
                    .map_err(symbol)?,
                destroy_audio: *library
                    .get(b"SherpaOnnxDestroyOfflineTtsGeneratedAudio\0")
                    .map_err(symbol)?,
                _library: library,
            })
        }
    }
}

/// # Safety
/// `text` is null or a NUL-terminated string.
unsafe fn owned(text: *const c_char) -> String {
    if text.is_null() {
        return String::new();
    }
    // SAFETY: not null, and NUL-terminated.
    unsafe { CStr::from_ptr(text) }
        .to_string_lossy()
        .into_owned()
}

/// A model file's path as the library takes it (UTF-8, as `sherpa-onnx-node` passes it).
fn file(folder: &Path, name: &str) -> Result<CString, SherpaError> {
    let path = folder.join(name);
    path.to_str()
        .filter(|_| path.is_file())
        .and_then(|p| CString::new(p).ok())
        .ok_or(SherpaError::Missing(path))
}

/// The loaded library.
#[derive(Clone)]
pub struct Sherpa {
    api: Arc<Api>,
}

impl Sherpa {
    pub fn load(path: &Path) -> Result<Sherpa, SherpaError> {
        Ok(Sherpa {
            api: Arc::new(Api::load(path)?),
        })
    }

    /// Whisper `size` (`small` or `base`) from its pack's folder.
    pub fn whisper(&self, folder: &Path, size: &str, threads: i32) -> Result<Whisper, SherpaError> {
        let mut whisper = Whisper {
            api: Arc::clone(&self.api),
            raw: std::ptr::null(),
            encoder: file(folder, &format!("{size}-encoder.int8.onnx"))?,
            decoder: file(folder, &format!("{size}-decoder.int8.onnx"))?,
            tokens: file(folder, &format!("{size}-tokens.txt"))?,
            threads,
            language: String::new(),
        };
        // SAFETY: the config and the strings it points at are alive; the library copies them.
        whisper.raw = unsafe { (self.api.create_recognizer)(&whisper.config(c"")) };
        if whisper.raw.is_null() {
            return Err(SherpaError::Model(folder.to_path_buf()));
        }
        Ok(whisper)
    }

    /// The natural voice from its pack's folder.
    pub fn voice(&self, folder: &Path, threads: i32) -> Result<Voice, SherpaError> {
        let files = [
            "duration_predictor.int8.onnx",
            "text_encoder.int8.onnx",
            "vector_estimator.int8.onnx",
            "vocoder.int8.onnx",
            "tts.json",
            "unicode_indexer.bin",
            "voice.bin",
        ]
        .map(|name| file(folder, name));
        let [duration, encoder, vector, vocoder, json, indexer, style] = files;
        let (duration, encoder, vector, vocoder) = (duration?, encoder?, vector?, vocoder?);
        let (json, indexer, style) = (json?, indexer?, style?);
        let mut config = ffi::OfflineTtsConfig::default();
        let model = &mut config.model.supertonic;
        model.duration_predictor = duration.as_ptr();
        model.text_encoder = encoder.as_ptr();
        model.vector_estimator = vector.as_ptr();
        model.vocoder = vocoder.as_ptr();
        model.tts_json = json.as_ptr();
        model.unicode_indexer = indexer.as_ptr();
        model.voice_style = style.as_ptr();
        config.model.num_threads = threads;
        config.model.provider = c"cpu".as_ptr();
        // SAFETY: the config and the strings it points at are alive; the library copies them.
        let raw = unsafe { (self.api.create_tts)(&config) };
        if raw.is_null() {
            return Err(SherpaError::Model(folder.to_path_buf()));
        }
        Ok(Voice {
            api: Arc::clone(&self.api),
            raw,
        })
    }
}

/// Whisper, loaded.
pub struct Whisper {
    api: Arc<Api>,
    raw: *const c_void,
    encoder: CString,
    decoder: CString,
    tokens: CString,
    threads: i32,
    language: String,
}

// SAFETY: a recogniser is used by one thread at a time (every call takes &mut self), and may move to another.
unsafe impl Send for Whisper {}

impl Whisper {
    fn config(&self, language: &CStr) -> ffi::OfflineRecognizerConfig {
        let mut config = ffi::OfflineRecognizerConfig::default();
        config.feat_config.sample_rate = 16_000;
        config.feat_config.feature_dim = 80;
        let model = &mut config.model_config;
        model.whisper.encoder = self.encoder.as_ptr();
        model.whisper.decoder = self.decoder.as_ptr();
        model.whisper.language = language.as_ptr();
        model.whisper.task = c"transcribe".as_ptr();
        model.whisper.tail_paddings = 800;
        model.tokens = self.tokens.as_ptr();
        model.num_threads = self.threads;
        model.provider = c"cpu".as_ptr();
        config
    }

    /// The words in `samples` (16 kHz, at most 30 s) and their language; `language` is `""` (detect), `en` or `hi`.
    pub fn hear(
        &mut self,
        samples: &[f32],
        language: &str,
    ) -> Result<(String, String), SherpaError> {
        if self.language != language {
            let wanted =
                CString::new(language).map_err(|_| SherpaError::Failed("set a language"))?;
            // SAFETY: a recogniser, and a config whose strings are alive.
            unsafe { (self.api.set_config)(self.raw, &self.config(&wanted)) };
            self.language = language.to_string();
        }
        let mut padded = vec![0.0; PAD_LEAD + samples.len() + PAD_TAIL];
        padded[PAD_LEAD..PAD_LEAD + samples.len()].copy_from_slice(samples);
        let length = i32::try_from(padded.len()).map_err(|_| SherpaError::Failed("hear that"))?;
        // SAFETY: the recogniser is alive; the stream and the result are freed once, after their last use; the result's
        // strings are NUL-terminated.
        unsafe {
            let stream = (self.api.create_stream)(self.raw);
            if stream.is_null() {
                return Err(SherpaError::Failed("make a stream"));
            }
            (self.api.accept)(stream, 16_000, padded.as_ptr(), length);
            (self.api.decode)(self.raw, stream);
            let result = (self.api.result)(stream);
            (self.api.destroy_stream)(stream);
            if result.is_null() {
                return Err(SherpaError::Failed("recognise it"));
            }
            let text = owned((*result).text).trim().to_string();
            let mut heard = owned((*result).lang);
            (self.api.destroy_result)(result);
            if heard.is_empty() {
                heard = language.to_string();
            }
            Ok((text, heard))
        }
    }
}

impl Drop for Whisper {
    fn drop(&mut self) {
        if !self.raw.is_null() {
            // SAFETY: made by SherpaOnnxCreateOfflineRecognizer, freed once.
            unsafe { (self.api.destroy_recognizer)(self.raw) };
        }
    }
}

/// The natural voice, loaded.
pub struct Voice {
    api: Arc<Api>,
    raw: *const c_void,
}

// SAFETY: a voice is used by one thread at a time (every call takes &mut self), and may move to another.
unsafe impl Send for Voice {}

impl Voice {
    /// `text` spoken in `lang` (`en` or `hi`) by speaker `sid`: mono samples and their rate.
    pub fn say(
        &mut self,
        text: &str,
        lang: &str,
        sid: i32,
        speed: f32,
    ) -> Result<(Vec<f32>, u32), SherpaError> {
        let failed = SherpaError::Failed("say that");
        let text = CString::new(text.replace('\0', " ")).map_err(|_| failed)?;
        let extra = CString::new(serde_json::json!({ "lang": lang }).to_string())
            .map_err(|_| SherpaError::Failed("say that"))?;
        // What `sherpa-onnx-node` passes: the rest stays zero.
        let config = ffi::GenerationConfig {
            sid,
            speed,
            extra: extra.as_ptr(),
            ..ffi::GenerationConfig::default()
        };
        // SAFETY: the voice is alive, the strings NUL-terminated; the audio is read and then freed once.
        unsafe {
            let audio = (self.api.generate)(self.raw, text.as_ptr(), &config, None, null_mut());
            if audio.is_null() {
                return Err(SherpaError::Failed("say that"));
            }
            let made = &*audio;
            let samples = match usize::try_from(made.n) {
                Ok(n) if !made.samples.is_null() => {
                    std::slice::from_raw_parts(made.samples, n).to_vec()
                }
                _ => Vec::new(),
            };
            let rate = u32::try_from(made.sample_rate).unwrap_or(0);
            (self.api.destroy_audio)(audio);
            if samples.is_empty() || rate == 0 {
                return Err(SherpaError::Failed("say that"));
            }
            Ok((samples, rate))
        }
    }
}

impl Drop for Voice {
    fn drop(&mut self) {
        // SAFETY: made by SherpaOnnxCreateOfflineTts, freed once.
        unsafe { (self.api.destroy_tts)(self.raw) };
    }
}
