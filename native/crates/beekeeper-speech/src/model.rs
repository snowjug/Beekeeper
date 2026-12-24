//! The wake word's speech model: the archive that the Electron app downloaded, checked against its pinned checksum and
//! unpacked once into this app's own data.

use std::fmt;
use std::fs::{self, File};
use std::io::{self, BufReader};
use std::path::{Path, PathBuf};

use beekeeper_core::wake_model::WakeModel;
use flate2::read::GzDecoder;
use sha2::{Digest, Sha256};

#[derive(Debug)]
pub enum ModelError {
    /// There is no archive: the Electron app has not downloaded the model.
    Missing(PathBuf),
    /// The archive is not the one that was pinned.
    Changed(PathBuf),
    Io(io::Error),
}

impl fmt::Display for ModelError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ModelError::Missing(path) => write!(f, "no speech model at {}", path.display()),
            ModelError::Changed(path) => write!(f, "{} is not the pinned model", path.display()),
            ModelError::Io(error) => write!(f, "the speech model could not be unpacked: {error}"),
        }
    }
}

impl std::error::Error for ModelError {}

impl From<io::Error> for ModelError {
    fn from(error: io::Error) -> Self {
        ModelError::Io(error)
    }
}

fn sha256_of(path: &Path) -> io::Result<String> {
    let mut hasher = Sha256::new();
    io::copy(&mut File::open(path)?, &mut hasher)?;
    Ok(hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect())
}

/// The folder of the model, unpacked from `archive` into `into` unless it is there already.
pub fn unpacked(model: &WakeModel, archive: &Path, into: &Path) -> Result<PathBuf, ModelError> {
    let folder = into.join(&model.archive_root);
    if folder.is_dir() {
        return Ok(folder);
    }
    if !archive.is_file() {
        return Err(ModelError::Missing(archive.to_path_buf()));
    }
    if sha256_of(archive)? != model.sha256 {
        return Err(ModelError::Changed(archive.to_path_buf()));
    }
    // Unpacked beside its place and moved there when whole, so that half a model is never taken for one.
    let partial = into.join(format!("{}.partial", model.archive_root));
    if partial.exists() {
        fs::remove_dir_all(&partial)?;
    }
    fs::create_dir_all(&partial)?;
    tar::Archive::new(GzDecoder::new(BufReader::new(File::open(archive)?))).unpack(&partial)?;
    fs::rename(partial.join(&model.archive_root), &folder)?;
    fs::remove_dir_all(&partial)?;
    Ok(folder)
}
