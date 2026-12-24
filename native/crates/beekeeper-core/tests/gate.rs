use beekeeper_core::gate::{GateOptions, SpeechGate};

const RATE: u32 = 16_000;

/// 100 ms of a square wave at this level.
fn chunk(level: f32) -> Vec<f32> {
    (0..RATE / 10)
        .map(|i| if i % 2 == 0 { level } else { -level })
        .collect()
}

fn options(hangover_ms: f64, pre_roll_ms: f64) -> GateOptions {
    GateOptions {
        hangover_ms,
        pre_roll_ms,
        ..GateOptions::default()
    }
}

#[test]
fn forwards_nothing_while_it_is_quiet() {
    let mut gate = SpeechGate::default();
    for _ in 0..30 {
        assert!(gate.push(&chunk(0.002), RATE).is_empty());
    }
    assert!(!gate.is_open());
}

#[test]
fn opens_on_speech_with_the_pre_roll_and_closes_after_the_hangover() {
    let mut gate = SpeechGate::new(options(300.0, 200.0));
    for _ in 0..10 {
        gate.push(&chunk(0.002), RATE);
    }
    // two quiet pre-roll chunks (200 ms) and the loud one
    assert_eq!(gate.push(&chunk(0.3), RATE).len(), 3);
    assert!(gate.is_open());
    assert_eq!(gate.push(&chunk(0.3), RATE).len(), 1);
    // silence still goes on during the 300 ms hangover, then stops
    for _ in 0..3 {
        assert_eq!(gate.push(&chunk(0.002), RATE).len(), 1);
    }
    assert!(!gate.is_open());
    assert!(gate.push(&chunk(0.002), RATE).is_empty());
}

#[test]
fn keeps_the_pre_roll_bounded_and_reset_forgets_it() {
    let mut gate = SpeechGate::new(options(100.0, 300.0));
    for _ in 0..50 {
        gate.push(&chunk(0.002), RATE);
    }
    assert!(gate.push(&chunk(0.4), RATE).len() <= 4);
    gate.reset();
    assert!(!gate.is_open());
    assert_eq!(gate.push(&chunk(0.4), RATE).len(), 1);
}

#[test]
fn steady_noise_of_a_room_does_not_hold_the_gate_open() {
    let mut gate = SpeechGate::default();
    for _ in 0..100 {
        gate.push(&chunk(0.02), RATE);
    }
    let late: usize = (0..20).map(|_| gate.push(&chunk(0.02), RATE).len()).sum();
    assert_eq!(late, 0);
    assert!(!gate.is_open());
}
