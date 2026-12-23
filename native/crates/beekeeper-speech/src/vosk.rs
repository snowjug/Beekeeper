//! The Vosk recogniser (libvosk), loaded when it is needed: without the library the app runs, and only the wake word is
//! missing. The model is the one that the Electron app downloads (vosk-model-small-en-us-0.15), unpacked.

use std::ffi::{CStr, CString, c_char, c_float, c_int, c_void};
use std::fmt;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use beekeeper_core::listener::{Engine, Recognizer as Recognize};
use libloading::Library;

pub use beekeeper_core::listener::{Heard, Word};

/// The file of the library on this system.
pub const LIBRARY_NAME: &str = if cfg!(windows) {
    "libvosk.dll"
} else if cfg!(target_os = "macos") {
    "libvosk.dylib"
} else {
    "libvosk.so"
};

#[derive(Debug)]
pub enum VoskError {
    /// The library could not be loaded, or is not Vosk's.
    Library(String),
    /// Vosk took no model from this folder.
    Model(PathBuf),
    Recognizer,
}

impl fmt::Display for VoskError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            VoskError::Library(why) => write!(f, "libvosk could not be loaded: {why}"),
            VoskError::Model(folder) => write!(f, "No Vosk model in {}", folder.display()),
            VoskError::Recognizer => f.write_str("Vosk could not make a recogniser"),
        }
    }
}

impl std::error::Error for VoskError {}

struct Api {
    model_new: unsafe extern "C" fn(*const c_char) -> *mut c_void,
    model_free: unsafe extern "C" fn(*mut c_void),
    recognizer_new: unsafe extern "C" fn(*mut c_void, c_float, *const c_char) -> *mut c_void,
    set_words: unsafe extern "C" fn(*mut c_void, c_int),
    accept: unsafe extern "C" fn(*mut c_void, *const i16, c_int) -> c_int,
    result: unsafe extern "C" fn(*mut c_void) -> *const c_char,
    final_result: unsafe extern "C" fn(*mut c_void) -> *const c_char,
    recognizer_free: unsafe extern "C" fn(*mut c_void),
    set_log_level: unsafe extern "C" fn(c_int),
    /// Kept so that the functions above stay loaded.
    _library: Library,
}

fn open(path: &Path) -> Result<Library, libloading::Error> {
    #[cfg(windows)]
    {
        use libloading::os::windows;
        // Its other DLLs are looked for beside it, not only beside the program, which needs a whole path with
        // backslashes.
        let path = std::path::absolute(path).unwrap_or_else(|_| path.to_path_buf());
        // SAFETY: loading libvosk runs no code of ours; its initialisers are those of the C++ runtime.
        unsafe { windows::Library::load_with_flags(path, windows::LOAD_WITH_ALTERED_SEARCH_PATH) }
            .map(Library::from)
    }
    #[cfg(not(windows))]
    {
        // SAFETY: as above.
        unsafe { Library::new(path) }
    }
}

impl Api {
    fn load(path: &Path) -> Result<Api, libloading::Error> {
        let library = open(path)?;
        // SAFETY: the names and signatures are those of vosk_api.h.
        unsafe {
            Ok(Api {
                model_new: *library.get(b"vosk_model_new\0")?,
                model_free: *library.get(b"vosk_model_free\0")?,
                recognizer_new: *library.get(b"vosk_recognizer_new_grm\0")?,
                set_words: *library.get(b"vosk_recognizer_set_words\0")?,
                accept: *library.get(b"vosk_recognizer_accept_waveform_s\0")?,
                result: *library.get(b"vosk_recognizer_result\0")?,
                final_result: *library.get(b"vosk_recognizer_final_result\0")?,
                recognizer_free: *library.get(b"vosk_recognizer_free\0")?,
                set_log_level: *library.get(b"vosk_set_log_level\0")?,
                _library: library,
            })
        }
    }
}

/// The loaded library.
#[derive(Clone)]
pub struct Vosk {
    api: Arc<Api>,
}

impl Vosk {
    pub fn load(path: &Path) -> Result<Vosk, VoskError> {
        let api = Api::load(path).map_err(|e| {
            // The system's error is the source: without it "LoadLibraryExW failed" says nothing.
            let why = std::error::Error::source(&e)
                .map_or_else(String::new, |source| format!(": {source}"));
            VoskError::Library(format!("{e}{why} ({})", path.display()))
        })?;
        // SAFETY: takes an int; -1 keeps Vosk from writing to the console.
        unsafe { (api.set_log_level)(-1) };
        Ok(Vosk { api: Arc::new(api) })
    }

