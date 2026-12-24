//! What a word means, from dictionaryapi.dev (`services/dictionary.ts`, `commands/info/define.ts`).

use serde::Deserialize;
use serde_json::{Value, json};

use super::web::encode_component;
use super::{FetchError, Outcome, Run};
use crate::security::safe_url;

const ENTRIES_URL: &str = "https://api.dictionaryapi.dev/api/v2/entries/en";
const TIMEOUT_MS: u64 = 8000;
const MAX_MEANINGS: usize = 3;
const MAX_DEFINITIONS: usize = 3;
const MAX_SYNONYMS: usize = 5;
const MAX_SPOKEN: usize = 300;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    word: String,
    phonetic: Option<String>,
    phonetics: Option<Vec<Phonetic>>,
    meanings: Vec<Meaning>,
    source_urls: Option<Vec<String>>,
}

#[derive(Deserialize)]
struct Phonetic {
    text: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Meaning {
    part_of_speech: String,
    definitions: Vec<Definition>,
    synonyms: Option<Vec<String>>,
}

#[derive(Deserialize)]
struct Definition {
    definition: String,
    example: Option<String>,
    synonyms: Option<Vec<String>>,
}

/// The meanings of one part of speech, merged from all the entries.
struct Sense {
    part_of_speech: String,
    definitions: Vec<(String, Option<String>)>,
    synonyms: Vec<String>,
}

fn senses(entries: &[Entry]) -> Vec<Sense> {
    let mut senses: Vec<Sense> = Vec::new();
    for meaning in entries.iter().flat_map(|entry| &entry.meanings) {
        let at = senses
            .iter()
            .position(|sense| sense.part_of_speech == meaning.part_of_speech);
        let at = at.unwrap_or_else(|| {
            senses.push(Sense {
                part_of_speech: meaning.part_of_speech.clone(),
                definitions: Vec::new(),
                synonyms: Vec::new(),
            });
            senses.len() - 1
        });
        let sense = &mut senses[at];
        let mut synonyms: Vec<&String> = meaning.synonyms.iter().flatten().collect();
        for item in &meaning.definitions {
            let text = item.definition.trim();
            if !text.is_empty() && sense.definitions.len() < MAX_DEFINITIONS {
                let example = item.example.as_deref().map(str::trim);
                let example = example.filter(|e| !e.is_empty()).map(str::to_string);
                sense.definitions.push((text.to_string(), example));
            }
            synonyms.extend(item.synonyms.iter().flatten());
        }
        for synonym in synonyms {
            if sense.synonyms.len() < MAX_SYNONYMS && !sense.synonyms.contains(synonym) {
                sense.synonyms.push(synonym.clone());
            }
        }
    }
    senses.retain(|sense| !sense.definitions.is_empty());
    senses.truncate(MAX_MEANINGS);
    senses
}

/// The card's fields and what is said; none when the entries give no meaning.
fn found(entries: &[Entry]) -> Option<(Value, String)> {
    let first = entries.first()?;
    let senses = senses(entries);
    let lead = senses.first()?;
    let phonetic = first.phonetic.clone().or_else(|| {
        let written = first.phonetics.iter().flatten();
        written.filter_map(|p| p.text.clone()).next()
    });
    let phonetic = phonetic.filter(|phonetic| !phonetic.is_empty());
    let source = first
        .source_urls
        .iter()
        .flatten()
        .find(|url| safe_url(url).is_some());
    let heading = match &phonetic {
        Some(phonetic) => format!("{} {phonetic}", first.word),
        None => first.word.clone(),
    };
    let copy: Vec<String> = std::iter::once(heading)
        .chain(
            senses
                .iter()
                .map(|sense| format!("{}: {}", sense.part_of_speech, sense.definitions[0].0)),
        )
        .collect();
    let meanings: Vec<Value> = senses
        .iter()
        .map(|sense| {
            let definitions: Vec<Value> = sense
                .definitions
                .iter()
                .map(|(definition, example)| match example {
                    Some(example) => json!({ "definition": definition, "example": example }),
                    None => json!({ "definition": definition }),
                })
                .collect();
            let mut meaning =
                json!({ "partOfSpeech": sense.part_of_speech, "definitions": definitions });
            if !sense.synonyms.is_empty() {
                meaning["synonyms"] = json!(sense.synonyms);
            }
            meaning
        })
        .collect();
    let fields = json!({ "word": first.word, "phonetic": phonetic, "meanings": meanings,
        "sourceUrl": source, "openUrl": source, "copyText": copy.join("\n") });
    let said = format!(
        "{}, {}. {}",
        first.word, lead.part_of_speech, lead.definitions[0].0
    );
    Some((fields, spoken(said)))
}

/// Cut at a word when it is too long to be said.
fn spoken(text: String) -> String {
    let Some((end, _)) = text.char_indices().nth(MAX_SPOKEN) else {
        return text;
    };
    let cut = &text[..end];
    let cut = cut.rfind(char::is_whitespace).map_or(cut, |at| &cut[..at]);
    format!("{}…", cut.trim_end())
}

pub(super) fn define(slots: &Value, run: &Run) -> Outcome {
    let word = slots["word"]
        .as_str()
        .unwrap_or_default()
        .trim()
        .to_lowercase();
    let url = format!("{ENTRIES_URL}/{}", encode_component(&word));
    let reply = match run.platform.get_json(&url, TIMEOUT_MS) {
        Ok(reply) => serde_json::from_value::<Vec<Entry>>(reply).map(|entries| found(&entries)),
        Err(FetchError::Status(404)) => Ok(None),
        Err(_) => return unreachable_dictionary(run),
    };
    let status = |title: &str, detail: &str, speech: String| Outcome {
        cards: vec![run.status("warning", "book", title, Some(detail))],
        speech: Some(speech),
        ..Outcome::default()
    };
    match reply {
        Ok(Some((fields, speech))) => Outcome {
            cards: vec![run.card("definition", fields)],
            speech: Some(speech),
            ..Outcome::default()
        },
        Ok(None) => status(
            &format!("I couldn't find \"{word}\""),
            "Check the spelling or try another word.",
            format!("I couldn't find a definition for {word}."),
        ),
        Err(_) => unreachable_dictionary(run),
    }
}

fn unreachable_dictionary(run: &Run) -> Outcome {
    let title = "I couldn't reach the dictionary";
    let detail = "Check your connection and try again.";
    Outcome {
        cards: vec![run.status("error", "book", title, Some(detail))],
        speech: Some(format!("{title}. {detail}")),
        ..Outcome::default()
    }
}
