//! The settings as the pages of the app read them. The schema, the defaults and what each window is given are generated
//! from the TypeScript (`gen/`); the user's file is read as `parseStoredSettings` (src/shared/settings.ts) reads it.

use std::collections::HashSet;
use std::ffi::OsString;
use std::path::PathBuf;
use std::sync::LazyLock;

use icu_properties::props::{DefaultIgnorableCodePoint, GeneralCategory};
use icu_properties::{CodePointMapData, CodePointSetData};
use serde::Deserialize;
use serde_json::{Map, Value, json};

use crate::hotkeys::Accelerator;
use crate::schema;
use crate::text::js_trim;

static DEFAULTS: LazyLock<Value> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../generated/settings-defaults.json"))
        .expect("generated/settings-defaults.json is written by gen/generate.mjs")
});

static SCHEMA: LazyLock<Value> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../generated/settings-schema.json"))
        .expect("generated/settings-schema.json is written by gen/generate.mjs")
});

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Views {
    fields: std::collections::BTreeMap<String, std::collections::BTreeMap<String, Vec<String>>>,
    keys_saved: std::collections::BTreeMap<String, Vec<String>>,
}

static VIEWS: LazyLock<Views> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../generated/settings-views.json"))
        .expect("generated/settings-views.json is written by gen/generate.mjs")
});

pub fn defaults() -> Value {
    DEFAULTS.clone()
}

/// What stands for a settings file that another program holds (`lockedSettings`): nothing that reaches out, changes or
/// listens, until the file can be read.
pub fn locked() -> Value {
    static LOCKED: LazyLock<Value> = LazyLock::new(|| {
        serde_json::from_str(include_str!("../generated/settings-locked.json"))
            .expect("generated/settings-locked.json is written by gen/generate.mjs")
    });
    LOCKED.clone()
}

/// The schema of one field of one section.
fn field(section: &str, key: &str) -> &'static Value {
    &SCHEMA["properties"][section]["properties"][key]
}

fn fits(schema: &Value, value: &Value) -> bool {
    schema::read(schema, Some(value)).is_ok()
}

/// The settings that the app reads from what is in its file. A section that cannot be read is set to its defaults,
/// keeping the choices in it that are stricter than the default; a value that cannot be read on its own is repaired or
/// left out where the app does so.
pub fn read_stored(raw: Option<&Value>) -> Value {
    let Some(Value::Object(record)) = raw else {
        return defaults();
    };
    let mut record = record.clone();
    recover_endpoint(&mut record);
    recover_folder(&mut record);
    recover_items(&mut record, "ai", "customBees");
    recover_items(&mut record, "tools", "downloadRules");
    recover_accent(&mut record);
    let sections = SCHEMA["properties"].as_object().expect("the sections");
    let read = sections.iter().map(|(name, schema)| {
        let written = record.get(name);
        let section = schema::read(schema, written)
            .ok()
            .flatten()
            .filter(|section| refined(name, section))
            .unwrap_or_else(|| with_restrictions(name, written));
        (name.clone(), section)
    });
    Value::Object(read.collect())
}

/// The settings with a page's change in them (`settings:update`, `applySettingsPatch`): each value must fit its field,
/// fields that there are none of are left out, and the hotkeys have a channel of their own.
pub fn patched(current: &Value, patch: &Value) -> Result<Value, String> {
    const REFUSED: &str = "The settings don't take that.";
    let mut next = current.clone();
    for (name, values) in patch.as_object().ok_or(REFUSED)? {
        let section = &SCHEMA["properties"][name.as_str()];
        if name == "hotkeys" || section.is_null() {
            return Err(REFUSED.to_string());
        }
        for (key, value) in values.as_object().ok_or(REFUSED)? {
            let field = field(name, key);
            if field.is_null() {
                continue;
            }
            if !fits(field, value) {
                return Err(REFUSED.to_string());
            }
            next[name.as_str()][key.as_str()] = value.clone();
        }
        next[name.as_str()] = schema::read(section, Some(&next[name.as_str()]))
            .ok()
            .flatten()
            .filter(|read| refined(name, read))
            .ok_or(REFUSED)?;
    }
    Ok(next)
}

