//! What the app keeps between requests: the timers and notes with their files, the latest requests and the weather that
//! was fetched; and the clock that fires what is due.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use beekeeper_core::actions::{
    self, Confirmations, Fired, NoteBook, Platform, Stops, TimerBook, TimerKind, WeatherCache,
};
use beekeeper_core::commands::Turn;
use beekeeper_platform::{documents, stopping};
use chrono::Utc;
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};
use tauri_plugin_notification::NotificationExt;

use crate::shell::{self, ASSISTANT};

/// The clock looks at least this often, so that a change of the time or a wake from sleep is soon seen.
const LOOK: i64 = 30_000;
/// A wait that took this much longer than asked is a PC that slept: what came due meanwhile is missed.
const SLEPT: i64 = 60_000;

pub struct Desk {
    pub weather: Mutex<WeatherCache>,
    pub timers: Mutex<TimerBook>,
    pub notes: Mutex<NoteBook>,
    pub turns: Mutex<Vec<Turn>>,
    pub confirms: Mutex<Confirmations>,
    /// The user's stops and requests.
    pub stops: Stops,
    timers_file: PathBuf,
    notes_file: PathBuf,
    /// The Electron app's data folder, whose books are copied once.
    electron: Option<PathBuf>,
    /// Wakes the clock after a change.
    clock: Sender<()>,
    started: i64,
    ids: AtomicU64,
    /// Quit was stopped once because a change was not on the disk.
    quit_warned: AtomicBool,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn now() -> i64 {
    Utc::now().timestamp_millis()
}

fn load_timers(file: &Path, earlier: Option<&Path>) -> TimerBook {
    let at = now();
    documents::open(
        file,
        earlier,
        at,
        |text| TimerBook::load(text, at),
        TimerBook::unreadable,
    )
}

fn load_notes(file: &Path, earlier: Option<&Path>) -> NoteBook {
    documents::open(file, earlier, now(), NoteBook::load, NoteBook::unreadable)
}

fn write(file: &Path, revision: u64, text: &str) -> Option<u64> {
    match documents::write(file, text) {
        Ok(()) => Some(revision),
        Err(error) => {
            eprintln!("A file of Beekeeper could not be saved: {error}");
            None
        }
    }
}

impl Desk {
    /// The books of the app's data folder; the Electron app's are copied there the first time.
    pub fn open(data: &Path, electron: Option<&Path>) -> (Desk, Receiver<()>) {
        let timers_file = data.join("timers.json");
        let notes_file = data.join("notes.json");
        let earlier = |name: &str| electron.map(|folder| folder.join(name));
        let (clock, wake) = channel();
        let desk = Desk {
            weather: Mutex::default(),
            timers: Mutex::new(load_timers(&timers_file, earlier("timers.json").as_deref())),
            notes: Mutex::new(load_notes(&notes_file, earlier("notes.json").as_deref())),
            turns: Mutex::default(),
            confirms: Mutex::default(),
            stops: Stops::default(),
            timers_file,
            notes_file,
            electron: electron.map(Path::to_path_buf),
            clock,
            started: now(),
            ids: AtomicU64::new(1),
            quit_warned: AtomicBool::new(false),
        };
        (desk, wake)
    }

    /// An id that does not repeat after a restart: timers and notes keep theirs.
    pub fn new_id(&self) -> String {
        format!(
            "r{:x}-{}",
            self.started,
            self.ids.fetch_add(1, Ordering::Relaxed)
        )
    }

    /// A book that another program held is read again.
    pub fn reread(&self) {
        let earlier = |name: &str| self.electron.as_ref().map(|folder| folder.join(name));
        let mut timers = lock(&self.timers);
        if !timers.readable() {
            *timers = load_timers(&self.timers_file, earlier("timers.json").as_deref());
        }
        drop(timers);
        let mut notes = lock(&self.notes);
        if !notes.readable() {
            *notes = load_notes(&self.notes_file, earlier("notes.json").as_deref());
        }
    }

    fn save_books(&self) -> bool {
        let mut saved = true;
        let mut timers = lock(&self.timers);
        if let Some((revision, text)) = timers.unsaved() {
            match write(&self.timers_file, revision, &text) {
                Some(revision) => timers.saved(revision),
                None => saved = false,
            }
        }
        drop(timers);
        let mut notes = lock(&self.notes);
        if let Some((revision, text)) = notes.unsaved() {
            match write(&self.notes_file, revision, &text) {
                Some(revision) => notes.saved(revision),
                None => saved = false,
            }
        }
        saved
    }

