//! Pictures of the screen: made into PNG files and kept in Pictures/Beekeeper.

use std::fs::{self, OpenOptions};
use std::io::{ErrorKind as IoKind, Write};
use std::path::{Component, Path, PathBuf};

use beekeeper_core::actions::{ErrorKind, Picture, SystemError};

/// Names that are tried for one picture ("… (2).png").
const NAME_ATTEMPTS: u32 = 50;

pub(crate) fn failed(message: &str) -> SystemError {
    SystemError::new(ErrorKind::Failed, message)
}

pub(crate) fn not_captured() -> SystemError {
    failed("Could not capture the screen.")
}

/// A picture of rows of four bytes a pixel, blue first, as Windows and X11 give them.
pub fn from_bgrx(width: u32, height: u32, pixels: &[u8]) -> Result<Picture, SystemError> {
    let count = u64::from(width) * u64::from(height);
    if count == 0 || pixels.len() as u64 != count * 4 {
        return Err(not_captured());
    }
    let rgb: Vec<u8> = pixels
        .as_chunks::<4>()
        .0
        .iter()
        .flat_map(|pixel| [pixel[2], pixel[1], pixel[0]])
        .collect();
    let mut png = Vec::new();
    let mut encoder = png::Encoder::new(&mut png, width, height);
    encoder.set_color(png::ColorType::Rgb);
    encoder.set_depth(png::BitDepth::Eight);
    encoder
        .write_header()
        .and_then(|mut writer| writer.write_image_data(&rgb))
        .map_err(|_| not_captured())?;
    Ok(Picture {
        png,
        width,
        height,
        shows: None,
        asked: 0,
    })
}

/// The width and height that a PNG's header says.
pub fn png_size(png: &[u8]) -> Option<(u32, u32)> {
    let header = png.strip_prefix(b"\x89PNG\r\n\x1a\n")?;
    if header.get(4..8)? != b"IHDR" {
        return None;
    }
    let number = |at: usize| Some(u32::from_be_bytes(header.get(at..at + 4)?.try_into().ok()?));
    Some((number(8)?, number(12)?))
}

/// Writes `png` to a new file "`stem`.png" in `folder`, with a number after the name when it is taken. A file that is
/// there is never written over, and no half of a picture is left.
pub fn save(folder: &Path, stem: &str, png: &[u8]) -> Result<PathBuf, SystemError> {
    fs::create_dir_all(folder)
        .map_err(|_| failed("Could not make the Pictures/Beekeeper folder."))?;
    for attempt in 1..=NAME_ATTEMPTS {
        let name = if attempt == 1 {
            format!("{stem}.png")
        } else {
            format!("{stem} ({attempt}).png")
        };
        let path = folder.join(name);
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Err(error) if error.kind() == IoKind::AlreadyExists => continue,
            Err(_) => break,
            Ok(mut file) => {
                if file.write_all(png).and_then(|()| file.sync_all()).is_ok() {
                    return Ok(path);
                }
                drop(file);
                let _ = fs::remove_file(&path);
                break;
            }
        }
    }
    Err(failed("Could not save the screenshot."))
}

/// The pixels of a PNG of a screen, four bytes each, as the clipboard takes them.
pub fn rgba(png: &[u8]) -> Option<(usize, usize, Vec<u8>)> {
    let mut decoder = png::Decoder::new(std::io::Cursor::new(png));
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder.read_info().ok()?;
    let mut data = vec![0; reader.output_buffer_size()?];
    let frame = reader.next_frame(&mut data).ok()?;
    data.truncate(frame.buffer_size());
    let data = match frame.color_type {
        png::ColorType::Rgba => data,
        png::ColorType::Rgb => data
            .as_chunks::<3>()
            .0
            .iter()
            .flat_map(|pixel| [pixel[0], pixel[1], pixel[2], 255])
            .collect(),
        _ => return None,
    };
    Some((
        usize::try_from(frame.width).ok()?,
        usize::try_from(frame.height).ok()?,
        data,
    ))
}

/// Replaces the content of a file of `folder` by `png`, never leaving half of it.
pub fn overwrite(folder: &Path, path: &Path, png: &[u8]) -> Result<(), SystemError> {
    let not_saved = || failed("Could not save the screenshot.");
    if !inside(folder, path) {
        return Err(not_saved());
    }
    let temporary = path.with_extension(format!("{}.tmp", std::process::id()));
    let written = fs::write(&temporary, png).and_then(|()| fs::rename(&temporary, path));
    if written.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    written.map_err(|_| not_saved())
}

/// Whether `path` is a file inside `folder`, links followed. What is not written under `folder` is refused before the
/// disk is looked at: only resolving `\\host\share` already signs in to that host.
pub fn inside(folder: &Path, path: &Path) -> bool {
    if !path.starts_with(folder) || path.components().any(|part| part == Component::ParentDir) {
        return false;
    }
    let (Ok(folder), Ok(path)) = (fs::canonicalize(folder), fs::canonicalize(path)) else {
        return false;
    };
    path != folder && path.starts_with(folder) && path.is_file()
}
