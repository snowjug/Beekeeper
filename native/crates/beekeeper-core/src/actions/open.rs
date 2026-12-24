//! Opening apps (`commands/apps-web/open-app.ts`): the app that is clearly meant is opened, a name that no app has may
//! be a website, and between a few close ones the user is asked.

use serde_json::{Value, json};

use super::{Outcome, Run};
use crate::apps::{AppMatch, Decision, InstalledApp, Site, decide_launch, rank_apps};
use crate::commands::web::apps::{is_browser_request, offer_of};

/// How many apps are looked for: what decides is the best and the runner-up, and a few more are offered.
const LOOKUP: usize = 5;

pub(super) fn open_app(slots: &Value, run: &Run) -> Outcome {
    let query = slots["query"].as_str().unwrap_or_default();
    // A button of the last question opens what it names, whatever its name is, an app called "Browser" too.
    if let Some(pick) = slots["pick"].as_str() {
        return chosen(pick, run);
    }
    if is_browser_request(query) {
        return unknown_browser(run);
    }
    let (matches, failed) = match run.platform.installed_apps() {
        // An app that could not be listed is not called absent.
        Ok(apps) => (
            rank_apps(query, &apps, LOOKUP),
            run.platform.apps_unlisted(),
        ),
        Err(error) => (Vec::new(), Some(error)),
    };
    match decide_launch(query, &matches) {
        Decision::Launch(found) => launch(&found.app, run),
        Decision::Site(site) => open_site(site, run),
        Decision::Choose(choices) => which(query, choices, run),
        Decision::Nothing => match failed {
            Some(error) => run.failure("look through your apps", &error),
            None => not_found(query, run),
        },
    }
}

fn launch(app: &InstalledApp, run: &Run) -> Outcome {
    // Looking through the apps takes a while.
    if let Some(refused) = run.refused_now() {
        return refused;
    }
    if let Err(error) = run.platform.launch_app(app) {
        return run.failure(&format!("open {}", app.name), &error);
    }
    let title = format!("Opening {}", app.name);
    let card = run.status("success", "app", &title, None);
    run.reply(card, format!("{title}."), 1500)
}

fn open_site(site: &Site, run: &Run) -> Outcome {
    if let Some(refused) = run.refused_now() {
        return refused;
    }
    if !run.platform.open_url(&site.url) {
        return run.browser_failure();
    }
    let title = format!("Opening {}", site.title);
    let card = run.card(
        "status",
        json!({
            "tone": "success",
            "icon": "web",
            "title": title,
            "detail": site.url,
            "openUrl": site.url,
        }),
    );
    run.reply(card, format!("{title}."), 1500)
}

/// A question with a button for each app; the answer to it is picked from what was offered.
fn which(query: &str, choices: &[AppMatch], run: &Run) -> Outcome {
    let (title, how_many) = match choices {
        [only] => (format!("Did you mean {}?", only.app.name), "one app"),
        _ => ("Which one did you mean?".to_string(), "a few apps"),
    };
    let actions: Vec<Value> = choices
        .iter()
        .map(|m| {
            json!({
                "type": "command",
                "label": format!("Open {}", m.app.name),
                "text": format!("open {}", m.app.key),
            })
        })
        .collect();
    let card = run.card(
        "status",
        json!({
            "tone": "warning",
            "icon": "app",
            "title": title,
            "detail": format!("\"{query}\" is close to {how_many} on this PC."),
            "actions": actions,
        }),
    );
    let apps: Vec<&InstalledApp> = choices.iter().map(|m| &m.app).collect();
    let keys: Vec<&str> = apps.iter().map(|app| app.key.as_str()).collect();
    Outcome {
        cards: vec![card],
        speech: Some(title),
        pin: true,
        context: Some(json!({ "chooseFrom": { "query": query, "keys": keys, "apps": apps } })),
        ..Outcome::default()
    }
}

/// The app that a button of a question named, among those that it offered, and no other.
fn chosen(pick: &str, run: &Run) -> Outcome {
    let offered: Vec<InstalledApp> = offer_of(pick, run.context)
        .and_then(|turn| turn.context.get("chooseFrom"))
        .and_then(|offered| serde_json::from_value(offered["apps"].clone()).ok())
        .unwrap_or_default();
    let named: Vec<&InstalledApp> = offered.iter().filter(|app| app.key == pick).collect();
    if let [only] = named.as_slice() {
        return launch(only, run);
    }
    let (title, detail) = if named.is_empty() {
        return expired_choice(run);
    } else {
        (
            "More than one app has that name",
            "Nothing was opened. Open it from the Start menu.",
        )
    };
    Outcome {
        cards: vec![run.status("warning", "app", title, Some(detail))],
        speech: Some(format!("{title}.")),
        ..Outcome::default()
    }
}

/// A button whose question is gone: nothing is opened, and its words are not searched.
pub(super) fn expired_choice(run: &Run) -> Outcome {
    let title = "I can't find that app any more";
    let detail = "Nothing was opened. Say what you want opened again.";
    Outcome {
        cards: vec![run.status("warning", "app", title, Some(detail))],
        speech: Some(format!("{title}.")),
        ..Outcome::default()
    }
}

fn not_found(query: &str, run: &Run) -> Outcome {
    let card = run.card(
        "status",
        json!({
            "tone": "warning",
            "icon": "app",
            "title": format!("I couldn't find \"{query}\""),
            "detail": "No app of that name is installed.",
            "actions": [{ "type": "command", "label": "Search the web", "text": format!("search for {query}") }],
        }),
    );
    Outcome {
        cards: vec![card],
        speech: Some(format!("I couldn't find {query}.")),
        ..Outcome::default()
    }
}

/// "open my browser": which one that is, is not known here, so nothing opens unless the button is pressed.
fn unknown_browser(run: &Run) -> Outcome {
    let card = run.card(
        "status",
        json!({
            "tone": "warning",
            "icon": "web",
            "title": "I don't know your browser",
            "detail": "The button opens your default browser on bing.com.",
            "actions": [{ "type": "url", "label": "Open default browser", "url": "https://www.bing.com/" }],
        }),
    );
    Outcome {
        cards: vec![card],
        speech: Some("I don't know your browser yet.".into()),
        pin: true,
        ..Outcome::default()
    }
}
