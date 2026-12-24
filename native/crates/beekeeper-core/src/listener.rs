//! Listening for the wake phrase: the port of `WakeRecognition` and of the decision of `WakeWorker`
//! (src/renderer/worker/). The microphone's audio goes through the speech gate to the recogniser. A wake is a final
//! result with the phrase, its first word heard clearly, whose audio a second recogniser (the phrase among words that
//! sound like it) also takes for it.

use std::cell::Cell;
use std::collections::VecDeque;
use std::fmt::Debug;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::thread;
use std::time::{Duration, Instant};

use serde::Deserialize;

use crate::gate::SpeechGate;
use crate::wake::{
    DEFAULT_WAKE_PHRASE, check_grammar_for, confirms_phrase, find_phrase, grammar_for,
    normalize_phrase, phrase_matches, wake_aliases_of,
};

/// A word of a result, with how sure the recogniser is of it (0 to 1) and when it was said, in seconds from the start of
/// the audio that the recogniser was given.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Word {
    pub word: String,
    pub conf: f32,
    pub start: f32,
    pub end: f32,
}

/// What a recogniser made of an utterance.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
pub struct Heard {
    #[serde(default)]
    pub text: String,
    #[serde(default, rename = "result")]
    pub words: Vec<Word>,
}

pub trait Recognizer {
    /// Audio (-1.0 to 1.0, one channel). Some when an utterance has ended.
    fn accept(&mut self, samples: &[f32]) -> Option<Heard>;
    /// Ends the utterance under way and says what it was.
    fn flush(&mut self) -> Heard;
}

/// Makes recognisers that know only the phrases of a grammar.
pub trait Engine {
    type Session: Recognizer;
    type Error;
    fn recognizer(&self, sample_rate: u32, grammar: &str) -> Result<Self::Session, Self::Error>;
}

/// A borrowed engine makes recognisers too: several listeners can share one model.
impl<E: Engine + ?Sized> Engine for &E {
    type Session = E::Session;
    type Error = E::Error;
    fn recognizer(&self, sample_rate: u32, grammar: &str) -> Result<Self::Session, Self::Error> {
        (**self).recognizer(sample_rate, grammar)
    }
}

/// The recogniser is replaced after this long, so that its results never grow without end.
const ROTATE_MS: u64 = 5 * 60_000;
/// After a wake, the phrase does not wake again for this long.
const COOLDOWN_MS: u64 = 3000;
/// The audio kept for the second look: a phrase is over a moment after its final result.
const KEPT_SECONDS: u32 = 12;
/// What is heard again around the words of a phrase, and the silence put around that, both as measured.
const MARGIN_SECONDS: f32 = 0.35;
const PADDING_SECONDS: f32 = 0.2;

/// One recogniser with the audio it was given, which its words are timed on.
struct Session<R> {
    recognizer: R,
    rate: u32,
    opened: u64,
    kept: VecDeque<(u64, Vec<f32>)>,
    fed: u64,
}

impl<R: Recognizer> Session<R> {
    fn accept(&mut self, samples: Vec<f32>) -> Option<Heard> {
        let heard = self.recognizer.accept(&samples);
        let at = self.fed;
        self.fed += samples.len() as u64;
        self.kept.push_back((at, samples));
        let from = self.fed.saturating_sub(u64::from(KEPT_SECONDS * self.rate));
        while self
            .kept
            .front()
            .is_some_and(|(at, chunk)| at + (chunk.len() as u64) < from)
        {
            self.kept.pop_front();
        }
        heard
    }

    /// The audio between two times with silence around it; None when none of it is kept.
    fn segment(&self, start: f32, end: f32) -> Option<Vec<f32>> {
        let rate = self.rate as f32;
        let first = (start * rate).floor().max(0.0) as u64;
        let last = ((end * rate).ceil().max(0.0) as u64).min(self.fed);
        let pad = (PADDING_SECONDS * rate).round() as usize;
        let mut audio = vec![0.0; last.saturating_sub(first) as usize + 2 * pad];
        let mut found = false;
        for (at, chunk) in &self.kept {
            let from = first.max(*at);
            let to = last.min(at + chunk.len() as u64);
            if from >= to {
                continue;
            }
            let into = pad + (from - first) as usize;
            let part = &chunk[(from - at) as usize..(to - at) as usize];
            audio[into..into + part.len()].copy_from_slice(part);
            found = true;
        }
        found.then_some(audio)
    }
}

