//! The notes: the app's file and service (`services/notes.ts`, without the disk) and the command
//! (`commands/productivity/notes.ts`).

use std::sync::{MutexGuard, PoisonError};

use serde_json::{Value, json};

use super::store::{self, Revisions, number};
use super::web::head;
use super::{Done, Outcome, Pending, Run, count};
use crate::text::{is_js_space, js_trim};

const MAX_NOTE_LENGTH: usize = 2000;
const MAX_NOTES: usize = 1000;
const LIST_LIMIT: usize = 20;
/// The words of the "Yes, delete all notes" button, which the matcher takes for a confirmed clear.
const CLEAR_CONFIRMATION: &str = "confirm delete all notes";

#[derive(Debug, Clone, PartialEq)]
pub struct Note {
    pub id: String,
    pub text: String,
    /// Milliseconds since the epoch.
    pub created_at: f64,
}

impl Note {
    /// The app's `NoteItem`.
    pub fn to_json(&self) -> Value {
        json!({ "id": self.id, "text": self.text, "createdAt": number(self.created_at) })
    }

    /// `toNote`: None for a damaged entry.
    fn read(entry: &Value) -> Option<Self> {
        Some(Self {
            id: entry["id"]
                .as_str()
                .filter(|id| !id.is_empty())?
                .to_string(),
            text: entry["text"]
                .as_str()
                .filter(|text| !js_trim(text).is_empty())
                .map(|text| head(text, MAX_NOTE_LENGTH).to_string())?,
            created_at: entry["createdAt"].as_f64()?,
        })
    }
}

#[derive(Debug, Default)]
pub struct NoteBook {
    /// The newest first.
    notes: Vec<Note>,
    revisions: Revisions,
    unreadable: bool,
}

impl NoteBook {
    /// The book of the app's `notes.json`. An error: the text is not such a file (the app puts it aside and starts with
    /// an empty book).
    pub fn load(text: &str) -> Result<Self, String> {
        let entries = store::read(text, "notes")?;
        Ok(Self {
            notes: entries
                .iter()
                .filter_map(Note::read)
                .take(MAX_NOTES)
                .collect(),
            ..Self::default()
        })
    }

    /// For a file that is there and cannot be read (another program has it): nothing is changed or written, and the
    /// command says why.
    pub fn unreadable() -> Self {
        Self {
            unreadable: true,
            ..Self::default()
        }
    }

    pub fn readable(&self) -> bool {
        !self.unreadable
    }

    /// The text of the file.
    pub fn dump(&self) -> String {
        store::write("notes", self.notes.iter().map(Note::to_json).collect())
    }

    /// Goes up at every change.
    pub fn revision(&self) -> u64 {
        self.revisions.current()
    }

    /// The file to write and its revision, when something changed since `saved`.
    pub fn unsaved(&self) -> Option<(u64, String)> {
        self.revisions
            .pending()
            .map(|revision| (revision, self.dump()))
    }

    /// That revision is on the disk now.
    pub fn saved(&mut self, revision: u64) {
        self.revisions.saved(revision);
    }

    /// None for a blank text, or an unreadable book.
    pub fn add(&mut self, id: String, text: &str, now: i64) -> Option<Note> {
        let text = head(js_trim(text), MAX_NOTE_LENGTH);
        if text.is_empty() || self.unreadable {
            return None;
        }
        let note = Note {
            id,
            text: text.to_string(),
            created_at: now as f64,
        };
        self.notes.insert(0, note.clone());
        self.notes.truncate(MAX_NOTES);
        self.revisions.changed();
        Some(note)
    }

    /// The newest notes that have every word of `query`, at most `limit` of them, and how many there are.
    pub fn list(&self, query: Option<&str>, limit: usize) -> (Vec<Note>, usize) {
        let query = query.unwrap_or_default().to_lowercase();
        let matches: Vec<&Note> = self
            .notes
            .iter()
            .filter(|note| {
                let text = note.text.to_lowercase();
                query.split(is_js_space).all(|word| text.contains(word))
            })
            .collect();
        let shown = matches.iter().take(limit).map(|&note| note.clone());
        (shown.collect(), matches.len())
    }

