//! Which running programs a spoken name means (`system/processes.ts`): the system's own are never offered.

use std::sync::LazyLock;

use fancy_regex::Regex;
use serde::{Deserialize, Serialize};

use crate::apps::{match_aliases, normalize_app_name, query_variants};
use crate::commands::words::{levenshtein, reads_exactly, similarity, typo_budget};

/// A program that has a window.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RunningProcess {
    pub pid: u32,
    /// The program's file name, without ".exe".
    pub name: String,
    pub title: String,
}

#[derive(Debug, Deserialize)]
struct Lists {
    /// Never touched, not even asked to close.
    protected: Vec<String>,
    /// May be asked to close, and is never ended.
    #[serde(rename = "noForce")]
    no_force: Vec<String>,
    /// Never scrolled, whatever the rules say: secrets and shells.
    blocked: Vec<String>,
    /// Programs whose one process has the windows of many things (the tabs of shells and of web pages, folders), all of
    /// which a close ends: they are taken by their own names only, never by the title of one of those things.
    #[serde(rename = "holdsMany")]
    holds_many: Vec<String>,
}

static LISTS: LazyLock<Lists> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../generated/processes.json"))
        .expect("generated/processes.json is written by gen/generate.mjs")
});

/// Whether a program of this name (lower case, without ".exe") is on the built-in list of secrets and shells.
pub fn is_blocked(name: &str) -> bool {
    LISTS.blocked.iter().any(|blocked| blocked == name)
}

/// The programs of the system, which are never closed, the Finder of macOS among them.
pub fn is_protected(name: &str) -> bool {
    let name = name.to_lowercase();
    name == "finder" || LISTS.protected.contains(&name)
}

pub fn may_end(name: &str) -> bool {
    !LISTS.no_force.contains(&name.to_lowercase())
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct ProcessMatches {
    /// One per program (pid) that the name means.
    pub matches: Vec<RunningProcess>,
    /// The protected program that the name means, when it means no other.
    pub protected: Option<String>,
}

static TITLE_SEPARATOR: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\s[-\u{2013}\u{2014}|]\s").expect("a valid pattern"));

/// The programs whose windows show folders.
const FILE_MANAGERS: [&str; 8] = [
    "explorer",
    "nautilus",
    "dolphin",
    "thunar",
    "nemo",
    "pcmanfm",
    "pcmanfmqt",
    "caja",
];

/// A name without its separators, and with the signs that make it another program kept: "notepad++" is not "notepad".
fn compact(name: &str) -> String {
    normalize_app_name(name).replace(' ', "")
}

/// "New Tab - Google Chrome" -> "google chrome".
fn title_tail(title: &str) -> String {
    let mut tail = title;
    for separator in TITLE_SEPARATOR.find_iter(title).flatten() {
        tail = &title[separator.end()..];
    }
    normalize_app_name(tail)
}

/// The programs whose window is the one that the name means: only the best group of matches counts.
pub fn match_processes(query: &str, windows: &[RunningProcess], self_pid: u32) -> ProcessMatches {
    let variants = query_variants(query);
    if variants.is_empty() {
        return ProcessMatches::default();
    }
    // What was said aloud is matched to real names only ("crow" is no Chrome to close).
    let hits = match_aliases(&variants, !reads_exactly());
    let score = |window: &RunningProcess| {
        let image = compact(&window.name);
        let program = window.name.to_lowercase();
        // A request for a folder or a place never closes Explorer (see below): its title still says that one was meant.
        let place = program == "explorer" && hits.iter().any(|(alias, _)| alias.place);
        let tail = if LISTS.holds_many.contains(&program) && !place {
            String::new()
        } else {
            title_tail(&window.title)
        };
        // Heard words that only begin a program's name are another word, and so are words without its "++" or "#".
        let shortened =
            !reads_exactly() && !window.name.contains("++") && !window.name.contains('#');
        let mut best: f64 = 0.0;
        for (alias, exact) in &hits {
            if alias.processes.iter().any(|name| compact(name) == image) {
                best = best.max(if *exact { 1.0 } else { 0.9 });
            }
            if !tail.is_empty() && alias.names.contains(&tail) {
                best = best.max(if *exact { 0.9 } else { 0.85 });
            }
        }
        for variant in &variants {
            let said = variant.replace(' ', "");
            if said == image {
                best = 1.0;
            }
            let long = said.chars().count() >= 5;
            if long && shortened && image.starts_with(&said) {
                best = best.max(0.88);
            }
            let budget = typo_budget(image.chars().count());
            if long && budget > 0 && levenshtein(&said, &image, budget) <= budget {
                best = best.max(similarity(&said, &image));
            }
            if !tail.is_empty() && tail == *variant {
                best = best.max(0.9);
            }
        }
        best
    };
    let scored: Vec<(f64, &RunningProcess)> = windows
        .iter()
        .map(|window| (score(window), window))
        .filter(|(score, _)| *score >= 0.8)
        .collect();
    let top = scored.iter().map(|(score, _)| *score).fold(0.0, f64::max);
    // A folder or a place is a window of a file manager, and closing that program closes every folder that is open.
    let place = hits.iter().any(|(alias, _)| alias.place);
    let mut found = ProcessMatches::default();
    let mut blocked = None;
    for (_, window) in scored.iter().filter(|(score, _)| *score >= top - 0.05) {
        if window.pid == self_pid
            || is_protected(&window.name)
            || (place && FILE_MANAGERS.contains(&compact(&window.name).as_str()))
        {
            blocked.get_or_insert_with(|| window.name.clone());
        } else if !found.matches.iter().any(|kept| kept.pid == window.pid) {
            found.matches.push((*window).clone());
        }
    }
    if found.matches.is_empty() {
        found.protected = blocked;
    }
    found
}