/// What the microphone sends.
#[derive(Debug)]
pub enum Audio {
    Chunk(Vec<f32>),
    Lost(String),
}

/// What listening tells.
#[derive(Debug, PartialEq, Eq)]
pub enum Listening {
    Woke,
    /// The microphone could not be opened, or stopped.
    Trouble(String),
}

/// What keeps the wake word from listening at all.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WakeProblem {
    Library,
    Model,
    Phrase,
    Microphone,
    Recognizer,
}

impl WakeProblem {
    /// What the user is told.
    pub fn message(self) -> &'static str {
        match self {
            Self::Library => "The libvosk library could not be loaded.",
            Self::Model => {
                "The offline voice model is missing or damaged. Download it in Settings > Voice."
            }
            Self::Phrase => "The wake phrase can't be used. Change it in Settings > Voice.",
            Self::Microphone => "The microphone could not be opened.",
            Self::Recognizer => "The voice recognizer could not start.",
        }
    }
}

/// What `keep_listening` reports.
#[derive(Debug, PartialEq, Eq)]
pub enum WakeReport {
    Woke,
    /// For the user, who turned the wake word on: it cannot listen. Once at most, and never once `stop` is set.
    Off(WakeProblem),
    /// For the log.
    Trouble(String),
}

/// The wake word from its start: the engine that `load` gives, and then `listen_until`.
pub fn keep_listening<E: Engine, M>(
    load: impl FnOnce() -> Result<E, (WakeProblem, String)>,
    phrase: &str,
    mut open: impl FnMut() -> Result<(Receiver<Audio>, u32, M), String>,
    stop: &AtomicBool,
    paused: &dyn Fn() -> bool,
    retry: Duration,
    mut report: impl FnMut(WakeReport),
) where
    E::Error: Debug,
{
    let mut told = false;
    let mut off = |problem, report: &mut dyn FnMut(WakeReport)| {
        if !told && !stop.load(Ordering::Acquire) {
            told = true;
            report(WakeReport::Off(problem));
        }
    };
    let (problem, why) = match load() {
        Err(failed) => failed,
        Ok(engine) => match WakeListener::new(engine, phrase) {
            None => (
                WakeProblem::Phrase,
                "The wake phrase is not valid".to_string(),
            ),
            Some(mut listener) => {
                // A microphone that stops while it listens is asked for again; only one that does not open is told.
                let unopened = Cell::new(false);
                let ended = listener.listen_until(
                    || {
                        let opened = open();
                        unopened.set(opened.is_err());
                        opened
                    },
                    stop,
                    paused,
                    retry,
                    |listening| match listening {
                        Listening::Woke => report(WakeReport::Woke),
                        Listening::Trouble(why) => {
                            report(WakeReport::Trouble(why));
                            if unopened.get() {
                                off(WakeProblem::Microphone, &mut report);
                            }
                        }
                    },
                );
                match ended {
                    Ok(()) => return,
                    Err(error) => (WakeProblem::Recognizer, format!("{error:?}")),
                }
            }
        },
    };
    report(WakeReport::Trouble(why));
    off(problem, &mut report);
}

/// How often a wait, for audio or for the next try, looks whether to stop.
const GLANCE: Duration = Duration::from_millis(100);

pub struct WakeListener<E: Engine> {
    engine: E,
    phrase: String,
    aliases: &'static [&'static str],
    grammar: String,
    check: String,
    gate: SpeechGate,
    session: Option<Session<E::Session>>,
    quiet_until: u64,
}

impl<E: Engine> WakeListener<E> {
    /// None when the phrase may not wake Beekeeper; an empty one is the built-in phrase.
    pub fn new(engine: E, chosen: &str) -> Option<Self> {
        let asked = crate::text::js_trim(chosen);
        let asked = if asked.is_empty() {
            DEFAULT_WAKE_PHRASE
        } else {
            asked
        };
        let phrase = normalize_phrase(asked).ok()?.phrase;
        let aliases = wake_aliases_of(&phrase);
        Some(WakeListener {
            grammar: grammar_for(&phrase, aliases),
            check: check_grammar_for(&phrase, aliases),
            engine,
            phrase,
            aliases,
            gate: SpeechGate::default(),
            session: None,
            quiet_until: 0,
        })
    }

    pub fn phrase(&self) -> &str {
        &self.phrase
    }

    /// Forgets what was heard, when the microphone stops: what comes after is not one phrase with what came before.
    pub fn reset(&mut self) {
        self.gate.reset();
        self.session = None;
    }