    pub fn delete_last(&mut self) -> Option<Note> {
        if self.notes.is_empty() {
            return None;
        }
        self.revisions.changed();
        Some(self.notes.remove(0))
    }

    /// Deletes all notes; how many there were.
    pub fn clear(&mut self) -> usize {
        let count = self.notes.len();
        if count > 0 {
            self.notes.clear();
            self.revisions.changed();
        }
        count
    }
}

fn book<'a>(run: &Run<'a>) -> MutexGuard<'a, NoteBook> {
    run.notes.lock().unwrap_or_else(PoisonError::into_inner)
}

/// `text` on one line, of at most `max` characters, with an ellipsis when it is cut.
pub(super) fn snippet(text: &str, max: usize) -> String {
    let words: Vec<&str> = text
        .split(is_js_space)
        .filter(|word| !word.is_empty())
        .collect();
    let flat = words.join(" ");
    if flat.encode_utf16().count() <= max {
        flat
    } else {
        format!("{}…", head(&flat, max - 1).trim_end())
    }
}

/// A file that another program holds: nothing is shown or deleted, and it is not said that there is nothing there.
fn in_use(run: &Run, icon: &str, title: &str) -> Outcome {
    let card = run.status(
        "error",
        icon,
        title,
        Some("The file of your notes is in use by another program. Try again in a moment."),
    );
    let speech = format!("{title}: the file of your notes is in use by another program.");
    run.reply(card, speech, 4000)
}

fn nothing_to_delete(run: &Run) -> Outcome {
    let card = run.status(
        "neutral",
        "trash",
        "No notes to delete",
        Some("You don't have any notes yet."),
    );
    run.reply(card, "You don't have any notes to delete.", 3000)
}

pub(super) fn notes(slots: &Value, run: &Run) -> Outcome {
    match slots["action"].as_str() {
        Some("add") => add(slots["text"].as_str().unwrap_or_default(), run),
        Some("delete-last") => delete_last(slots["ask"] == true, run),
        Some("clear") => clear(slots["confirmed"] == true, run),
        _ => list(slots["query"].as_str(), run),
    }
}

fn add(text: &str, run: &Run) -> Outcome {
    if text.is_empty() {
        return run.question(
            "note",
            "What should the note say?",
            "For example: \"take a note buy milk\".",
            json!({ "awaiting": "note-text" }),
        );
    }
    if text.encode_utf16().count() > MAX_NOTE_LENGTH {
        let detail = format!("Notes can have up to {MAX_NOTE_LENGTH} characters.");
        let card = run.status("warning", "note", "That note is too long", Some(&detail));
        return run.reply(card, "That note is too long.", 4000);
    }
    let mut book = book(run);
    if !book.readable() {
        let card = run.status(
            "error",
            "note",
            "That note was not saved",
            Some("The file of your notes is in use by another program. Try again in a moment."),
        );
        return run.reply(card, "That note was not saved.", 4000);
    }
    if let Some(refused) = run.refused_now() {
        return refused;
    }
    let Some(note) = book.add((run.new_id)(), text, run.context.now) else {
        return run.crashed();
    };
    let card = run.card(
        "status",
        json!({
            "tone": "success",
            "icon": "note",
            "title": "Note saved",
            "detail": note.text,
            "copyText": note.text,
        }),
    );
    run.reply(card, "Note saved", 2500)
}