/// The checks of the schema that JSON Schema cannot say (`.refine`).
fn refined(section: &str, value: &Value) -> bool {
    match section {
        "hotkeys" => value.as_object().is_some_and(|keys| {
            keys.values()
                .all(|key| key.as_str().and_then(Accelerator::parse).is_some())
        }),
        "ai" => {
            let providers = value["llmProviders"].as_array();
            let mut ids = HashSet::new();
            value["openAiEndpoint"]
                .as_str()
                .is_some_and(usable_endpoint)
                && providers.into_iter().flatten().all(|provider| {
                    let id = provider["id"].as_str().unwrap_or_default();
                    let url = provider["baseUrl"].as_str().unwrap_or_default();
                    id != "azure" && ids.insert(id) && safe_base_url(url).is_some()
                })
        }
        _ => true,
    }
}

/// An address that a key may be sent to (`safeBaseUrl`): https, or http on this PC, with no user, query or fragment.
fn safe_base_url(value: &str) -> Option<url::Url> {
    let url = url::Url::parse(js_trim(value)).ok()?;
    let named = |part: Option<&str>| part.is_some_and(|text| !text.is_empty());
    if !url.username().is_empty()
        || named(url.password())
        || named(url.query())
        || named(url.fragment())
    {
        return None;
    }
    let on_this_pc = url.host_str().is_some_and(|host| {
        let octets: Vec<&str> = host.split('.').collect();
        host == "localhost"
            || host == "[::1]"
            || (octets.len() == 4
                && octets[0] == "127"
                && octets.iter().all(|part| part.parse::<u8>().is_ok()))
    });
    (url.scheme() == "https" || (url.scheme() == "http" && on_this_pc)).then_some(url)
}

fn usable_endpoint(value: &str) -> bool {
    value.is_empty() || safe_base_url(value).is_some_and(|url| url.scheme() == "https")
}

/// An Azure endpoint that is not taken any more is emptied, instead of the whole AI section being reset for it.
fn recover_endpoint(record: &mut Map<String, Value>) {
    let Some(endpoint) = record
        .get_mut("ai")
        .and_then(|ai| ai.get_mut("openAiEndpoint"))
    else {
        return;
    };
    let schema = field("ai", "openAiEndpoint");
    let unusable = endpoint.is_string()
        && !schema::read(schema, Some(endpoint))
            .is_ok_and(|read| read.is_some_and(|e| e.as_str().is_some_and(usable_endpoint)));
    if unusable {
        *endpoint = json!("");
    }
}

/// Lists that are read item by item: one that is not well formed is dropped, and the section keeps the rest.
fn recover_items(record: &mut Map<String, Value>, section: &str, key: &str) {
    let Some(list) = record.get_mut(section).and_then(|s| s.get_mut(key)) else {
        return;
    };
    let each = &field(section, key)["items"];
    match list {
        Value::Array(items) => items.retain(|item| fits(each, item)),
        other if key == "customBees" => *other = json!([]),
        _ => {}
    }
}

/// The longest path that is taken for a project folder (`MAX_PROJECT_PATH`).
const MAX_PROJECT_PATH: usize = 240;

/// A project folder's names that hold keys or the records of a version control.
const KEY_FOLDERS: [&str; 10] = [
    ".git", ".hg", ".svn", ".ssh", ".aws", ".azure", ".gnupg", ".kube", ".docker", ".gcloud",
];

