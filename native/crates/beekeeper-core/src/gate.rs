//! The energy gate in front of the recogniser, a port of `SpeechGate` (src/renderer/worker/wake.ts): audio goes on only
//! while someone is, or just was, speaking, so that listening costs next to nothing in a quiet room.

use std::collections::VecDeque;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct GateOptions {
    /// Audio still goes on this long after speech stopped, so that the recogniser can finish the phrase.
    pub hangover_ms: f64,
    /// Audio from just before speech started, which goes on first.
    pub pre_roll_ms: f64,
    pub min_threshold: f64,
    /// Speech must be this many times louder than the noise floor.
    pub margin: f64,
}

impl Default for GateOptions {
    fn default() -> Self {
        GateOptions {
            hangover_ms: 1000.0,
            pre_roll_ms: 500.0,
            min_threshold: 0.012,
            margin: 3.2,
        }
    }
}

#[derive(Debug)]
pub struct SpeechGate {
    options: GateOptions,
    floor: f64,
    open: bool,
    hang_ms: f64,
    /// Quiet chunks kept for the pre-roll, with their length in milliseconds.
    pre_roll: VecDeque<(Vec<f32>, f64)>,
    pre_roll_ms: f64,
}

fn rms(samples: &[f32]) -> f64 {
    let sum: f64 = samples.iter().map(|&s| f64::from(s) * f64::from(s)).sum();
    (sum / samples.len().max(1) as f64).sqrt()
}

impl SpeechGate {
    pub fn new(options: GateOptions) -> Self {
        SpeechGate {
            options,
            floor: 0.004,
            open: false,
            hang_ms: 0.0,
            pre_roll: VecDeque::new(),
            pre_roll_ms: 0.0,
        }
    }

    pub fn is_open(&self) -> bool {
        self.open
    }

    /// The chunks to give the recogniser for this chunk of audio: none while it is quiet.
    pub fn push(&mut self, samples: &[f32], sample_rate: u32) -> Vec<Vec<f32>> {
        let ms = samples.len() as f64 * 1000.0 / f64::from(sample_rate);
        let level = rms(samples);
        self.floor = if level < self.floor {
            level
        } else {
            self.floor + (level - self.floor) * 0.002
        };
        if level
            > self
                .options
                .min_threshold
                .max(self.floor * self.options.margin)
        {
            let mut out: Vec<Vec<f32>> = self.pre_roll.drain(..).map(|(chunk, _)| chunk).collect();
            out.push(samples.to_vec());
            self.pre_roll_ms = 0.0;
            self.open = true;
            self.hang_ms = self.options.hangover_ms;
            return out;
        }
        if self.open {
            self.hang_ms -= ms;
            if self.hang_ms <= 0.0 {
                self.open = false;
            }
            return vec![samples.to_vec()];
        }
        self.pre_roll.push_back((samples.to_vec(), ms));
        self.pre_roll_ms += ms;
        while self.pre_roll_ms > self.options.pre_roll_ms && self.pre_roll.len() > 1 {
            if let Some((_, dropped)) = self.pre_roll.pop_front() {
                self.pre_roll_ms -= dropped;
            }
        }
        Vec::new()
    }

    /// Forgets everything but the noise floor of the room.
    pub fn reset(&mut self) {
        self.open = false;
        self.hang_ms = 0.0;
        self.pre_roll.clear();
        self.pre_roll_ms = 0.0;
    }
}

impl Default for SpeechGate {
    fn default() -> Self {
        SpeechGate::new(GateOptions::default())
    }
}