fn list(query: Option<&str>, run: &Run) -> Outcome {
    let book = book(run);
    if !book.readable() {
        return in_use(run, "note", "Your notes cannot be shown");
    }
    let (notes, total) = book.list(query, LIST_LIMIT);
    drop(book);
    let Some(latest) = notes.first() else {
        let (title, speech) = match query {
            Some(query) => (
                format!("No notes about \"{query}\""),
                format!("I found no notes about {query}."),
            ),
            None => (
                "No notes yet".to_string(),
                "You don't have any notes yet.".to_string(),
            ),
        };
        let card = run.status(
            "neutral",
            "note",
            &title,
            Some("Say \"take a note buy milk\" to save one."),
        );
        return run.reply(card, speech, 3500);
    };
    let speech = match query {
        Some(query) => format!("I found {} about {query}.", count(total as u64, "note")),
        None if total == 1 => format!("You have one note: {}", snippet(&latest.text, 120)),
        None => format!(
            "You have {total} notes; the latest says: {}",
            snippet(&latest.text, 120)
        ),
    };
    let copy: Vec<String> = notes
        .iter()
        .map(|note| format!("- {}", note.text))
        .collect();
    let title = query.map_or_else(
        || "Your notes".to_string(),
        |query| format!("Notes about \"{query}\""),
    );
    let card = run.card(
        "notes",
        json!({
            "title": title,
            "notes": notes.iter().map(Note::to_json).collect::<Vec<_>>(),
            "total": total,
            "query": query,
            "copyText": copy.join("\n"),
        }),
    );
    Outcome {
        cards: vec![card],
        speech: Some(speech),
        pin: true,
        ..Outcome::default()
    }
}

/// Said aloud, a delete asks first.
fn delete_last(ask: bool, run: &Run) -> Outcome {
    let mut book = book(run);
    if !book.readable() {
        return in_use(run, "trash", "Your note was not deleted");
    }
    if let Some(refused) = run.refused_now() {
        return refused;
    }
    if ask && let Some(latest) = book.list(None, 1).0.into_iter().next() {
        drop(book);
        let question = "Delete your last note?";
        return run.ask_first(
            Pending::DeleteNote { id: latest.id },
            "note-delete",
            question,
            Some(&latest.text),
            "Delete",
            question.to_string(),
        );
    }
    let Some(note) = book.delete_last() else {
        return nothing_to_delete(run);
    };
    run.reply(deleted(&note, run), "Deleted your last note", 5000)
}

/// The yes to that question: the note that was shown, and nothing once a newer one was saved or it is gone.
pub(super) fn delete_asked(id: &str, run: &Run) -> Done {
    let mut book = book(run);
    if !book.readable() {
        return Done::Failed(
            "The file of your notes is in use by another program. Try again in a moment."
                .to_string(),
        );
    }
    if book
        .list(None, 1)
        .0
        .first()
        .is_none_or(|note| note.id != id)
    {
        return Done::Failed("Your notes changed since you asked, so nothing was deleted.".into());
    }
    if let Some(refused) = run.refused_yes() {
        return refused;
    }
    Done::Executed(book.delete_last().map(|note| deleted(&note, run)))
}

fn deleted(note: &Note, run: &Run) -> Value {
    let undo = (note.text.encode_utf16().count() <= 300).then(|| {
        let again = format!("take a note {}", note.text);
        json!([{ "type": "command", "label": "Undo", "text": again }])
    });
    run.card(
        "status",
        json!({
            "tone": "success",
            "icon": "trash",
            "title": "Deleted your last note",
            "detail": note.text,
            "actions": undo,
        }),
    )
}

fn clear(confirmed: bool, run: &Run) -> Outcome {
    let mut book = book(run);
    if !book.readable() {
        return in_use(run, "trash", "Your notes were not deleted");
    }
    let (_, total) = book.list(None, 0);
    if total == 0 {
        return nothing_to_delete(run);
    }
    if !confirmed {
        let question = if total == 1 {
            "Delete your note?".to_string()
        } else {
            format!("Delete all {total} notes?")
        };
        let card = run.card(
            "status",
            json!({
                "tone": "warning",
                "icon": "trash",
                "title": question,
                "detail": "This can't be undone.",
                "actions": [{ "type": "command", "label": "Yes, delete all notes", "text": CLEAR_CONFIRMATION }],
            }),
        );
        return Outcome {
            cards: vec![card],
            speech: Some(format!("{question} Say yes to confirm.")),
            pin: true,
            context: Some(json!({ "awaiting": "notes-clear" })),
            ..Outcome::default()
        };
    }
    if let Some(refused) = run.refused_now() {
        return refused;
    }
    let removed = book.clear();
    let title = if removed == 1 {
        "Deleted your note".to_string()
    } else {
        format!("Deleted all {removed} notes")
    };
    let card = run.status("success", "trash", &title, None);
    run.reply(card, title, 3000)
}