/// Whether a name of one file or folder is one that Windows reads as it is written (`isSafeName`). Every character that
/// is not seen is refused, also the joiners that the app lets through in emoji: a stricter answer for a folder name.
fn safe_name(name: &str) -> bool {
    let marks = CodePointMapData::<GeneralCategory>::new();
    let ignored = CodePointSetData::new::<DefaultIgnorableCodePoint>();
    let unseen =
        |c: char| c.is_control() || ignored.contains(c) || marks.get(c) == GeneralCategory::Format;
    let short_name = name
        .as_bytes()
        .windows(2)
        .any(|pair| pair[0] == b'~' && pair[1].is_ascii_digit());
    if matches!(name, "" | "." | "..")
        || name.encode_utf16().count() > 255
        || name.chars().any(|c| "<>:\"/\\|?*".contains(c) || unseen(c))
        || short_name
        || name.ends_with(['.', ' '])
    {
        return false;
    }
    // `NUL.txt` is the device too, and so are COM and LPT with superscript digits.
    let stem = name.split('.').next().unwrap_or_default();
    let stem = stem.trim_end().to_ascii_lowercase();
    let port = stem
        .strip_prefix("com")
        .or_else(|| stem.strip_prefix("lpt"))
        .is_some_and(|n| n.chars().count() == 1 && n.chars().all(|c| "0123456789¹²³".contains(c)));
    !port
        && !matches!(
            stem.as_str(),
            "con" | "prn" | "aux" | "nul" | "conin$" | "conout$"
        )
}

/// Whether a path may be the project folder (`folderProblem`, hive/developer/paths.ts).
fn project_folder(path: &str) -> bool {
    let bytes = path.as_bytes();
    if path.encode_utf16().count() > MAX_PROJECT_PATH
        || bytes.len() <= 3
        || !bytes[0].is_ascii_alphabetic()
        || bytes[1..3] != *b":\\"
    {
        return false;
    }
    path[3..]
        .split('\\')
        .all(|name| safe_name(name) && !KEY_FOLDERS.contains(&name.to_lowercase().as_str()))
}

/// A project folder that may not be one is read as none (the refinement before `.catch('')`).
fn recover_folder(record: &mut Map<String, Value>) {
    if let Some(folder) = record
        .get_mut("ai")
        .and_then(|ai| ai.get_mut("developerFolder"))
        && folder
            .as_str()
            .is_some_and(|path| !path.is_empty() && !project_folder(path))
    {
        *folder = json!("");
    }
}

/// `#rrggbb` from a colour of three or six hex digits, with or without `#` (`normalizeHex`).
fn normalize_hex(text: &str) -> Option<String> {
    let text = js_trim(text);
    let digits = text.strip_prefix('#').unwrap_or(text).to_ascii_lowercase();
    if !matches!(digits.len(), 3 | 6) || !digits.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let full = if digits.len() == 3 {
        digits.chars().flat_map(|c| [c, c]).collect()
    } else {
        digits
    };
    Some(format!("#{full}"))
}

/// A colour of the accent that cannot be read is dropped (or repaired), not worth losing the other general settings for.
fn recover_accent(record: &mut Map<String, Value>) {
    let Some(Value::Object(general)) = record.get_mut("general") else {
        return;
    };
    let accent = general.remove("accent");
    let custom = general.remove("accentCustom");
    if let Some(accent) = accent
        && fits(field("general", "accent"), &accent)
    {
        general.insert("accent".into(), accent);
    }
    if let Some(colour) = custom
        .as_ref()
        .and_then(Value::as_str)
        .and_then(normalize_hex)
    {
        general.insert("accentCustom".into(), json!(colour));
    }
}

