//! The cases of `tests/unit/shared/wake/phrase.test.ts`, on the port.

mod support;

use beekeeper_core::wake::{
    COMMON_WORDS, DEFAULT_WAKE_PHRASE, DEFAULT_WAKE_PHRASE_SHOWN, MAX_PHRASE_LENGTH, PhraseProblem,
    RESERVED_WORDS, named_wake_phrase, normalize_phrase, phrase_matches, shown_wake_phrase,
    wake_aliases_of,
};
use support::{Random, property};

fn reason(text: &str) -> Option<PhraseProblem> {
    normalize_phrase(text).err()
}

#[test]
fn the_default_phrase_is_valid_and_only_it_has_an_alias() {
    let checked = normalize_phrase(DEFAULT_WAKE_PHRASE).unwrap();
    assert_eq!(checked.phrase, "hey beekeeper");
    assert_eq!(checked.words, ["hey", "beekeeper"]);
    assert_eq!(wake_aliases_of("hey beekeeper"), ["hey bee keeper"]);
    assert_eq!(wake_aliases_of("  HEY  Beekeeper "), ["hey bee keeper"]);
    assert!(wake_aliases_of("okay jarvis").is_empty());
}

#[test]
fn reads_a_phrase_however_it_is_written() {
    for (text, phrase) in [
        ("  Hey   BEEKEEPER  ", "hey beekeeper"),
        ("ｈｅｙ ｂｅｅｋｅｅｐｅｒ", "hey beekeeper"),
        ("hey bee\u{200b}keeper", "hey beekeeper"),
        ("hey\u{202e} \u{2066}beekeeper", "hey beekeeper"),
        ("İki ARI", "iki ari"),
        ("hey jarvis", "hey jarvis"),
        ("don’t panic beekeeper", "don't panic beekeeper"),
        ("don‘t panic beekeeper", "don't panic beekeeper"),
        ("don\u{2bc}t panic beekeeper", "don't panic beekeeper"),
        ("hey bee-keeper", "hey bee-keeper"),
        ("hey bee\u{2010}keeper", "hey bee-keeper"),
        ("hey bee\u{2011}keeper", "hey bee-keeper"),
        ("wake up beekeeper please", "wake up beekeeper please"),
        ("hey beekeeper\tnow", "hey beekeeper now"),
    ] {
        let checked =
            normalize_phrase(text).unwrap_or_else(|problem| panic!("{text:?}: {problem:?}"));
        assert_eq!(checked.phrase, phrase, "{text:?}");
        assert_eq!(checked.words.join(" "), phrase, "{text:?}");
    }
}

#[test]
fn refuses_and_accepts_with_the_same_reasons() {
    use PhraseProblem::*;
    for (text, expected) in [
        ("", Some(Empty)),
        ("   \t ", Some(Empty)),
        ("\u{200b}\u{200d}\u{2060}", Some(Empty)),
        ("beekeeper", Some(TooShort)),
        ("hey", Some(TooShort)),
        ("hey b", Some(TooShort)),
        ("hey beekeeper please wake up", Some(TooLong)),
        ("hey beekeeper2", Some(NotLetters)),
        ("hey 123", Some(NotLetters)),
        ("hey bee_keeper", Some(NotLetters)),
        ("hey beekeeper!", Some(NotLetters)),
        ("hey, beekeeper", Some(NotLetters)),
        ("hey 'beekeeper", Some(NotLetters)),
        ("hey beekeeper-", Some(NotLetters)),
        ("hey bee--keeper", Some(NotLetters)),
        ("hey pčela", Some(NotLetters)),
        ("hey пчела", Some(NotLetters)),
        ("hey 🐝 jarvis", Some(NotLetters)),
        ("ok computer", Some(TooCommon)),
        ("hey you", Some(TooCommon)),
        ("yes please", Some(TooCommon)),
        ("hello there", Some(TooCommon)),
        ("Okay, so", Some(NotLetters)),
        ("stop beekeeper", Some(Reserved)),
        ("hey CANCEL beekeeper", Some(Reserved)),
        ("non-stop jarvis", Some(Reserved)),
        ("stop now", Some(Reserved)),
        ("stopwatch beekeeper", None),
        ("cancelled beekeeper", None),
        ("hey beekeeper wake", None),
        ("hey beekeeper wake jarvis", None),
        ("hi nova", None),
        ("hey bee", None),
        ("hey computer jarvis", None),
        ("hey computer", Some(TooCommon)),
        ("hey n", Some(TooShort)),
        ("jarvis", Some(TooShort)),
        ("hey beekeeper wake jarvis nova", Some(TooLong)),
        ("hey 5 beekeeper please wake up", Some(NotLetters)),
        ("stop it", Some(Reserved)),
    ] {
        assert_eq!(reason(text), expected, "{text:?}");
    }
}

