//! The wake word: the microphone, on its own thread, is heard by the listener, and a wake shows the bar. It listens only
//! while the settings allow it and the bar is closed, and lets the microphone go as soon as they no longer do.

use std::error::Error;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::sync_channel;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use beekeeper_core::listener::{Audio, Listening, WakeListener};
use beekeeper_core::wake;
use beekeeper_core::wake_model::WAKE_MODEL;
use beekeeper_speech::capture::Microphone;
use beekeeper_speech::model::unpacked;
use beekeeper_speech::vosk::{LIBRARY_NAME, Model, Vosk};
use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::dictation;
use crate::shell;

/// How long after the microphone failed it is asked for again.
const RETRY: Duration = Duration::from_secs(10);
/// How many tenths of a second may wait to be heard before the newest are dropped.
const WAITING: usize = 100;

/// The listener that runs now: the phrase it was asked for and what stops it.
pub struct Wake {
    current: Mutex<Option<(String, Arc<AtomicBool>)>>,
    electron_data: Option<PathBuf>,
}

impl Wake {
    pub fn new(electron_data: Option<PathBuf>) -> Self {
        Self {
            current: Mutex::new(None),
            electron_data,
        }
    }

    /// Listens as these settings say (GU-01): starts, stops, or starts again with another phrase.
    pub fn apply(&self, app: &AppHandle, settings: &Value) {
        let wanted = wake::wanted(settings);
        let mut current = self.current.lock().unwrap_or_else(PoisonError::into_inner);
        if current.as_ref().map(|(phrase, _)| phrase.as_str()) == wanted {
            return;
        }
        if let Some((_, stop)) = current.take() {
            stop.store(true, Ordering::Release);
        }
        let Some(phrase) = wanted.map(str::to_string) else {
            return;
        };
        let stop = Arc::new(AtomicBool::new(false));
        spawn(
            app.clone(),
            phrase.clone(),
            self.electron_data.clone(),
            Arc::clone(&stop),
        );
        *current = Some((phrase, stop));
    }
}

fn spawn(app: AppHandle, phrase: String, electron_data: Option<PathBuf>, stop: Arc<AtomicBool>) {
    let spawned = std::thread::Builder::new()
        .name("wake".into())
        .spawn(move || {
            if let Err(why) = listen(&app, &phrase, electron_data.as_deref(), &stop) {
                eprintln!("The wake word is off: {why}");
            }
        });
    if let Err(error) = spawned {
        eprintln!("The wake word is off: {error}");
    }
}

/// libvosk (beside the program, or BEEKEEPER_VOSK_LIB) and the model (BEEKEEPER_VOSK_MODEL, or the Electron app's
/// download unpacked into this app's data).
fn model(app: &AppHandle, electron_data: Option<&Path>) -> Result<Model, Box<dyn Error>> {
    let library = match std::env::var_os("BEEKEEPER_VOSK_LIB") {
        Some(path) => PathBuf::from(path),
        None => std::env::current_exe()?.with_file_name(LIBRARY_NAME),
    };
    let vosk = Vosk::load(&library)?;
    let folder = match std::env::var_os("BEEKEEPER_VOSK_MODEL") {
        Some(path) => PathBuf::from(path),
        None => {
            let archive = electron_data
                .ok_or("no home folder")?
                .join("models")
                .join(&WAKE_MODEL.file_name);
            unpacked(
                &WAKE_MODEL,
                &archive,
                &app.path().app_data_dir()?.join("models"),
            )?
        }
    };
    Ok(vosk.model(&folder)?)
}

fn listen(
    app: &AppHandle,
    phrase: &str,
    electron_data: Option<&Path>,
    stop: &Arc<AtomicBool>,
) -> Result<(), Box<dyn Error>> {
    let model = model(app, electron_data)?;
    let mut listener = WakeListener::new(model, phrase).ok_or("the wake phrase is not valid")?;
    // While the bar is open its page has the microphone (and a dictation has it too), and what is said there is not a
    // wake word.
    let paused = || shell::visible(app) || app.state::<dictation::State>().paused();
    listener.listen_until(
        || {
            let (sender, receiver) = sync_channel(WAITING);
            let lost = sender.clone();
            let microphone = Microphone::open(
                move |chunk| {
                    // The audio thread never waits: a chunk that finds no room is dropped.
                    let _ = sender.try_send(Audio::Chunk(chunk));
                },
                move |why| {
                    let _ = lost.try_send(Audio::Lost(why));
                },
            )
            .map_err(|error| error.to_string())?;
            let rate = microphone.rate();
            Ok((receiver, rate, microphone))
        },
        stop,
        &paused,
        RETRY,
        |told| match told {
            Listening::Woke => {
                let stop = Arc::clone(stop);
                // The settings may have changed since: then nothing shows.
                shell::on_main(app, move |app| {
                    if !stop.load(Ordering::Acquire) {
                        shell::show(app, "wake");
                    }
                });
            }
            Listening::Trouble(why) => eprintln!("{why}"),
        },
    )?;
    Ok(())
}