    /// Takes a chunk of the microphone's audio, at `now` milliseconds of a clock that never goes back. True when the
    /// phrase woke Beekeeper.
    pub fn push(&mut self, chunk: &[f32], sample_rate: u32, now: u64) -> Result<bool, E::Error> {
        let stale = self.session.as_ref().is_none_or(|session| {
            session.rate != sample_rate || now.saturating_sub(session.opened) >= ROTATE_MS
        });
        if stale {
            self.open(sample_rate, now)?;
        }
        let was_open = self.gate.is_open();
        let mut finals = Vec::new();
        let chunks = self.gate.push(chunk, sample_rate);
        let Some(session) = self.session.as_mut() else {
            return Ok(false);
        };
        for chunk in chunks {
            finals.extend(session.accept(chunk));
        }
        if was_open && !self.gate.is_open() {
            finals.push(session.recognizer.flush());
        }
        for heard in finals {
            if self.wakes(&heard, now)? {
                // A new recogniser forgets the phrase, so that one saying wakes once.
                self.open(sample_rate, now)?;
                return Ok(true);
            }
        }
        Ok(false)
    }

    fn open(&mut self, rate: u32, now: u64) -> Result<(), E::Error> {
        self.gate.reset();
        self.session = Some(Session {
            recognizer: self.engine.recognizer(rate, &self.grammar)?,
            rate,
            opened: now,
            kept: VecDeque::new(),
            fed: 0,
        });
        Ok(())
    }

    fn wakes(&mut self, heard: &Heard, now: u64) -> Result<bool, E::Error> {
        if now < self.quiet_until || !phrase_matches(&heard.text, true, &self.phrase, self.aliases)
        {
            return Ok(false);
        }
        let Some((start, end)) = find_phrase(&heard.words, &self.phrase, self.aliases) else {
            return Ok(false);
        };
        let Some(session) = self.session.as_ref() else {
            return Ok(false);
        };
        let Some(audio) = session.segment(start - MARGIN_SECONDS, end + MARGIN_SECONDS) else {
            return Ok(false);
        };
        let mut second = self.engine.recognizer(session.rate, &self.check)?;
        let first = second.accept(&audio).unwrap_or_default().text;
        let text = format!("{first} {}", second.flush().text);
        if !confirms_phrase(&text, &self.phrase, self.aliases) {
            return Ok(false);
        }
        self.quiet_until = now + COOLDOWN_MS;
        Ok(true)
    }

    /// Listens to the microphone that `open` gives (its audio, its sample rate, and what keeps it open) until `stop` is
    /// set, as it is when the settings allow no more listening: from then on nothing is heard or wakes, the microphone is
    /// let go, and none is opened. While `paused` says so (the bar is open) the microphone is let go of too, and asked for
    /// again after. One that is lost, or cannot be opened, is asked for again after `retry`, and what was heard before is
    /// forgotten.
    pub fn listen_until<M>(
        &mut self,
        mut open: impl FnMut() -> Result<(Receiver<Audio>, u32, M), String>,
        stop: &AtomicBool,
        paused: &dyn Fn() -> bool,
        retry: Duration,
        mut told: impl FnMut(Listening),
    ) -> Result<(), E::Error> {
        let started = Instant::now();
        let stopped = || stop.load(Ordering::Acquire);
        while !stopped() {
            if paused() {
                thread::sleep(GLANCE);
                continue;
            }
            match open() {
                Ok((audio, rate, _microphone)) => {
                    while !stopped() && !paused() {
                        match audio.recv_timeout(GLANCE) {
                            Ok(Audio::Chunk(chunk)) if !stopped() && !paused() => {
                                let now = u64::try_from(started.elapsed().as_millis())
                                    .unwrap_or(u64::MAX);
                                if self.push(&chunk, rate, now)? && !stopped() {
                                    told(Listening::Woke);
                                }
                            }
                            Ok(Audio::Chunk(_)) | Err(RecvTimeoutError::Timeout) => {}
                            Ok(Audio::Lost(why)) => {
                                told(Listening::Trouble(format!("The microphone stopped: {why}")));
                                break;
                            }
                            Err(RecvTimeoutError::Disconnected) => break,
                        }
                    }
                    self.reset();
                    if paused() {
                        continue;
                    }
                }
                Err(why) => told(Listening::Trouble(why)),
            }
            let again = Instant::now() + retry;
            while !stopped() && Instant::now() < again {
                thread::sleep(GLANCE.min(again.saturating_duration_since(Instant::now())));
            }
        }
        Ok(())
    }
}
