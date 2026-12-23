//! The wake word: the microphone, on its own thread, is heard by the listener, and a wake shows the bar.

use std::error::Error;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{Receiver, sync_channel};
use std::time::{Duration, Instant};

use beekeeper_core::listener::WakeListener;
use beekeeper_core::wake_model::WAKE_MODEL;
use beekeeper_speech::capture::Microphone;
use beekeeper_speech::model::unpacked;
use beekeeper_speech::vosk::{LIBRARY_NAME, Model, Vosk, VoskError};
use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::shell;

/// How long after the microphone failed it is asked for again.
const RETRY: Duration = Duration::from_secs(10);
/// How many tenths of a second may wait to be heard before the newest are dropped.
const WAITING: usize = 100;

enum Audio {
    Chunk(Vec<f32>),
    Lost(String),
}

/// Listens for the wake phrase when the settings ask for it and allow the microphone (GU-01).
pub fn start(app: &AppHandle, settings: &Value, electron_data: Option<PathBuf>) {
    let voice = &settings["voice"];
    if voice["wakeWord"] != true || voice["microphoneAllowed"] != true {
        return;
    }
    let phrase = voice["wakePhrase"].as_str().unwrap_or_default().to_string();
    let app = app.clone();
    let spawned = std::thread::Builder::new()
        .name("wake".into())
        .spawn(move || {
            if let Err(why) = listen(&app, &phrase, electron_data.as_deref()) {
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
) -> Result<(), Box<dyn Error>> {
    let model = model(app, electron_data)?;
    let mut listener = WakeListener::new(model, phrase).ok_or("the wake phrase is not valid")?;
    let started = Instant::now();
    loop {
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
        );
        match microphone {
            Ok(microphone) => {
                hear(app, &mut listener, &receiver, microphone.rate(), started)?;
                listener.reset();
            }
            Err(error) => eprintln!("{error}"),
        }
        std::thread::sleep(RETRY);
    }
}

fn hear(
    app: &AppHandle,
    listener: &mut WakeListener<Model>,
    receiver: &Receiver<Audio>,
    rate: u32,
    started: Instant,
) -> Result<(), VoskError> {
    for audio in receiver {
        match audio {
            Audio::Chunk(chunk) => {
                let now = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
                if listener.push(&chunk, rate, now)? {
                    shell::on_main(app, |app| shell::show(app, "wake"));
                }
            }
            Audio::Lost(why) => {
                eprintln!("The microphone stopped: {why}");
                break;
            }
        }
    }
    Ok(())
}