    pub fn model(&self, folder: &Path) -> Result<Model, VoskError> {
        let missing = || VoskError::Model(folder.to_path_buf());
        let path = folder
            .to_str()
            .and_then(|p| CString::new(p).ok())
            .ok_or_else(missing)?;
        // SAFETY: a NUL-terminated path.
        let raw = unsafe { (self.api.model_new)(path.as_ptr()) };
        if raw.is_null() {
            return Err(missing());
        }
        Ok(Model {
            api: Arc::clone(&self.api),
            raw,
        })
    }
}

pub struct Model {
    api: Arc<Api>,
    raw: *mut c_void,
}

// SAFETY: a Vosk model is read-only once loaded, and Vosk counts its users atomically.
unsafe impl Send for Model {}

impl Drop for Model {
    fn drop(&mut self) {
        // SAFETY: made by vosk_model_new, freed once; recognisers hold their own reference.
        unsafe { (self.api.model_free)(self.raw) };
    }
}

impl Model {
    /// A recogniser that takes audio at `sample_rate` and knows only the phrases of `grammar` (a JSON list, `[unk]` for
    /// anything else).
    pub fn recognizer(&self, sample_rate: u32, grammar: &str) -> Result<Recognizer, VoskError> {
        let grammar = CString::new(grammar).map_err(|_| VoskError::Recognizer)?;
        // SAFETY: the model is alive and the grammar NUL-terminated.
        let raw = unsafe {
            (self.api.recognizer_new)(self.raw, sample_rate as c_float, grammar.as_ptr())
        };
        if raw.is_null() {
            return Err(VoskError::Recognizer);
        }
        // SAFETY: a recogniser that was just made.
        unsafe { (self.api.set_words)(raw, 1) };
        Ok(Recognizer {
            api: Arc::clone(&self.api),
            raw,
        })
    }
}

pub struct Recognizer {
    api: Arc<Api>,
    raw: *mut c_void,
}

// SAFETY: a recogniser is used by one thread at a time (every call takes &mut self), and may move to another.
unsafe impl Send for Recognizer {}

impl Drop for Recognizer {
    fn drop(&mut self) {
        // SAFETY: made by vosk_recognizer_new_grm, freed once.
        unsafe { (self.api.recognizer_free)(self.raw) };
    }
}

impl Recognize for Recognizer {
    fn accept(&mut self, samples: &[f32]) -> Option<Heard> {
        Recognizer::accept(self, samples)
    }

    fn flush(&mut self) -> Heard {
        Recognizer::flush(self)
    }
}

impl Engine for Model {
    type Session = Recognizer;
    type Error = VoskError;

    fn recognizer(&self, sample_rate: u32, grammar: &str) -> Result<Recognizer, VoskError> {
        Model::recognizer(self, sample_rate, grammar)
    }
}

/// # Safety
/// `json` is null or a NUL-terminated string, as Vosk's results are until the next call on the recogniser.
unsafe fn parse(json: *const c_char) -> Heard {
    if json.is_null() {
        return Heard::default();
    }
    // SAFETY: not null, and NUL-terminated.
    let text = unsafe { CStr::from_ptr(json) }.to_string_lossy();
    serde_json::from_str(&text).unwrap_or_default()
}

impl Recognizer {
    /// Gives the recogniser audio (-1.0 to 1.0, one channel). Some when Vosk finds that an utterance has ended.
    pub fn accept(&mut self, samples: &[f32]) -> Option<Heard> {
        let pcm: Vec<i16> = samples
            .iter()
            .map(|&s| (s.clamp(-1.0, 1.0) * 32767.0) as i16)
            .collect();
        let length = c_int::try_from(pcm.len()).unwrap_or(c_int::MAX);
        // SAFETY: a buffer of at least `length` samples.
        let ended = unsafe { (self.api.accept)(self.raw, pcm.as_ptr(), length) };
        // SAFETY: a live recogniser; its result is a NUL-terminated string.
        (ended == 1).then(|| unsafe { parse((self.api.result)(self.raw)) })
    }

    /// Ends the utterance under way and says what it was.
    pub fn flush(&mut self) -> Heard {
        // SAFETY: a live recogniser; its result is a NUL-terminated string.
        unsafe { parse((self.api.final_result)(self.raw)) }
    }
}
