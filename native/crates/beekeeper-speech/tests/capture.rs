use beekeeper_speech::capture::Chunker;

#[test]
fn mixes_to_one_channel_and_hands_on_tenths_of_a_second() {
    let mut chunker = Chunker::new(1000, 2);
    let mut chunks = Vec::new();
    // 150 stereo frames in two parts: one chunk of 100, and 50 kept for the next.
    let frames: Vec<i16> = (0..150).flat_map(|_| [16384, 0]).collect();
    chunker.push(&frames[..40], &mut |c| chunks.push(c));
    chunker.push(&frames[40..], &mut |c| chunks.push(c));
    assert_eq!(chunks.len(), 1);
    assert_eq!(chunks[0].len(), 100);
    assert!(chunks[0].iter().all(|&s| (s - 0.25).abs() < 1e-4));
    chunker.push(&frames[..100], &mut |c| chunks.push(c));
    assert_eq!(chunks.len(), 2);
}
