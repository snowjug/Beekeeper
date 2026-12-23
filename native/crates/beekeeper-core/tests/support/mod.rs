//! A small seeded generator for randomised tests (no dependency). A failing case prints its seed.

#![allow(dead_code)]

pub struct Random(u64);

impl Random {
    pub fn new(seed: u64) -> Self {
        Random(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1)
    }

    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }

    pub fn between(&mut self, low: usize, high: usize) -> usize {
        low + (self.next() % (high - low + 1) as u64) as usize
    }

    pub fn chance(&mut self, odds: f64) -> bool {
        (self.next() % 1_000_000) as f64 / 1_000_000.0 < odds
    }

    pub fn pick<'a, T>(&mut self, items: &'a [T]) -> &'a T {
        &items[self.between(0, items.len() - 1)]
    }

    /// Text of letters, blanks, signs, hidden and non-Latin characters.
    pub fn text(&mut self, low: usize, high: usize) -> String {
        let alphabet: Vec<char> = "abcxyz ABC 123.,'-!\"[unk]\t\n\u{200b}\u{202e}é🐝пİı’‐"
            .chars()
            .collect();
        (0..self.between(low, high))
            .map(|_| *self.pick(&alphabet))
            .collect()
    }
}

pub fn property(runs: u64, mut check: impl FnMut(&mut Random)) {
    for seed in 0..runs {
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            check(&mut Random::new(seed))
        }));
        if let Err(cause) = result {
            eprintln!("property failed with seed {seed}");
            std::panic::resume_unwind(cause);
        }
    }
}
