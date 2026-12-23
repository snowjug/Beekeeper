//! Which programs Beekeeper never scrolls (`isOffLimits` in `src/shared/guardian/policy.ts`): the built-in list (password
//! managers, shells, the registry editor) and the user's rules that say "never".

use serde_json::Value;

use crate::apps::normalize_app_name;
use crate::processes::is_blocked;
use crate::text::as_matched;

/// "C:\Program Files\Notepad\Notepad.EXE" -> "notepad".
fn program(value: &str) -> String {
    let base = value.trim().rsplit(['\\', '/']).next().unwrap_or_default();
    let base = base.to_lowercase();
    base.strip_suffix(".exe").unwrap_or(&base).to_string()
}

/// A title, or the words of a rule, as they are matched: nothing unseen, no look-alike forms, lower case.
fn words(text: &str) -> String {
    as_matched(text).to_lowercase()
}

/// Whether the window of `app` with `title` is one that is never touched. A rule with words of a title that cannot be
/// read, or not in full (`title_cut`), holds: it only makes things stricter.
pub fn off_limits(settings: &Value, app: &str, title: &str, title_cut: bool) -> bool {
    let name = program(app);
    if is_blocked(&name) {
        return true;
    }
    let title = words(title);
    let rules = settings["guardian"]["appRules"].as_array();
    rules.into_iter().flatten().any(|rule| {
        if rule["access"] != "never" {
            return false;
        }
        let ruled = rule["app"].as_str().unwrap_or_default();
        let named = program(ruled) == name
            // "Google Chrome" holds for "chrome", and File Explorer draws the Control Panel.
            || crate::apps::programs_of(ruled).iter().any(|other| program(other) == name)
            || (name == "explorer" && normalize_app_name(ruled).starts_with("control"));
        let wanted = words(rule["title"].as_str().unwrap_or_default());
        named && (wanted.is_empty() || title.is_empty() || title_cut || title.contains(&wanted))
    })
}
