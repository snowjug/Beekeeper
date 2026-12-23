//! Which speech model the wake word uses: the one that the Electron app downloads (src/shared/model-manifest.json).

use std::sync::LazyLock;

use serde::Deserialize;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WakeModel {
    /// The archive's name in the app's models folder.
    pub file_name: String,
    /// The folder at the top of the archive.
    pub archive_root: String,
    pub sha256: String,
}

pub static WAKE_MODEL: LazyLock<WakeModel> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../generated/wake-model.json"))
        .expect("generated/wake-model.json is written by gen/generate.mjs")
});
