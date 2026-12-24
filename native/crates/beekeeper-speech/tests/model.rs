use std::fs::{self, File};
use std::path::{Path, PathBuf};

use beekeeper_core::wake_model::{WAKE_MODEL, WakeModel};
use beekeeper_speech::model::{ModelError, unpacked};
use flate2::Compression;
use flate2::write::GzEncoder;
use sha2::{Digest, Sha256};

/// A small archive shaped like the model's, and its checksum.
fn archive(dir: &Path) -> (PathBuf, String) {
    let path = dir.join("model.tar.gz");
    let mut tar = tar::Builder::new(GzEncoder::new(
        File::create(&path).unwrap(),
        Compression::fast(),
    ));
    let mut header = tar::Header::new_gnu();
    header.set_size(5);
    header.set_mode(0o644);
    header.set_cksum();
    tar.append_data(&mut header, "vosk-x/am/final.mdl", &b"model"[..])
        .unwrap();
    tar.into_inner().unwrap().finish().unwrap();
    let sum = Sha256::digest(fs::read(&path).unwrap());
    (path, sum.iter().map(|b| format!("{b:02x}")).collect())
}

#[test]
fn unpacks_the_pinned_archive_once() {
    let dir = std::env::temp_dir().join(format!("bk-model-{}", std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    let (path, sha256) = archive(&dir);
    let model = WakeModel {
        file_name: "model.tar.gz".into(),
        archive_root: "vosk-x".into(),
        sha256,
    };
    let into = dir.join("models");

    let wrong = WakeModel {
        sha256: "0".repeat(64),
        ..model.clone()
    };
    assert!(matches!(
        unpacked(&wrong, &path, &into),
        Err(ModelError::Changed(_))
    ));
    let folder = unpacked(&model, &path, &into).unwrap();
    assert_eq!(fs::read(folder.join("am/final.mdl")).unwrap(), b"model");
    assert!(!into.join("vosk-x.partial").exists());
    fs::remove_file(&path).unwrap();
    assert_eq!(unpacked(&model, &path, &into).unwrap(), folder);
    assert!(matches!(
        unpacked(&model, &path, &dir.join("elsewhere")),
        Err(ModelError::Missing(_))
    ));
    fs::remove_dir_all(&dir).unwrap();
    assert!(WAKE_MODEL.file_name.ends_with(".tar.gz"));
}
