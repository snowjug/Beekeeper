//! Pictures of the screen as files: never written over, opened only from their own folder, with the right colours.

use std::fs;
use std::path::PathBuf;

use beekeeper_platform::screen::{from_bgrx, inside, overwrite, png_size, rgba, save};

fn folder(name: &str) -> PathBuf {
    let folder = std::env::temp_dir().join(format!("bk-screen-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).unwrap();
    folder
}

#[test]
fn a_picture_is_a_new_file_and_is_opened_only_from_its_folder() {
    let root = folder("save");
    let pictures = root.join("Beekeeper");
    let first = save(&pictures, "Screenshot", b"one").unwrap();
    let second = save(&pictures, "Screenshot", b"two").unwrap();
    assert_eq!(first, pictures.join("Screenshot.png"));
    assert_eq!(second, pictures.join("Screenshot (2).png"));
    assert_eq!(fs::read(&first).unwrap(), b"one");
    assert!(inside(&pictures, &first));
    let outside = root.join("secret.png");
    fs::write(&outside, b"x").unwrap();
    assert!(!inside(&pictures, &outside));
    assert!(!inside(&pictures, &pictures.join("..").join("secret.png")));
    assert!(!inside(&pictures, &pictures));
    // What is not written under the folder is refused unresolved, so that a UNC path is never opened.
    #[cfg(unix)]
    {
        let link = root.join("link.png");
        std::os::unix::fs::symlink(&first, &link).unwrap();
        assert!(!inside(&pictures, &link));
    }
    // Writing over a picture is for the pictures of the folder alone.
    overwrite(&pictures, &first, b"three").unwrap();
    assert_eq!(fs::read(&first).unwrap(), b"three");
    assert!(overwrite(&pictures, &outside, b"y").is_err());
    assert_eq!(fs::read(&outside).unwrap(), b"x");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn a_picture_has_the_colours_of_the_screen() {
    // One red and one blue pixel, blue first as the screen gives them.
    let picture = from_bgrx(2, 1, &[0, 0, 255, 0, 255, 0, 0, 0]).unwrap();
    assert_eq!(png_size(&picture.png), Some((2, 1)));
    let decoder = png::Decoder::new(std::io::Cursor::new(&picture.png));
    let mut reader = decoder.read_info().unwrap();
    let mut pixels = vec![0; reader.output_buffer_size().unwrap()];
    reader.next_frame(&mut pixels).unwrap();
    assert_eq!(pixels, [255, 0, 0, 0, 0, 255]);
    // The clipboard takes four bytes a pixel.
    let (width, height, pixels) = rgba(&picture.png).unwrap();
    assert_eq!((width, height), (2, 1));
    assert_eq!(pixels, [255, 0, 0, 255, 0, 0, 255, 255]);
    assert!(from_bgrx(2, 1, &[0; 4]).is_err());
}