    /// Writes what changed; false when some of it is still not on the disk.
    pub fn save(&self) -> bool {
        let saved = self.save_books();
        if saved {
            self.quit_warned.store(false, Ordering::Release);
        }
        saved
    }

    /// The clock looks at the books again, and writes what is not written.
    pub fn wake_clock(&self) {
        let _ = self.clock.send(());
    }

    /// After a button changed a book: it is written, and the clock looks at the new times.
    pub fn changed(&self) -> bool {
        let saved = self.save();
        self.wake_clock();
        saved
    }

    /// The yes to a question (`assistant:confirm`): only a stop ends it.
    pub fn confirm(
        &self,
        id: &str,
        read_only: &dyn Fn() -> bool,
        platform: &dyn Platform,
    ) -> Value {
        let ticket = self.stops.confirmed();
        let running = ticket.clone();
        stopping(
            move || running.ended(),
            || actions::confirm(&self.confirms, id, now(), read_only, &ticket, platform),
        )
    }

    /// Esc: what runs is stopped, and what waits for a yes is dropped.
    pub fn stop(&self) {
        self.stops.stop();
        lock(&self.confirms).cancel(None);
    }

    /// Drops the question, or all of them; how many.
    pub fn cancel_pending(&self, id: Option<&str>) -> usize {
        lock(&self.confirms).cancel(id)
    }

    pub fn running(&self) -> Value {
        let running = lock(&self.timers).list(now());
        Value::Array(running.iter().map(|record| record.to_json()).collect())
    }

    /// Whether it was cancelled, and whether that is on the disk.
    pub fn cancel(&self, id: &str) -> (bool, bool) {
        let cancelled = lock(&self.timers).cancel(id);
        (cancelled, self.changed())
    }
}

pub fn notify(app: &AppHandle, title: &str, body: &str) {
    if let Err(error) = app.notification().builder().title(title).body(body).show() {
        eprintln!("The notification could not be shown: {error}");
    }
}

/// Quit writes what is not on the disk yet. When that fails it says so, and the next Quit goes anyway.
pub fn quit(app: &AppHandle) {
    let desk = app.state::<Desk>();
    if desk.save() || desk.quit_warned.swap(true, Ordering::AcqRel) {
        app.exit(0);
    } else {
        notify(app, "Not saved yet", "Quit again to close anyway.");
    }
}

/// A notification, the bar with the finished card and its chime (`timers.onFire` of the app).
fn tell(app: &AppHandle, fired: Fired) {
    let title = match fired.record.kind {
        TimerKind::Timer => "Time's up",
        TimerKind::Alarm => "Alarm",
        TimerKind::Reminder => "Reminder",
    };
    notify(app, title, &fired.record.label);
    let event = json!({ "timer": fired.record.to_json(), "missed": fired.missed });
    shell::on_main(app, move |app| {
        // A bar that is up keeps what it holds (typed words, cards of other timers): only a hidden one is shown.
        if !shell::visible(app) {
            shell::show(app, "api");
        }
        shell::send(app, ASSISTANT, "assistant:timerFired", event);
    });
}

/// Fires what is due, on a thread of its own, until the app ends.
pub fn run_clock(app: AppHandle, wake: Receiver<()>) {
    let spawned = std::thread::Builder::new()
        .name("clock".into())
        .spawn(move || {
            let desk = app.state::<Desk>();
            // What came due while the app was not running is missed.
            let mut fired = lock(&desk.timers).start(now());
            loop {
                for timer in fired {
                    tell(&app, timer);
                }
                desk.save();
                let asked = lock(&desk.timers)
                    .next_due()
                    .map_or(LOOK, |due| (due - now()).clamp(0, LOOK));
                let before = now();
                let wait = Duration::from_millis(u64::try_from(asked).unwrap_or_default());
                if wake.recv_timeout(wait) == Err(RecvTimeoutError::Disconnected) {
                    return;
                }
                desk.reread();
                let at = now();
                let mut timers = lock(&desk.timers);
                fired = if at - before > asked + SLEPT {
                    timers.start(at)
                } else {
                    timers.fire_due(at)
                };
            }
        });
    if let Err(error) = spawned {
        eprintln!("Timers and alarms cannot fire: {error}");
    }
}
