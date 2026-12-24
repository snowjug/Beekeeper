//! Open and close apps, websites, web and YouTube searches (`src/main/commands/apps-web`), with guards: the matchers of
//! the commands that take some of the same words, until those have their own ports.

pub(crate) mod apps;
mod domain;
mod guards;
pub(crate) mod js;
mod search;

pub(crate) use guards::follows_list;
pub use search::{Split, asks_how, split_step};

use super::Matcher;

pub const MATCHERS: &[(&str, Matcher)] = &[
    ("open-app", apps::open_app),
    ("close-app", apps::close_app),
    ("web-search", search::web_search),
    ("youtube", search::youtube),
    ("open-website", domain::open_website),
    // Guards: each is the whole `match` of its command, to be dropped when that command is ported.
    ("define", guards::define),
    ("power", guards::power),
    ("settings-and-help", guards::settings_and_help),
    ("dictate", guards::dictate),
    ("search-files", guards::search_files),
    ("clipboard-history", guards::clipboard_history),
    ("workspace", guards::workspace),
    ("focus", guards::focus),
    ("search-everything", guards::search_everything),
    ("summarize-document", guards::summarize_document),
    ("find-duplicates", guards::find_duplicates),
];

#[cfg(test)]
mod tests {
    use chrono::Utc;
    use serde_json::{Value, json};

    use crate::commands::{Context, Turn, parse};

    const NOW: i64 = 1_781_519_400_000;

    fn read(text: &str, turns: &[Turn]) -> Value {
        let context = Context {
            now: NOW,
            zone: &Utc,
            heard: false,
            turns,
        };
        parse(text, &context).map_or(Value::Null, |intent| json!([intent.id, intent.slots]))
    }

    fn turn(command: &str, context: Value, age: i64) -> Turn {
        Turn {
            command_id: Some(command.to_string()),
            context,
            at: NOW - age,
            ..Turn::default()
        }
    }

    #[test]
    fn an_app_offered_by_the_last_question_is_picked() {
        let offered = json!({ "query": "note", "keys": ["notepad", "the clock", "clock"] });
        let asked = json!({ "chooseFrom": offered });
        let handed_on = json!({ "chooseFrom": offered, "handedOnBy": "workspace" });
        let picked = json!(["open-app", { "query": "clock", "from": "note", "pick": "the clock" }]);
        for last in [
            turn("open-app", asked.clone(), 60_000),
            turn("workspace", handed_on, 60_000),
        ] {
            assert_eq!(read("open the clock", &[last]), picked);
        }
        let plain = json!(["open-app", { "query": "notepad" }]);
        for last in [
            turn("open-app", asked.clone(), 600_001),
            turn("workspace", asked, 0),
        ] {
            assert_eq!(read("open notepad", &[last]), plain);
        }
    }

    #[test]
    fn a_guard_answers_the_last_turn() {
        assert_eq!(
            read(
                "copy number 2",
                &[turn("clipboard-history", Value::Null, 60_000)]
            ),
            json!(["clipboard-history", { "action": "recopy", "number": 2 }])
        );
        let found = json!([{ "path": "a.txt", "kind": "file" }]);
        let listed = turn("search-files", json!({ "found": found }), 60_000);
        assert_eq!(
            read("summarize it", &[listed]),
            json!(["summarize-document", { "kind": "number", "number": 1, "listed": found }])
        );
    }

    #[test]
    fn a_caret_in_a_path_stays() {
        assert_eq!(
            read("open example.com/a^b", &[]),
            json!(["open-website", { "url": "https://example.com/a^b", "host": "example.com" }])
        );
    }
}
