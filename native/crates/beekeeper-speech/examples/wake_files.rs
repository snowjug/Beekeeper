//! Runs the wake listener over recordings (16-bit mono WAV), 100 ms at a time as the app hears the microphone, and says
//! which ones woke it: one line per file, "1" or "0", a tab and the path.
//!
//! usage: cargo run --release --example wake_files -- <libvosk> <model folder> [phrase] < list-of-files

use std::io::BufRead;
use std::path::PathBuf;

use beekeeper_core::listener::WakeListener;
use beekeeper_speech::vosk::Vosk;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let library = PathBuf::from(args.next().ok_or("where is libvosk?")?);
    let folder = PathBuf::from(args.next().ok_or("where is the model?")?);
    let phrase = args.next().unwrap_or_default();
    let model = Vosk::load(&library)?.model(&folder)?;
    for file in std::io::stdin().lock().lines() {
        let file = file?;
        let mut reader = hound::WavReader::open(&file)?;
        let spec = reader.spec();
        if (spec.channels, spec.bits_per_sample) != (1, 16) {
            return Err(format!("{file}: not 16-bit mono").into());
        }
        let samples = reader
            .samples::<i16>()
            .map(|s| s.map(|s| f32::from(s) / 32768.0))
            .collect::<Result<Vec<_>, _>>()?;
        let rate = spec.sample_rate;
        let mut listener = WakeListener::new(&model, &phrase).ok_or("not a wake phrase")?;
        // A tail of silence closes the speech gate, so that the last utterance ends.
        let tail = vec![0.0; 2 * rate as usize];
        let chunk = rate as usize / 10;
        let mut woke = false;
        for (at, part) in samples.chunks(chunk).chain(tail.chunks(chunk)).enumerate() {
            woke |= listener.push(part, rate, at as u64 * 100)?;
        }
        println!("{}\t{file}", u8::from(woke));
    }
    Ok(())
}