#[test]
fn counts_letters_and_length_as_the_app_does() {
    let z = |n: usize| "z".repeat(n);
    assert_eq!(reason(&format!("hey {}", z(20))), None);
    assert_eq!(
        reason(&format!("hey {}", z(21))),
        Some(PhraseProblem::TooLong)
    );
    assert_eq!(reason(&format!("hey {}-{}", z(10), z(10))), None);
    assert_eq!(
        reason(&format!("hey {}-{}", z(10), z(11))),
        Some(PhraseProblem::TooLong)
    );
    assert_eq!(
        reason(&format!("hey {}'{}", z(10), z(11))),
        Some(PhraseProblem::TooLong)
    );
    let longest = vec![z(20); 4].join(" ");
    assert!(longest.len() > MAX_PHRASE_LENGTH);
    assert_eq!(reason(&longest), Some(PhraseProblem::TooLong));
    let fits = vec![z(19); 4].join(" ");
    assert!(fits.len() <= MAX_PHRASE_LENGTH);
    assert_eq!(reason(&fits), None);
}

#[test]
fn never_lets_the_emergency_words_be_part_of_a_phrase() {
    for word in COMMON_WORDS {
        assert!(
            !word.is_empty() && word.bytes().all(|b| b.is_ascii_lowercase()),
            "{word}"
        );
    }
    assert_eq!(RESERVED_WORDS, ["stop", "cancel"]);
    for word in RESERVED_WORDS {
        for text in [
            format!("{word} beekeeper"),
            format!("hey {word}"),
            format!("hey {} beekeeper", word.to_uppercase()),
            format!("hey non-{word}"),
            format!("hey {word}\u{200b} beekeeper"),
        ] {
            assert_eq!(reason(&text), Some(PhraseProblem::Reserved), "{text:?}");
        }
    }
}

const PHRASE: &str = "hey beekeeper";
const ALIASES: &[&str] = &["hey bee keeper"];

fn is_wake(text: &str) -> bool {
    phrase_matches(text, true, PHRASE, ALIASES)
}

#[test]
fn what_is_heard_that_is_the_phrase() {
    for text in [
        "hey beekeeper",
        "Hey Beekeeper",
        "um hey beekeeper please",
        "hey beekeeper what time is it",
        "ok then hey beekeeper",
        "hey, beekeeper!",
        "hey bee keeper",
        "uh hey bee keeper what time is it",
        "hey  \t beekeeper",
        "ｈｅｙ ｂｅｅｋｅｅｐｅｒ",
        "hey bee\u{200b}keeper",
        "[unk] hey beekeeper [unk]",
        "hey beekeeper hey beekeeper",
    ] {
        assert!(is_wake(text), "{text:?}");
        assert!(
            !phrase_matches(text, false, PHRASE, ALIASES),
            "partial {text:?}"
        );
    }
}

#[test]
fn what_is_heard_that_is_not_the_phrase() {
    for text in [
        "hey beekeepers",
        "they beekeeper",
        "hey beekeeper's",
        "hey beekeeperx",
        "xhey beekeeper",
        "heybeekeeper",
        "hey beekeeperhey",
        "hey be keeper",
        "hey keeper",
        "beekeeper hey",
        "hey please beekeeper",
        "hey [unk] beekeeper",
        "hey",
        "beekeeper",
        "",
        "[unk]",
        "unk",
    ] {
        assert!(!is_wake(text), "{text:?}");
    }
}

#[test]
fn aliases_hyphens_apostrophes_and_turkish_letters() {
    assert!(!is_wake("um heybeekeeper"));
    assert!(phrase_matches(
        "um heybeekeeper",
        true,
        PHRASE,
        &["heybeekeeper"]
    ));
    assert!(!phrase_matches("hey bee keeper", true, PHRASE, &[]));
    assert!(phrase_matches(
        "hey bee keeper",
        true,
        "hey bee-keeper",
        &[]
    ));
    assert!(phrase_matches(
        "hey bee-keeper",
        true,
        "hey bee-keeper",
        &[]
    ));
    assert!(!phrase_matches(
        "hey beekeeper",
        true,
        "hey bee-keeper",
        &[]
    ));
    let panic = "don't panic beekeeper";
    assert!(phrase_matches("um don't panic beekeeper", true, panic, &[]));
    assert!(phrase_matches("um don’t panic beekeeper", true, panic, &[]));
    assert!(!phrase_matches("um dont panic beekeeper", true, panic, &[]));
    assert!(phrase_matches("İKİ ARI", true, "iki ari", &[]));
    assert!(phrase_matches("ıkı arı", true, "iki ari", &[]));
}

#[test]
fn nothing_for_a_phrase_without_words_or_with_unknown_in_it() {
    assert!(!phrase_matches("hey beekeeper", true, "", &[]));
    assert!(!phrase_matches("hey beekeeper", true, "  ", &["", "[unk]"]));
    assert!(!phrase_matches("", true, "", &[]));
    assert!(!phrase_matches("[unk]", true, "[unk]", &[]));
    assert!(!phrase_matches(
        "hey [unk] beekeeper",
        true,
        "hey [unk] beekeeper",
        &[]
    ));
    assert!(!phrase_matches("um [unk] [unk]", true, PHRASE, &["[unk]"]));
    assert!(phrase_matches("hey unk", true, "hey unk", &[]));
    assert!(!phrase_matches("hey [unk]", true, "hey unk", &[]));
    assert!(!phrase_matches("hey [UNK]", true, "hey unk", &[]));
}

