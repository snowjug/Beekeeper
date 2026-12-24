//! Installed apps and how a spoken or typed name finds one (`system/appRanking.ts`, `appAliases.ts`, `appIndex.ts`,
//! `decideLaunch` of `open-app.ts`). The names that people say for apps, the known sites and the Windows built-ins are
//! generated from the TypeScript.

use std::collections::HashMap;
use std::sync::LazyLock;

use fancy_regex::Regex;
use icu_normalizer::{ComposingNormalizerBorrowed, DecomposingNormalizerBorrowed};
use serde::{Deserialize, Serialize};

use crate::commands::words::{
    levenshtein, match_phrase, reads_exactly, similarity, strip_articles, typo_budget,
};
use crate::processes::is_blocked;

/// Matches below this score are noise and never returned.
pub const MIN_APP_SCORE: f64 = 0.5;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum AppKind {
    /// Ships with the system.
    #[serde(rename = "builtin")]
    Builtin,
    /// A Start menu shortcut, an application bundle or a desktop entry.
    #[serde(rename = "shortcut")]
    Shortcut,
    /// A packaged (Store) app.
    #[serde(rename = "uwp")]
    Packaged,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InstalledApp {
    pub name: String,
    /// The name as it is matched (`normalize_app_name`).
    pub key: String,
    pub kind: AppKind,
    /// What is started: a file, an app id or an address of the system.
    pub target: String,
    /// Another app of the same name and kind leads elsewhere and was left out.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub twin: bool,
    /// What a shortcut of the Start menu started when it was listed: one that starts something else is not opened.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lead: Option<String>,
}

impl InstalledApp {
    pub fn new(name: impl Into<String>, kind: AppKind, target: impl Into<String>) -> Self {
        let name = name.into();
        let key = normalize_app_name(&name);
        Self {
            name,
            key,
            kind,
            target: target.into(),
            twin: false,
            lead: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct AppMatch {
    pub app: InstalledApp,
    pub score: f64,
}

#[derive(Debug, Deserialize)]
pub(crate) struct Alias {
    display: String,
    phrases: Vec<String>,
    /// What a recognizer writes for the name ("crow"): good for opening, not for closing what was said aloud.
    #[serde(default)]
    mishearings: Vec<String>,
    pub(crate) names: Vec<String>,
    #[serde(default)]
    pub(crate) processes: Vec<String>,
    /// A folder or place that Explorer shows.
    #[serde(default)]
    pub(crate) place: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Site {
    pub title: String,
    names: Vec<String>,
    pub url: String,
}

/// A program of Windows; one that Windows lets a person take away is offered only where it is.
#[derive(Debug, Clone, Deserialize)]
pub struct Builtin {
    pub name: String,
    pub target: String,
    #[serde(default)]
    pub removable: bool,
}

fn generated<T: serde::de::DeserializeOwned>(text: &str, name: &str) -> T {
    serde_json::from_str(text).unwrap_or_else(|why| panic!("generated/{name}: {why}"))
}

static ALIASES: LazyLock<Vec<Alias>> = LazyLock::new(|| {
    generated(
        include_str!("../generated/app-aliases.json"),
        "app-aliases.json",
    )
});
static SITES: LazyLock<Vec<Site>> = LazyLock::new(|| {
    generated(
        include_str!("../generated/known-sites.json"),
        "known-sites.json",
    )
});

pub fn windows_builtins() -> Vec<Builtin> {
    generated(
        include_str!("../generated/builtin-apps.json"),
        "builtin-apps.json",
    )
}

fn regex(pattern: &str) -> Regex {
    Regex::new(pattern).expect("a valid pattern")
}

static LATIN_MARKS: LazyLock<Regex> = LazyLock::new(|| regex(r"[\u{300}-\u{36f}]"));
static NOT_NAME: LazyLock<Regex> = LazyLock::new(|| regex(r"[^\p{L}\p{M}\p{N}]+"));
static GENERIC_SUFFIX: LazyLock<Regex> =
    LazyLock::new(|| regex(r"\s+(?:app|application|program|software|browser|client)$"));
static SITE_SUFFIX: LazyLock<Regex> = LazyLock::new(|| regex(r"\s+(?:website|web site|site|web)$"));
static NOISE: LazyLock<Regex> = LazyLock::new(|| {
    regex(
        r"(?i)\b(?:uninstall(?:er)?|remove|help|read ?me|documentation|manuals?|user guide|web ?site|release notes|licen[cs]es?|eula|changelog)\b",
    )
});

/// Lower case, no Latin accents, one space for everything that is not a letter, mark or digit.
pub fn normalize_app_name(name: &str) -> String {
    let decomposed = DecomposingNormalizerBorrowed::new_nfkd().normalize(name);
    let plain = LATIN_MARKS.replace_all(&decomposed, "");
    let composed = ComposingNormalizerBorrowed::new_nfc().normalize(&plain);
    let spelled = composed
        .to_lowercase()
        .replace("++", " plus plus ")
        .replace('#', " sharp ")
        .replace('&', " and ");
    NOT_NAME.replace_all(&spelled, " ").trim().to_string()
}

/// Start menu entries that are not apps people want to open (uninstallers, help pages, web links).
pub fn is_noise_name(name: &str) -> bool {
    NOISE.is_match(name).unwrap_or(false)
}

/// One entry per name: built-ins win over shortcuts, shortcuts over packaged apps.
pub fn merge_apps(groups: impl IntoIterator<Item = InstalledApp>) -> Vec<InstalledApp> {
    let mut places: HashMap<String, usize> = HashMap::new();
    let mut merged: Vec<InstalledApp> = Vec::new();
    for app in groups {
        if app.key.is_empty() {
            continue;
        }
        match places.get(&app.key) {
            None => {
                places.insert(app.key.clone(), merged.len());
                merged.push(app);
            }
            Some(&place) => {
                let kept = &mut merged[place];
                if kept.kind == app.kind && kept.target != app.target {
                    kept.twin = true;
                }
            }
        }
    }
    merged
}

/// "the Calculator app" -> ["calculator app", "calculator"], the most literal first.
pub fn query_variants(raw: &str) -> Vec<String> {
    let name = normalize_app_name(raw);
    let literal = strip_articles(&name);
    if literal.is_empty() {
        return Vec::new();
    }
    let bare = GENERIC_SUFFIX.replace(literal, "");
    let mut variants = vec![literal.to_string()];
    if !bare.is_empty() && bare != literal {
        variants.push(bare.into_owned());
    }
    variants
}

/// Aliases whose spoken phrase is the variant, or nearly (for phrases of 5+ letters); true when exactly. `mishearings`:
/// also the words that a recognizer writes for a name.
pub(crate) fn match_aliases(variants: &[String], mishearings: bool) -> Vec<(&'static Alias, bool)> {
    ALIASES
        .iter()
        .filter_map(|alias| {
            let mut best = None;
            let misheard = alias.mishearings.iter().filter(|_| mishearings);
            for phrase in alias.phrases.iter().chain(misheard) {
                for variant in variants {
                    if variant == phrase {
                        best = Some(true);
                    } else if best.is_none() {
                        let budget = typo_budget(phrase.chars().count());
                        if budget > 0 && levenshtein(variant, phrase, budget) <= budget {
                            best = Some(false);
                        }
                    }
                }
            }
            best.map(|exact| (alias, exact))
        })
        .collect()
}

/// The name of an app as it is said back: "vs code" -> "Visual Studio Code", "foo bar" -> "Foo Bar". What was said aloud
/// is not called by a name that it is only like.
pub fn display_name(query: &str) -> String {
    let variants = query_variants(query);
    if let Some((alias, _)) = match_aliases(&variants, !reads_exactly()).first() {
        return alias.display.clone();
    }
    let Some(first) = variants.first() else {
        return query.trim().to_string();
    };
    first
        .split(' ')
        .map(|word| {
            let mut letters = word.chars();
            letters
                .next()
                .map(|c| c.to_uppercase().chain(letters).collect::<String>())
                .unwrap_or_default()
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// The programs that an app name stands for in a rule (`programsOf` of appPrograms.ts): those of the alias table's apps
/// that the name is read as (typos and mishearings too), those of the built-in apps of that name, and a shell's word in
/// it ("PowerShell 7 (x64)").
pub fn programs_of(name: &str) -> Vec<String> {
    let variants = query_variants(name);
    let mut found: Vec<String> = match_aliases(&variants, true)
        .into_iter()
        .flat_map(|(alias, _)| alias.processes.iter().cloned())
        .collect();
    found.extend(
        windows_builtins()
            .iter()
            .filter(|builtin| variants.contains(&normalize_app_name(&builtin.name)))
            .filter_map(|builtin| program_of(&builtin.target)),
    );
    found.extend(
        variants
            .iter()
            .flat_map(|variant| variant.split(' '))
            .filter(|word| is_blocked(word))
            .map(str::to_string),
    );
    let mut seen = std::collections::HashSet::new();
    found.retain(|program| seen.insert(program.clone()));
    found
}

/// The program of a built-in app's target: a console file runs inside "mmc", an address is none.
fn program_of(target: &str) -> Option<String> {
    // "ms-settings:", "shell:My Pictures".
    static URI: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)^(?:[a-z][a-z0-9.+-]*:|shell:[a-z]+(?: [a-z]+)*)$").expect("a pattern")
    });
    if URI.is_match(target).unwrap_or(false) {
        return None;
    }
    let base = target.rsplit(['\\', '/']).next()?.to_lowercase();
    Some(if base.ends_with(".msc") {
        "mmc".to_string()
    } else {
        base.strip_suffix(".exe").unwrap_or(&base).to_string()
    })
}

/// Whether the name is one that an app of the alias table is called by, or nearly.
pub fn is_known_app(query: &str) -> bool {
    !match_aliases(&query_variants(query), true).is_empty()
}

fn length(text: &str) -> f64 {
    text.chars().count() as f64
}

/// Whether `needle` occurs inside `haystack` as a run of whole words.
fn contains_words(haystack: &[&str], needle: &[&str]) -> bool {
    !needle.is_empty() && haystack.windows(needle.len()).any(|run| run == needle)
}

/// Whether every query word starts the next unused word of the name, in order ("vis stu" -> "visual studio").
fn word_prefixes(query: &[&str], name: &[&str]) -> bool {
    let mut rest = name.iter();
    query
        .iter()
        .all(|word| rest.any(|candidate| candidate.starts_with(word)))
}

/// How well a normalised query names an app's key, from 0 to 1.
pub fn score_name(query: &str, key: &str) -> f64 {
    if query.is_empty() || key.is_empty() {
        return 0.0;
    }
    if query == key {
        return 1.0;
    }
    let compact_query = query.replace(' ', "");
    let compact_key = key.replace(' ', "");
    if compact_query == compact_key {
        return 0.97;
    }
    let query_words: Vec<&str> = query.split(' ').collect();
    let name_words: Vec<&str> = key.split(' ').collect();
    let mut score: f64 = 0.0;
    if key
        .strip_prefix(query)
        .is_some_and(|rest| rest.starts_with(' '))
    {
        score = score.max(0.86 + 0.1 * (length(query) / length(key)));
    } else if contains_words(&name_words, &query_words) {
        score = score.max(0.7 + 0.1 * (length(query) / length(key)));
    }
    if key.chars().count() >= 4 && contains_words(&query_words, &name_words) {
        score = score.max(0.78 + 0.1 * (length(key) / length(query)));
    }
    let letters = compact_query.chars().count();
    if letters >= 3 && compact_key.starts_with(&compact_query) {
        score = score.max(0.6 + 0.2 * (length(&compact_query) / length(&compact_key)));
    }
    if letters >= 3 && word_prefixes(&query_words, &name_words) {
        score = score.max(0.62 + 0.18 * (length(&compact_query) / length(&compact_key)));
    }
    let budget = typo_budget(compact_key.chars().count());
    if budget > 0 && letters >= 4 && levenshtein(&compact_query, &compact_key, budget) <= budget {
        score = score.max(similarity(&compact_query, &compact_key));
    }
    score.min(0.96)
}

/// Ranks apps for a spoken or typed name, the best first. Aliases ("vs code") and typos are understood.
pub fn rank_apps(query: &str, apps: &[InstalledApp], limit: usize) -> Vec<AppMatch> {
    let variants = query_variants(query);
    if variants.is_empty() {
        return Vec::new();
    }
    let hits = match_aliases(&variants, true);
    let score = |app: &InstalledApp| {
        let said = variants
            .iter()
            .map(|variant| score_name(variant, &app.key))
            .fold(0.0, f64::max);
        hits.iter().fold(said, |best, (alias, exact)| {
            let factor = if *exact { 0.98 } else { 0.9 };
            alias
                .names
                .iter()
                .map(|name| factor * score_name(name, &app.key))
                .fold(best, f64::max)
        })
    };
    let mut matches: Vec<AppMatch> = apps
        .iter()
        .filter_map(|app| {
            let score = score(app);
            (score >= MIN_APP_SCORE).then(|| AppMatch {
                app: app.clone(),
                score,
            })
        })
        .collect();
    matches.sort_by(|a, b| {
        b.score
            .total_cmp(&a.score)
            .then_with(|| (a.app.kind as u8).cmp(&(b.app.kind as u8)))
            .then_with(|| a.app.key.chars().count().cmp(&b.app.key.chars().count()))
            .then_with(|| a.app.key.cmp(&b.app.key))
    });
    matches.truncate(limit.clamp(1, 25));
    matches
}

/// The website that a spoken name refers to ("youtube", "google maps", "the reddit website").
pub fn known_site(query: &str) -> Option<&'static Site> {
    let lower = query.to_lowercase();
    let spaced = lower.split_whitespace().collect::<Vec<_>>().join(" ");
    let text = strip_articles(&spaced);
    if text.is_empty() {
        return None;
    }
    let names: Vec<&'static str> = SITES
        .iter()
        .flat_map(|site| site.names.iter().map(String::as_str))
        .collect();
    let matched = match_phrase(text, &names)
        .or_else(|| match_phrase(&SITE_SUFFIX.replace(text, ""), &names))?;
    SITES
        .iter()
        .find(|site| site.names.iter().any(|name| name == matched))
}

/// What opening a name comes to, with the apps that were found for it.
#[derive(Debug, Clone)]
pub enum Decision<'a> {
    Launch(&'a AppMatch),
    Site(&'static Site),
    Choose(&'a [AppMatch]),
    Nothing,
}

/// An app that is clearly the one is started; a name that no app has exactly may be a website; otherwise the user is
/// asked which of the few close ones is meant.
pub fn decide_launch<'a>(query: &str, matches: &'a [AppMatch]) -> Decision<'a> {
    const LAUNCH: f64 = 0.75;
    const EXACT: f64 = 0.97;
    const CHOICES: usize = 3;
    let best = matches.first().filter(|best| {
        matches.get(1).is_none_or(|second| {
            second.score < 0.6
                || (best.score >= EXACT && second.score < EXACT)
                || best.score - second.score >= 0.1 - 1e-9
        })
    });
    if let Some(best) = best.filter(|best| best.score >= EXACT) {
        return Decision::Launch(best);
    }
    if let Some(site) = known_site(query) {
        return Decision::Site(site);
    }
    if let Some(best) = best.filter(|best| best.score >= LAUNCH) {
        return Decision::Launch(best);
    }
    if matches.is_empty() {
        Decision::Nothing
    } else {
        Decision::Choose(&matches[..matches.len().min(CHOICES)])
    }
}