/// The section's defaults with what was written in it that is stricter and can be read on its own: one bad value must
/// not open what the user had closed (`keptRestrictions`).
fn with_restrictions(section: &str, written: Option<&Value>) -> Value {
    let mut kept = DEFAULTS[section].clone();
    let Some(written) = written.and_then(Value::as_object) else {
        return kept;
    };
    let read = |key: &str| {
        let value = written.get(key)?;
        schema::read(field(section, key), Some(value))
            .ok()
            .flatten()
    };
    let stricter: &[(&str, Value)] = match section {
        "voice" => &[("microphoneAllowed", json!(false))],
        "dictation" => &[("enabled", json!(false))],
        "capture" => &[("autoSave", json!(false))],
        "privacy" => &[("saveHistory", json!(false))],
        "ai" => &[
            ("localOnly", json!(true)),
            ("guardianReviewRequired", json!(true)),
        ],
        "guardian" => &[
            ("readOnly", json!(true)),
            ("hideSecrets", json!(true)),
            ("coverInCaptures", json!(true)),
            ("autonomy", json!("suggest")),
            ("screenAccess", json!("deny")),
            ("clipboardAccess", json!("deny")),
            ("fileAccess", json!("deny")),
            ("diagnosticsAccess", json!("deny")),
        ],
        _ => &[],
    };
    for (key, value) in stricter {
        if written.get(*key) == Some(value) {
            kept[*key] = value.clone();
        }
    }
    if section == "ai" {
        if let Some(limit) = read("monthlyLimitUsd").filter(Value::is_number) {
            kept["monthlyLimitUsd"] = limit;
        }
        if let Some(review) = read("guardianReview").filter(|review| review != "off") {
            kept["guardianReview"] = review;
        }
        for cap in ["agentMaxSteps", "agentMaxMinutes"] {
            let lower = |set: &Value| set.as_f64() < DEFAULTS["ai"][cap].as_f64();
            if let Some(set) = read(cap).filter(lower) {
                kept[cap] = set;
            }
        }
    }
    if section == "guardian" {
        let rules = field("guardian", "appRules");
        let limit = rules["maxItems"].as_u64().unwrap_or_default() as usize;
        let written = written.get("appRules").and_then(Value::as_array);
        let kept_rules: Vec<Value> = written
            .into_iter()
            .flatten()
            .filter_map(|rule| schema::read(&rules["items"], Some(rule)).ok().flatten())
            .filter(|rule| rule["access"] != "allow")
            .take(limit)
            .collect();
        kept["appRules"] = Value::Array(kept_rules);
    }
    kept
}

/// The Electron app's data folder (`configureUserData`, src/main/paths.ts): BEEKEEPER_USER_DATA (`chosen`) when it is
/// set, else Beekeeper in the system's folder of application data.
pub fn electron_data(chosen: Option<OsString>, app_data: Option<PathBuf>) -> Option<PathBuf> {
    chosen
        .filter(|folder| !folder.is_empty())
        .map(PathBuf::from)
        .or_else(|| app_data.map(|folder| folder.join("Beekeeper")))
}

/// The settings as the Rust app uses them. A browser gives microphones ids of its own for each origin, so the one that was
/// chosen in the Electron app is none that these pages can open: they, and dictation, use the system's default one.
pub fn for_native(mut settings: Value) -> Value {
    if let Some(chosen) = settings.pointer_mut("/voice/micDeviceId") {
        *chosen = json!("default");
    }
    settings
}

/// What the window of `role` is given: the settings window all of it, every other window the fields that its page reads.
pub fn view_for(role: &str, settings: &Value, key_saved: impl Fn(&str) -> bool) -> Value {
    if role == "settings" {
        return settings.clone();
    }
    let mut view = Map::new();
    if let Some(sections) = VIEWS.fields.get(role) {
        for (section, fields) in sections {
            let chosen: Map<String, Value> = fields
                .iter()
                .filter_map(|field| {
                    let value = settings.get(section)?.get(field)?;
                    Some((field.clone(), value.clone()))
                })
                .collect();
            view.insert(section.clone(), Value::Object(chosen));
        }
    }
    if let Some(keys) = VIEWS.keys_saved.get(role) {
        let saved = keys
            .iter()
            .map(|key| (key.clone(), Value::Bool(key_saved(key))))
            .collect();
        view.insert("keysSaved".into(), Value::Object(saved));
    }
    Value::Object(view)
}
