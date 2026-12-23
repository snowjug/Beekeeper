//! Who may call and receive what, generated from `src/shared/ipc/channels.ts` (see `gen/`). The page is not trusted:
//! the bridge of the app asks here for every call and every event.

use std::collections::BTreeMap;
use std::sync::LazyLock;

use serde::Deserialize;

#[derive(Deserialize)]
struct Channels {
    invoke: BTreeMap<String, Vec<String>>,
    events: BTreeMap<String, Event>,
}

#[derive(Deserialize)]
struct Event {
    roles: Vec<String>,
    backlog: bool,
}

static CHANNELS: LazyLock<Channels> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../generated/channels.json"))
        .expect("generated/channels.json is written by gen/generate.mjs")
});

pub fn can_invoke(role: &str, channel: &str) -> bool {
    CHANNELS
        .invoke
        .get(channel)
        .is_some_and(|roles| roles.iter().any(|each| each == role))
}

pub fn can_receive(role: &str, channel: &str) -> bool {
    CHANNELS
        .events
        .get(channel)
        .is_some_and(|event| event.roles.iter().any(|each| each == role))
}

/// The events that a window of this role receives, each with whether it is kept while no one listens yet.
pub fn events_of(role: &str) -> Vec<(&'static str, bool)> {
    CHANNELS
        .events
        .iter()
        .filter(|(_, event)| event.roles.iter().any(|each| each == role))
        .map(|(channel, event)| (channel.as_str(), event.backlog))
        .collect()
}