#[test]
fn shows_and_names_the_phrase() {
    for (chosen, shown) in [
        ("", "Hey Beekeeper"),
        ("   ", "Hey Beekeeper"),
        ("\n\t ", "Hey Beekeeper"),
        ("okay hive", "okay hive"),
        ("  Okay Hive ", "Okay Hive"),
    ] {
        assert_eq!(shown_wake_phrase(chosen), shown, "{chosen:?}");
    }
    assert_eq!(
        DEFAULT_WAKE_PHRASE_SHOWN.to_lowercase(),
        DEFAULT_WAKE_PHRASE
    );
    for (chosen, named) in [
        ("", "Hey Beekeeper"),
        ("\n\t ", "Hey Beekeeper"),
        // blank to JavaScript, which the app's own settings are read by
        ("\u{feff}", "Hey Beekeeper"),
        ("okay hive", "okay hive"),
        ("  Okay   HIVE ", "okay hive"),
        ("okay\u{202e} hive\u{200b}", "okay hive"),
        ("o'neil-smith band", "o'neil-smith band"),
    ] {
        assert_eq!(
            named_wake_phrase(chosen).as_deref(),
            Some(named),
            "{chosen:?}"
        );
    }
    for chosen in [
        "he said \"hello there\"",
        "okay hive\"",
        &"a".repeat(300),
        "okay hive please wake up now",
        "okay",
        "stop it",
        "hey okay",
        "okay 2 hive",
        "\u{200b}",
        "\u{85}",
    ] {
        assert_eq!(named_wake_phrase(chosen), None, "{chosen:?}");
    }
}

/// Letters that no word of the common words is made of: a phrase of them is always valid.
fn word(random: &mut Random) -> String {
    let letters = ['q', 'x', 'z', 'j', 'k', 'v', 'w', 'y'];
    (0..random.between(5, 12))
        .map(|_| *random.pick(&letters))
        .collect()
}

fn valid_phrase(random: &mut Random) -> String {
    let count = random.between(2, 4);
    let mut words: Vec<String> = Vec::new();
    while words.len() < count {
        let next = word(random);
        if !words.contains(&next) {
            words.push(next);
        }
    }
    words.join(" ")
}

/// The same phrase written another way: capitals, other blanks and a hidden character between the words.
fn decorated(random: &mut Random, phrase: &str) -> String {
    let words: Vec<String> = phrase
        .split(' ')
        .map(|each| {
            if random.chance(0.3) {
                each.to_uppercase()
            } else {
                each.to_string()
            }
        })
        .collect();
    let separator = *random.pick(&[" ", "  ", " \t ", " \u{200b}", "\u{2060} "]);
    words.join(separator)
}

/// Numbers, which are never a word of a phrase or part of one.
fn surrounding(random: &mut Random) -> String {
    (0..random.between(0, 3))
        .map(|_| random.between(0, 99_999).to_string())
        .collect::<Vec<_>>()
        .join(" ")
}

#[test]
fn a_valid_phrase_is_read_the_same_way_again_and_matched_among_other_words() {
    property(200, |random| {
        let phrase = valid_phrase(random);
        let checked = normalize_phrase(&decorated(random, &phrase)).expect("valid");
        assert_eq!(normalize_phrase(&checked.phrase), Ok(checked.clone()));
        let text = format!(
            "{} {} {}",
            surrounding(random),
            decorated(random, &phrase),
            surrounding(random)
        );
        assert!(phrase_matches(&text, true, &phrase, &[]), "{text:?}");
        assert!(!phrase_matches(&text, false, &phrase, &[]), "{text:?}");
        let run_together = phrase.replace(' ', "");
        assert!(
            !phrase_matches(&run_together, true, &phrase, &[]),
            "{run_together:?}"
        );
        let longer = format!("{}q", phrase.split(' ').next().unwrap());
        let rest = phrase.split_once(' ').unwrap().1;
        assert!(!phrase_matches(
            &format!("{longer} {rest}"),
            true,
            &phrase,
            &[]
        ));
    });
}

#[test]
fn does_not_panic_whatever_is_heard_or_asked_for() {
    property(300, |random| {
        let text = random.text(0, 60);
        let phrase = random.text(0, 20);
        let _ = phrase_matches(&text, random.chance(0.5), &phrase, &[&random.text(0, 10)]);
        let _ = normalize_phrase(&text);
        if let Some(named) = named_wake_phrase(&text)
            && named != DEFAULT_WAKE_PHRASE_SHOWN
        {
            assert!(named.len() <= MAX_PHRASE_LENGTH, "{text:?}");
            assert!(
                named
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b" '-".contains(&b)),
                "{text:?}"
            );
        }
    });
}
