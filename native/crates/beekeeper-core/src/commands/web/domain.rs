//! Web addresses (`apps-web/domain.ts`, `shared/url.ts`) and the command that opens one (`open-website.ts`).

use serde_json::json;
use url::Url;

use super::js::{self, patterns};
use crate::apps::known_site;
use crate::commands::words::match_leading_verb;
use crate::commands::{Context, Found, Input};
use crate::text::js_trim;

const MAX_URL_LENGTH: usize = 2048;
const MAX_HOST_LENGTH: usize = 253;

/// Extensions that look like a top-level domain but are far more likely a file name or a technology.
const FILE_LIKE_SUFFIXES: &[&str] = &[
    "7z", "bat", "cmd", "css", "csv", "dll", "doc", "docx", "exe", "gif", "htm", "html", "ini",
    "jpeg", "jpg", "js", "json", "lnk", "log", "md", "mp3", "mp4", "msi", "pdf", "png", "ppt",
    "pptx", "ps1", "py", "sh", "ts", "txt", "wav", "xls", "xlsx", "xml", "yaml", "yml", "zip",
];

const WEB_VERBS: [&str; 11] = [
    "open",
    "go to",
    "visit",
    "navigate to",
    "browse to",
    "browse",
    "take me to",
    "head to",
    "load",
    "launch",
    "show me",
];

/// The verbs after which a well-known site's name opens it.
const GOING: [&str; 6] = [
    "go to",
    "visit",
    "navigate to",
    "browse to",
    "take me to",
    "head to",
];

patterns! {
    SCHEME = r"(?i)^([a-z][a-z0-9+.-]*):\/\/";
    LABEL = r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$";
    TLD = r"^(?:[a-z]{2,24}|xn--[a-z0-9-]{2,59})$";
    ENDING_MARKS = r"[\s?!.,;:]+$";
    // "open the website bbc.co.uk", "go to the page example.org".
    DESCRIPTOR = r"^(?:(?:the|a)\s+)?(?:web\s?site|site|web\s?page|page|url|link|address)\s+";
    EXPLICIT_SCHEME = r"^https?:\/\/";
}

pub struct Website {
    pub url: String,
    pub host: String,
}

/// An http(s) URL without credentials, as `parseSafeExternalUrl` reads one: its `href` and host.
fn parse_safe_external_url(input: &str) -> Option<(String, String)> {
    let trimmed = js_trim(input);
    if trimmed.is_empty()
        || trimmed.encode_utf16().count() > MAX_URL_LENGTH
        || trimmed.chars().any(|c| c.is_ascii_control())
    {
        return None;
    }
    // The app leaves a "^" of a path as it is; the `url` crate would encode it. A noncharacter stands for it, which no
    // host may hold.
    let url = Url::parse(&trimmed.replace('^', "\u{fdd0}")).ok()?;
    let safe = matches!(url.scheme(), "http" | "https")
        && url.host_str().is_some_and(|host| !host.is_empty())
        && url.username().is_empty()
        && url.password().is_none_or(str::is_empty);
    let host = url.host_str()?.to_string();
    safe.then(|| (url.as_str().replace("%EF%B7%90", "^"), host))
}

/// Two or more valid labels and a letters-only (or punycode) top-level domain that is no file extension.
fn is_valid_domain(host: &str) -> bool {
    if host.is_empty() || host.len() > MAX_HOST_LENGTH {
        return false;
    }
    let labels: Vec<&str> = host.split('.').collect();
    if labels.len() < 2 || !labels.iter().all(|label| js::test(&LABEL, label)) {
        return false;
    }
    let tld = labels.last().copied().unwrap_or_default();
    js::test(&TLD, tld) && !FILE_LIKE_SUFFIXES.contains(&tld)
}

/// "github.com" or "https://news.ycombinator.com" as a website; `https://` is added when missing.
pub fn parse_website(token: &str) -> Option<Website> {
    if token.is_empty() || token.chars().any(js::is_space) {
        return None;
    }
    let scheme = js::captures(&SCHEME, token).and_then(|found| found[1]);
    if scheme.is_some_and(|scheme| !matches!(scheme.to_lowercase().as_str(), "http" | "https")) {
        return None;
    }
    let (url, host) = match scheme {
        Some(_) => parse_safe_external_url(token)?,
        None => parse_safe_external_url(&format!("https://{token}"))?,
    };
    is_valid_domain(&host).then_some(Website { url, host })
}

/// `token` as the original text wrote it, to keep the case of paths and queries.
fn restore_case(raw: &str, token: &str) -> String {
    let wanted = token.to_lowercase();
    raw.split(js::is_space)
        .filter(|part| !part.is_empty())
        .rev()
        .map(|part| js::replace_first(&ENDING_MARKS, part, ""))
        .find(|part| part.to_lowercase() == wanted)
        .unwrap_or_else(|| token.to_string())
}

pub fn open_website(input: &Input, _context: &Context) -> Option<Found> {
    let verb = match_leading_verb(&input.text, &WEB_VERBS);
    // "go to youtube" names a well-known site as "open youtube" does; "go to sleep" names none.
    if let Some(verb) = &verb
        && GOING.contains(&verb.verb)
        && let Some(site) = known_site(&verb.rest)
    {
        let host = Url::parse(&site.url).ok()?.host_str()?.to_string();
        return Some(Found {
            score: if verb.exact { 0.94 } else { 0.85 },
            slots: json!({ "url": site.url, "host": host }),
        });
    }
    // A lone address ("github.com") is opened too, but with less certainty.
    let token = match &verb {
        None => input.text.clone(),
        Some(verb) => js::replace_first(&DESCRIPTOR, &verb.rest, ""),
    };
    if token.contains(' ') {
        return None;
    }
    // Paths and queries are case-sensitive: the address is taken from the original text.
    let website = parse_website(&restore_case(&input.raw, &token))?;
    let explicit = js::test(&EXPLICIT_SCHEME, &token);
    let score = match &verb {
        None if explicit => 0.9,
        None => 0.72,
        Some(verb) if !verb.exact => 0.85,
        Some(_) if explicit => 0.98,
        Some(_) => 0.96,
    };
    Some(Found {
        score,
        slots: json!({ "url": website.url, "host": website.host }),
    })
}
