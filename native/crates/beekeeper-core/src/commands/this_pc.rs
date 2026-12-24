//! Requests about the user's own things on this PC, which no command sends to the internet: the port of `keepsWords` of
//! `src/main/commands/lib/thisPc.ts`, with its patterns in the same order and under the same names.

use std::borrow::Cow;

use super::normalize::normalize;
use super::web::js::{self, Regex, patterns};
use super::words::match_leading_verb;

/// A piece of patterns that others are made of with `concat!`, as the TypeScript's template strings are.
macro_rules! fragment {
    ($name:ident, $($value:tt)*) => {
        macro_rules! $name {
            () => {
                $($value)*
            };
        }
    };
}

fragment!(
    words_before,
    r"(?:of\s+(?:the|a|an)\s+|(?!(?:a|an|the|my|your|our|i|you|we|they|it|he|she|is|are|was|were|there|here)(?=\s))(?:[^\s,;:!?.]|\.(?=\S))+\s+)*"
);
fragment!(
    qualifiers,
    r"(?:latest|last|recent|old|new|onedrive|personal|private|work|own|saved|school|business)"
);
fragment!(qualifier, concat!(r"(?:", qualifiers!(), r"\s+)?"));
fragment!(
    my_pc,
    concat!(
        r"(?:my|this)\s+",
        words_before!(),
        r"(?:pc|computer|laptop)"
    )
);
fragment!(
    stuff,
    concat!(
        r"(?:all\s+(?:of\s+)?)?my\s+",
        words_before!(),
        r"(?:stuff|things)"
    )
);
fragment!(
    own_noun,
    r"(?:files?|documents?|docs?|downloads?|desktop|pictures?|photos?|folders?|notes?|reminders?|(?:browser\s+)?history|clipboard(?:\s+history)?)"
);
fragment!(
    own_things,
    concat!(r"(?:all\s+(?:of\s+)?)?my\s+", words_before!(), own_noun!())
);
fragment!(
    searches,
    r"(?:search(?:\s+for)?|look\s+(?:for|up)|lookup|find|locate|show(?:\s+me)?|get(?:\s+me)?)"
);
fragment!(look_in, r"^(?:search|look)\s+(?:through\s+|in\s+|on\s+)?");
fragment!(place, r"\s(?:on|in|through|across|from|inside|within)\s+");
fragment!(
    general,
    r"(?:how\s+(?:to|do|can|should|would|does)|(?:what(?:'s|\s+is|\s+are)\s+)?(?:the\s+)?best\s+way|where\s+(?:to|can|do)|why\s+(?:is|are|does|do)\s+(?:my|the|a|this)|can\s+(?:i|you|it)|is\s+(?:it|there)|should\s+i)\b"
);
fragment!(
    polite,
    r"(?:\s+(?:please|now|right\s+now|today|tonight|for\s+me|thanks|thank\s+you|a\s+lot|so\s+much|very\s+much|okay|ok|too|also|as\s+well|first|again|quickly|real\s+quick|asap))*"
);
fragment!(
    how_helpers,
    r"(?:\s+(?:come|to|do|does|did|can|can't|cannot|could|couldn't|should|would|is|are|am|i|you|we|they|one|it|the|my|a|an|be|not|don't|doesn't|won't|isn't|aren't|ever|even|just|best|go\s+about|start|begin|\w+ly))*"
);
fragment!(
    how_or_why,
    concat!(
        r"^(?:(?!\b(?:search|serach|look|lookup|find|locate)\b|\b(?:show|get)(?:\s+me)?\b(?!\s+(?:how|why|the\s+(?:best\s+)?way)\b)).)*\b(?:how|why|ways?)\b",
        how_helpers!(),
        r"\s+(?:search|serach|look|lookup|find|locate|show|get)\b"
    )
);
fragment!(
    verbs_within,
    r"\b(?:search(?:\s+for)?|serach|look(?:\s+(?:for|up))?|lookup|find|locate|show\s+me|get\s+me|(?:show|get)(?=\s+(?:the|my|that|this|all)\b))\b"
);
fragment!(
    verb_within,
    concat!(verbs_within!(), r"(?!\s+(?:for\s+)?", general!(), ")")
);
fragment!(
    look_within,
    r"\b(?:search|serach|look)\s+(?:through\s+|in\s+|on\s+|of\s+)?"
);
/// "... search my pc ...", or "... find the lease on my computer".
macro_rules! looking_in {
    ($verb:expr, $places:expr) => {
        concat!(
            r"(?:",
            look_within!(),
            $places,
            "|",
            $verb,
            r".*?",
            place!(),
            $places,
            r")(?=[\s,;.]|$)"
        )
    };
}
fragment!(
    evaluated,
    r"(?:wrong|bad|risky|unsafe|dangerous|harmful)\s+(?:with|about|in)\s+(?:saving|keeping|storing|putting|leaving|backing\s+up|syncing|sharing|moving|deleting|organi[sz]ing|naming|using|having)\b"
);
fragment!(name, r"[\w.$\x{80}-\x{10FFFF}-]");
fragment!(
    media,
    r"(?:videos|music(?!\s+(?:app|player|service|account|subscription|theory|taste)\b))"
);
fragment!(
    drive,
    r"(?:onedrive(?:\s*-\s*\w+)?|(?:(?:usb|external|hard|shared|network|removable|backup)\s+){0,2}(?:[a-z]:?\s+)?drive(?!\s+(?:to|home|there|back)\b))"
);
fragment!(drive_letter, r"drive\s+(?:[b-hj-z]:?|[ai]:)");
// A place of the user's by where it is ("in my documents", "on the d: drive", "on \\nas").
fragment!(
    my_place,
    concat!(
        r"(?:^|\s)(?:on|in|through|across|from|inside|within|under)\s+(?:(?:all\s+(?:of\s+)?)?(?:my|your|our)\s+",
        words_before!(),
        r"(?:",
        own_noun!(),
        "|",
        media!(),
        "|",
        drive!(),
        r"|stuff|things)|(?:(?:the|this|that)\s+)?",
        qualifier!(),
        r"(?:documents|downloads|desktop|pictures|photos|videos|music)\s+folder|(?:(?:the|this|that)\s+)?(?:downloads|onedrive(?:\s*-\s*\w+)?)|(?:the|this|that)\s+(?:(?:usb|external|removable|backup|hard|shared|network)\s+(?:hard\s+)?|[a-z]:?\s+)drive|(?:(?:the|this|that|my|your|our)\s+)?",
        drive_letter!(),
        r"|(?:(?:my|the|your)\s+)?[a-z]:|(?:\\\\|//)(?:",
        name!(),
        r"+|\?(?=[\\/])))(?=[\s\\/,;.?!']|$)"
    )
);
fragment!(
    some_files,
    concat!(
        r"(?:(?:a|an|the|my|these|those|some|any|all|of|large|big|duplicate|temporary|hidden|deleted|",
        qualifiers!(),
        r")\s+){0,4}(?:files?|photos?|pictures?|documents?|docs?|folders?|downloads?|notes?|videos?|music|pdfs?|backups?|passwords?|stuff|things|data|desktop|them|it)"
    )
);
fragment!(
    upkeep,
    r"(?:sav(?:e|ing)|stor(?:e|ing)|keep(?:ing)?|put(?:ting)?|organi[sz](?:e|ing)|sort(?:ing)?|mov(?:e|ing)|cop(?:y|ying)(?:\s+and\s+past(?:e|ing))?|drag(?:ging)?\s+and\s+drop(?:ping)?|back(?:ing)?\s+up|sync(?:ing)?|delet(?:e|ing)|clean(?:ing)?(?:\s+up)?|free(?:ing)?\s+up|arrang(?:e|ing)|renam(?:e|ing)|nam(?:e|ing)|shar(?:e|ing)|protect(?:ing)?|encrypt(?:ing)?|restor(?:e|ing)|recover(?:ing)?|open(?:ing)?|find(?:ing)?|go(?:ing)?\s+through)"
);
fragment!(
    some_place,
    concat!(
        r"(?:(?:old|new|other|external|hard|shared|network|removable|backup|latest|last|recent|personal|private|work|own|saved|school|business)\s+){0,2}(?:",
        own_noun!(),
        r"|videos|music|pc|computer|laptop|stuff|things|",
        drive_letter!(),
        r"|(?:(?:[b-z]|[a-z]:)\s+)?drive|usb(?:\s+stick)?|phone|camera|onedrive|cloud|team|family|friends|colleagues|coworkers)(?:\s+(?:folder|drive))?"
    )
);
fragment!(
    as_such,
    concat!(
        r"(?:\s+(?:by\s+(?:name|date|type|size|kind|month|year)(?:\s+or\s+(?:name|date|type|size|kind))?|(?:in|on|from|to|into|onto|inside|within|with|under|or)\s+(?:(?:my|your|our|the|this|that|a|an)\s+)?",
        some_place!(),
        r"|faster|quickly|easily|better|properly|safely|automatically|again|and\s+",
        upkeep!(),
        r"\s+",
        some_files!(),
        r"))*\s*[?.!]*$"
    )
);
fragment!(
    see_what,
    concat!(
        r"^how\s+(?:to|(?:do|can|could|would|should)\s+(?:i|you|we))\s+(?:see|check|find\s+out|view|tell|list)\s+what(?:'?s|\s+is)\s+(?:in|on|inside|within)\s+(?:(?:my|your|the|this)\s+)?",
        qualifier!(),
        r"(?:",
        own_noun!(),
        "|",
        media!(),
        "|",
        drive!(),
        r"|stuff|things)(?:\s+folder)?\s*[?.!]*$"
    )
);
fragment!(
    editing,
    r"(?:add|insert|create|make|change|edit|format|remove|delete|resize|move|copy|center|align|number|print|export|convert|save|protect|sign|compress|rotate|crop|fix|undo|find)"
);
fragment!(
    document_part,
    r"(?:tables?|table\s+of\s+contents|page\s+numbers?|page\s+breaks?|page\s+orientation|headers?|footers?|footnotes?|fonts?|font\s+size|margins?|images?|pictures?|photos?|links?|hyperlinks?|comments?|signatures?|watermarks?|columns?|rows?|titles?|headings?|bullet\s+points?|line\s+spacing|sections?|text\s+box(?:es)?|charts?|graphs?|shapes?|symbols?|colou?rs?|borders?|spelling|grammar|word\s+count|formatting|text|it|them|one)"
);
fragment!(
    my_object,
    concat!(
        r"(?:(?:all\s+(?:of\s+)?)?(?:my|your|our)\s+",
        words_before!(),
        r"(?:",
        own_noun!(),
        "|",
        media!(),
        "|",
        drive!(),
        r"|stuff|things)(?:\s+folder)?|(?:the|this|that)\s+",
        qualifier!(),
        r"(?:documents|downloads|desktop|pictures|photos|videos|music)\s+folder)"
    )
);

patterns! {
    QUOTED = r#""[^"]*"|“[^”]*”|(?<!\S)'[^']*'(?=\s|$)|‘[^’]*’"#;
    PARTS = r"\s+(?:and|then|after\s+that|afterwards|after\s+which|so|but|because|before|if|when|while)(?=\s|$)|\s*[,;]|\.(?=\s)|(?=\s+(?:in\s+order\s+)?to\s+(?:open|play|watch|stream|send|e-?mail|share|show|save|copy|read|see|view|print|post|upload|delete|check|use)\b)|(?=\s+(?:open|play|watch|stream|send|e-?mail|share|show|save|copy|read|print|post|upload|delete|youtube|google|bing|summari[sz]e)\s+(?:it|them|that|those|this)\b)";
    LEADING = r"^(?:(?:then|and|also|please|now|next)\s+)+";
    NEXT_CLAUSE = r"(?:[.?!;]|(?<!\b[a-z]):)+(?=\s|$)|\s+(?:or|but)\s+(?=(?:what|which|who|when|where|did|do|does|is|are|can|the|a|an|my|show|tell|give|list|find|read|summari[sz]e|explain|open|send|e-?mail)\b)";

    MY_OWN = concat!(look_in!(), "(?:", stuff!(), "|", my_pc!(), r")(?=[\s,;.]|$)");
    EVERY_PLACE = r"^(?:search|look)\s+(?:through\s+|in\s+)?(?:everything|everywhere)(?=[\s,;.]|$)|^universal\s+search(?=[\s,;.]|$)";
    SEARCHING = concat!("^", searches!(), r"\b");
    ON_THIS_PC = concat!(place!(), "(?:", my_pc!(), "|", stuff!(), r")(?=[\s,;.]|$)");
    ON_MY_STUFF = concat!(place!(), stuff!(), r"(?=[\s,;.]|$)");
    QUESTION = concat!("^", searches!(), r"\s+(?:for\s+)?", general!());
    EVERYWHERE_AT_END = concat!("^", searches!(), r"\s+.+\s+everywhere", polite!(), "$");
    WEB_FIRST = r"^(?:search|look(?:\s+up)?|find)\s+(?:on\s+|in\s+)?(?:the\s+)?(?:web|internet|online|google|bing|youtube)\b";
    WEB_AT_END = r"\s(?:on|in|using|with|via|through)\s+(?:the\s+)?(?:web|internet|google|bing|youtube)$|\s\S+\s+online$";
    THEN_DOES = r"^(?:in\s+order\s+)?to\s+(?:open|play|watch|stream|send|e-?mail|share|show|save|copy|read|view|print|post|upload|delete|check|use)\b|\b(?:it|them|those|these|ones|that\s+one|this\s+one|the\s+results?)\b";
    MY_THINGS_FIRST = concat!(look_in!(), "(?:", own_things!(), r")(?=[\s,;.]|$)");
    IN_MY_THINGS = concat!(place!(), own_things!(), r"(?=[\s,;.]|$)");
    PLAYING = r"^(?:play|watch|put\s+on|stream)\b";
    MY_OWN_IN_HINDI = concat!(
        r"(?:^|\s)(?:mere|meri|apne|apni|मेरे|मेरी|अपने|अपनी|(?:is|iss|इस)(?=\s+(?:pc|computer|laptop|कंप्यूटर|कम्प्यूटर|लैपटॉप|पीसी)\s))\s+(?:pc|computer|laptop|files?|documents?|downloads?|desktop|photos?|pictures?|folders?|notes?|कंप्यूटर|कम्प्यूटर|लैपटॉप|पीसी|फ",
        "\u{93c}",
        r"?ाइल\S*|डॉक्यूमेंट\S*|डाक्यूमेंट\S*|डाउनलोड\S*|डेस्कटॉप|फ",
        "\u{93c}",
        r"?ोटो\S*|फ",
        "\u{93c}",
        r"?ोल्डर\S*|नोट्स)\s+(?:mein|me|main|mai|par|pe|में|पर|पे)(?=\s|$)"
    );

    ASKS_HOW = how_or_why!();
    ASKING = concat!(
        r"^(?:how|why|what|when|where|who|which|whether|is|are|does|did|should|do(?=\s+(?:i|we|you|they)\b))\b|",
        how_or_why!()
    );
    MY_OWN_LATER = looking_in!(verb_within!(), concat!("(?:", my_pc!(), "|", stuff!(), ")"));
    MY_THINGS_LATER = looking_in!(verbs_within!(), own_things!());
    EVERY_PLACE_LATER = concat!(look_within!(), r"(?:everything|everywhere)(?=[\s,;.]|$)");
    EVERYWHERE_LATER = concat!(verb_within!(), r"\s+.+\s+everywhere", polite!(), "$");

    I_KEPT = concat!(
        r"\bdid\s+i\s+(?:write|note|save|put|keep|type|record|mention|say)\b|\bhave\s+i\s+(?:written|noted|saved|put|kept|typed|recorded|mentioned|said|got)\b|\bi(?:\s+have|'ve|\s+had)?\s+(?:wrote|written|noted|saved|kept|typed|recorded|mentioned)\b|\b(?:do\s+i\s+have|is\s+there)\s+(?:anything|something)\b(?!\s+",
        evaluated!(),
        ")"
    );
    MINE_SAYS = concat!(
        r"\bwhat(?:'?s|\s+is|\s+was|\s+do\s+i\s+have)\s+(?:(?:written|saved|noted)\s+)?(?:in|on|inside|within)\s+my\s+",
        words_before!(),
        own_noun!(),
        r"\b|\bwhat\s+my\s+",
        words_before!(),
        own_noun!(),
        r"\s+(?:say|says|mention|mentions|contain|contains)\b|\b(?:do|does|did)\s+(?:any\s+of\s+)?my\s+",
        words_before!(),
        own_noun!(),
        r"\s+(?:say|mention|contain)\b|\bwhich\s+(?:of\s+)?my\s+",
        words_before!(),
        own_noun!(),
        r"\b"
    );
    SEE_WHAT = see_what!();
    GO_THROUGH = concat!(r"\bgo(?:ing)?\s+through\s+", own_things!(), r"\b");
    MY_PLACE = my_place!();
    HOW_IT_IS_DONE = r"\b(?:how\s+(?:to|do|did|can|could|should|would|does|have)\s+(?:(?:i|you|we|one)\s+)?|(?:best\s+)?ways?\s+(?:to|of)\s+)(?:(?:start|begin|be|keep|continue|go\s+about|best|even|just|ever|\w+ly)\s+){0,3}(?:go(?:ing)?\s+through|write|written|note|noted|save|saved|put|keep|kept|type|typed|record|recorded|mention|mentioned|say|said)\b";
    SENTENCE_END = r"[.?!;]+(?=\s|$)";

    UPKEEP_HELP = concat!(
        r"^(?:(?:(?:tell\s+me|explain|show\s+me)\s+)?how\s+(?:to|(?:do|did|can|could|should|would)\s+(?:i|you|we))\s+(?:(?:start|begin|be|keep|go\s+about|best|even|just|ever|quickly|easily|properly|safely|actually|really|simply|correctly|automatically|efficiently|neatly|ideally|manually)\s+){0,3}|(?:(?:what(?:'?s|\s+is)\s+)?(?:the\s+)?(?:best\s+)?way\s+to|help\s+me(?:\s+to)?|(?:give\s+me\s+)?(?:some\s+)?(?:tips|advice|ideas)\s+(?:on|for)|is\s+there\s+(?:anything|something)\s+(?:wrong|bad|risky|unsafe|dangerous|harmful)\s+(?:with|about|in)|(?:what\s+)?(?:should|can|could)\s+i)\s+)",
        upkeep!(),
        r"(?:\s+",
        some_files!(),
        ")?",
        as_such!()
    );
    WHY_SO = concat!(
        r"^why\s+(?:is|are)\s+(?:my|the|your)\s+",
        qualifier!(),
        r"(?:",
        own_noun!(),
        r"|videos|music|onedrive)(?:\s+folder)?\s+(?:so\s+)?(?:big|large|full|slow|empty|huge|cluttered|messy)\s*[?.!]*$"
    );
    TROUBLE = concat!(
        r"^(?:why\s+(?:is|are|isn'?t|aren'?t)\s+)?(?:my|the)\s+",
        qualifier!(),
        r"(?:",
        own_noun!(),
        r"|videos|music|onedrive)(?:\s+folder)?(?:\s+(?:is|are))?(?:\s+not|n't)?\s+(?:syncing|working|opening|showing(?:\s+up)?|loading|updating)(?:\s+(?:from|to|in|on|with)\s+(?:(?:my|the)\s+)?",
        some_place!(),
        r")*\s*[?.!]*$"
    );
    EDIT_HELP = concat!(
        r"^(?:how\s+(?:to|(?:do|can|could|should|would)\s+(?:i|you))|(?:what(?:'?s|\s+is)\s+)?(?:the\s+)?(?:best\s+)?way\s+to)\s+",
        editing!(),
        r"\s+(?:(?:a|an|the|my|some|all|new|another)\s+)?",
        document_part!(),
        r"(?:\s+and\s+",
        document_part!(),
        ")?",
        as_such!()
    );

    MY_CONTENT = concat!(
        r"\b",
        my_object!(),
        r"(?:\s*,)?\s+(?:about|on|regarding|concerning|for|mentioning|that|which|with|from|of)\b|\b(?:check|read|scan|review|analy[sz]e|compare|summari[sz]e|explain|translate|go\s+(?:over|through)|look\s+(?:at|through|in)|(?:contents?|summary|gist|overview)\s+of|share|e-?mail|send|upload|post|attach|forward)\s+(?:(?:a\s+copy|all)\s+of\s+)?",
        my_object!(),
        r"\b"
    );
    AFTER_WEB = r"\s*[,;()]\s*|\s+[&+/–—-]+(?=\s)|\s+(?:and(?:\/or)?|then|also|plus|next|finally|as\s+well\s+as|along\s+with|together\s+with|in\s+addition\s+to|besides|additionally|moreover|furthermore|meanwhile|after|afterwards|so|but|because|before|if|when|while)(?=\s|$)|(?<!\bto)(?=\s+(?:print|check|read|send|e-?mail|mail|message|share|forward|attach|upload|post|give|save|open|summari[sz]e|explain|translate|compare|review|analy[sz]e|scan|copy|move|rename|delete|find|show|tell)\s+(?:the|my|our|your|this|that|these|those|all|a|an|some|me|us|them|him|her|it)\b)";
    MY_THING = concat!(r"\b", my_object!(), r"\b");
    SEARCHED_FOR = r"^(?:\s+(?:for|about))?\s+";
    // A search or a video, a browser or YouTube opened first or not ("open youtube and play …", "open google. search for
    // …", "youtube for …"): what is asked after it is read as after "search google for". The words that name the web
    // first themselves (`WEB_FIRST`) are read by `parts_asked`.
    SEARCH_LEAD = r"^(?:(?:open|go\s+to|launch|start|take\s+me\s+to)\s+(?:google\s+chrome|google|bing|chrome|microsoft\s+edge|edge|firefox|you\s?tube|(?:(?:the|my)\s+)?browser)(?:\s*[,.;]+\s*(?:(?:and|then)\s+)*|\s+(?:and\s+(?:then\s+)?|then\s+)?))*(?=(?:search|google|bing|look\s?up|find|youtube|play|listen|watch|put\s+on|stream|show(?=.*\son\s+youtube\b))\b)";
    // The words of such a lead up to what is looked for.
    LEAD_VERB = r"^(?:search|google|bing|look\s?up|find|youtube|play|listen(?:\s+to)?|watch|put\s+on|stream|show(?:\s+me)?)(?:\s+(?:for|about))?\s+";
}

/// What is in quotes says nothing of where to look: x's stand for it, byte for byte, so that places stay where they were.
pub(crate) fn mask_quotes(text: &str) -> String {
    js::replace_each(&QUOTED, text, |quoted| "x".repeat(quoted.len()))
}

/// The beginnings of a request that end where one of its parts ends, the shortest first, and the whole of it last.
pub(super) fn clauses_of(text: &str) -> Vec<&str> {
    js::match_all(&PARTS, &mask_quotes(text))
        .into_iter()
        .map(|(end, _)| text[..end].trim_end())
        .chain([text])
        .collect()
}

/// A part as a request of its own: without the words that join it to the others, the name of the bee and politeness.
fn alone(part: &str) -> String {
    let mut text = part.trim().to_string();
    loop {
        let next = normalize(&js::replace_first(&LEADING, &text, "")).text;
        if next == text {
            return text;
        }
        text = next;
    }
}

/// The parts of a request, each on its own.
pub(super) fn parts_of(text: &str) -> Vec<String> {
    let mut from = 0;
    let mut parts = Vec::new();
    for (end, next) in js::match_all(&PARTS, &mask_quotes(text))
        .into_iter()
        .chain([(text.len(), text.len())])
    {
        let part = alone(text.get(from..end).unwrap_or_default());
        if !part.is_empty() {
            parts.push(part);
        }
        from = next;
    }
    parts
}

/// The clauses after the first, each on its own as a request.
fn later_clauses(text: &str) -> Vec<String> {
    js::split(&NEXT_CLAUSE, &mask_quotes(text))
        .into_iter()
        .skip(1)
        .map(alone)
        .collect()
}

fn names_the_web(plain: &str, first: &str) -> bool {
    js::test(&WEB_AT_END, first)
        || (js::test(&WEB_AT_END, plain)
            && !parts_of(plain)
                .iter()
                .skip(1)
                .any(|part| js::test(&THEN_DOES, part)))
}

fn names_this_pc(text: &str) -> bool {
    let plain = mask_quotes(text);
    if js::test(&MY_OWN, &plain) {
        return true;
    }
    if js::test(&WEB_FIRST, &plain) {
        return false;
    }
    let searching = js::test(&SEARCHING, &plain);
    if (searching && js::test(&ON_MY_STUFF, &plain))
        || (searching && !js::test(&QUESTION, &plain) && js::test(&ON_THIS_PC, &plain))
    {
        return true;
    }
    let clauses = clauses_of(&plain);
    let first = clauses.first().copied().unwrap_or(&plain);
    if js::test(&EVERY_PLACE, &plain) {
        return !names_the_web(&plain, first);
    }
    if clauses
        .iter()
        .any(|clause| js::test(&EVERYWHERE_AT_END, clause))
    {
        return true;
    }
    if js::test(&ASKING, &plain) {
        return false;
    }
    js::test(&MY_OWN_LATER, &plain)
        || (js::test(&EVERY_PLACE_LATER, &plain) && !names_the_web(&plain, first))
        || clauses
            .iter()
            .any(|clause| js::test(&EVERYWHERE_LATER, clause))
}

fn names_my_things(text: &str) -> bool {
    let plain = mask_quotes(text);
    if js::test(&MY_THINGS_FIRST, &plain) {
        return true;
    }
    if js::test(&WEB_FIRST, &plain) {
        return false;
    }
    (js::test(&SEARCHING, &plain) && js::test(&IN_MY_THINGS, &plain))
        || (!js::test(&ASKING, &plain) && js::test(&MY_THINGS_LATER, &plain))
}

fn looks_in_mine(text: &str) -> bool {
    let plain = mask_quotes(text);
    !js::test(&WEB_FIRST, &plain)
        && !js::test(&ASKS_HOW, &plain)
        && (js::test(&MY_OWN_LATER, &plain) || js::test(&MY_THINGS_LATER, &plain))
}

/// The words with "search" that was typed wrong written right, else as they are.
pub(super) fn spelled(text: &str) -> Cow<'_, str> {
    match match_leading_verb(text, &["search"]) {
        Some(fixed) if !fixed.exact => {
            Cow::Owned(format!("search {}", fixed.rest).trim().to_string())
        }
        _ => Cow::Borrowed(text),
    }
}

/// Whether the words ask for a search of this PC, in any part of them.
pub(super) fn asks_this_pc(text: &str) -> bool {
    let whole = alone(text);
    let parts = parts_of(&whole).into_iter().skip(1);
    let later = later_clauses(&whole);
    std::iter::once(whole.clone())
        .chain(parts)
        .chain(later)
        .any(|part| names_this_pc(&part) || names_this_pc(&spelled(&part)))
}

/// A question about what is in the user's own things, or a look through them by other words, in one sentence.
fn recalls_mine(plain: &str) -> bool {
    js::split(&SENTENCE_END, plain).into_iter().any(|sentence| {
        if js::test(&MINE_SAYS, sentence) && !js::test(&SEE_WHAT, sentence.trim()) {
            return true;
        }
        let mut found = js::match_all(&GO_THROUGH, sentence);
        if js::test(&MY_PLACE, sentence) {
            found.extend(js::match_all(&I_KEPT, sentence));
        }
        if found.is_empty() {
            return false;
        }
        let asked = js::match_all(&HOW_IT_IS_DONE, sentence);
        found.iter().any(|&(index, _)| {
            !asked
                .iter()
                .any(|&(start, end)| index >= start && index < end)
        })
    })
}

/// Whether words look through the user's own things or ask what they kept in them.
fn looks_through_mine(text: &str) -> bool {
    if asks_this_pc(text) || js::test(&MY_OWN_IN_HINDI, &mask_quotes(text)) {
        return true;
    }
    std::iter::once(text.to_string())
        .chain(parts_of(text))
        .chain(later_clauses(text))
        .any(|part| {
            if names_my_things(&part) || names_my_things(&spelled(&part)) || looks_in_mine(&part) {
                return true;
            }
            let plain = mask_quotes(&part);
            recalls_mine(&plain)
                || (js::test(&PLAYING, &plain)
                    && (js::test(&ON_THIS_PC, &plain) || js::test(&IN_MY_THINGS, &plain)))
        })
}

fn is_help(text: &str) -> bool {
    [&UPKEEP_HELP, &EDIT_HELP, &WHY_SO, &TROUBLE, &SEE_WHAT]
        .iter()
        .any(|help| js::test(help, text))
}

/// What a web search asks for: the words after "search the web for".
fn searched_for(search: &str) -> String {
    js::replace_first(
        &SEARCHED_FOR,
        &js::replace_first(&WEB_FIRST, search, ""),
        "",
    )
}

/// A part of a clause, as it is read for what it asks of the user's things.
struct Asked {
    words: String,
    said: String,
    the_webs: bool,
    after_web: bool,
}

/// A web search takes its own words, not what is asked after them.
fn parts_asked(clause: &str) -> Vec<Asked> {
    let trimmed = clause.trim();
    if !js::test(&WEB_FIRST, trimmed) {
        return vec![Asked {
            words: clause.to_string(),
            said: trimmed.to_string(),
            the_webs: false,
            after_web: false,
        }];
    }
    let mut pieces = if is_help(&searched_for(trimmed)) {
        vec![trimmed]
    } else {
        js::split(&AFTER_WEB, trimmed)
    }
    .into_iter();
    let search = pieces.next().unwrap_or_default();
    std::iter::once(Asked {
        words: search.to_string(),
        said: search.to_string(),
        the_webs: true,
        after_web: false,
    })
    .chain(pieces.map(|part| Asked {
        words: part.to_string(),
        said: alone(part),
        the_webs: false,
        after_web: true,
    }))
    .collect()
}

/// Whether a search, a browser opened first or not, goes on to a thing of theirs ("open google and search for cats and
/// share my documents"), a search that asks how aside.
fn goes_on_to_mine(plain: &str) -> bool {
    let Some((_, end)) = js::find_from(&SEARCH_LEAD, plain, 0) else {
        return false;
    };
    let search = &plain[end..];
    if end == 0 && js::test(&WEB_FIRST, search) {
        return false;
    }
    if is_help(&js::replace_first(&LEAD_VERB, search, "")) {
        return false;
    }
    js::split(&NEXT_CLAUSE, search)
        .into_iter()
        .flat_map(|clause| js::split(&AFTER_WEB, clause))
        .skip(1)
        .any(|part| js::test(&MY_THING, part) && !is_help(&alone(part)))
}

/// Whether a part names a place of the user's own, or what is in their things, or comes after one that does.
fn asks_about_mine(plain: &str) -> bool {
    if is_help(plain.trim()) {
        return false;
    }
    if goes_on_to_mine(plain.trim()) {
        return true;
    }
    let mut named = false;
    let mut searched = false;
    for asked in js::split(&NEXT_CLAUSE, plain)
        .into_iter()
        .flat_map(parts_asked)
    {
        if asked.said.is_empty() {
            continue;
        }
        let web = asked.the_webs || js::test(&WEB_FIRST, &asked.said);
        let names = js::test(&MY_PLACE, &asked.words)
            || js::test(&MY_CONTENT, &asked.words)
            || ((asked.after_web || (searched && !web))
                && (js::test(&MY_THING, &asked.words) || asks_this_pc(&asked.said)));
        if named || (names && !web) {
            let help = if web {
                is_help(&searched_for(&asked.said))
            } else {
                is_help(&asked.said)
            };
            if !help {
                return true;
            }
        }
        named |= names;
        searched |= web;
    }
    false
}

fragment!(
    unc,
    concat!(
        r"(?:\\\\(?:",
        name!(),
        r#"{2,}|[?.])\\|\\\\[\w$\x{80}-\x{10FFFF}-]\\(?:[^\s\\/"'*?<>|:]*[\w\x{80}-\x{10FFFF}]|[^\s\\/"'*?<>|:]+(?=\\[^\s\\]))|//(?:"#,
        name!(),
        r#"{2,}|[?.])/|//[\w$\x{80}-\x{10FFFF}-]/(?:[^\s\\/"'*?<>|:]*[\w\x{80}-\x{10FFFF}]|[^\s\\/"'*?<>|:]+(?=/[^\s/])))"#
    )
);
fragment!(
    drive_path,
    r#"[a-z]:[\\/](?![\\/]*(?:windows|program files(?: \(x86\))?|programdata)(?=[\\/"']|$|\s(?![^?*"<>|:]*[\\/]))(?![^?*"<>|:]*[\\/]\.\.))"#
);
fragment!(
    profile,
    r#"(?:documents|downloads|desktop|pictures|videos|music|onedrive(?:\s*-\s*[^\\/:*?"<>|]{1,64}?)?)"#
);
fragment!(
    system_variables,
    r"%(?:programfiles(?:\(x86\))?|programw6432|commonprogramfiles(?:\(x86\))?|programdata|allusersprofile|windir|systemroot)%"
);
fragment!(
    said_pairs,
    r#"(?:(?:music|videos|pictures)\/(?:videos|movies|music|pictures|photos|images|audio|podcasts)|documents\/(?:pdfs?|spreadsheets?|images|photos)|desktop\/(?:mobile|web|laptop|server|tablet|phone|client))(?=[?!.,;"')]*(?:\s|$))"#
);
fragment!(
    relative_path,
    concat!(
        r"(?:\.{1,2}[\\/](?=[^\s\\/])|[\\/]",
        profile!(),
        r"[\\/]|(?!",
        said_pairs!(),
        ")",
        profile!(),
        r"(?:\\(?=[^\s\\])|\/(?=[^\s\\/])))"
    )
);
fragment!(
    openers,
    r"open|read|check|summari[sz]e|explain|translate|review|scan|analy[sz]e|compare|show|print|send|e-?mail|attach|upload|share|look\s+at|go\s+over|go\s+through"
);
fragment!(
    reads,
    r"open(?!\s+source\b)|read|check|summari[sz]e|translate|review|scan|analy[sz]e|show|print|send|e-?mail|attach|upload|share|look\s+(?:at|in|inside|through)|search\s+(?:in|inside|through)|go\s+over|go\s+through|list|what(?:'?s|\s+is)\s+in(?:side)?|(?:files?|photos?|pictures?|videos?|documents?|pdfs?)(?:\s+are)?\s+in(?:side)?|contents\s+of"
);
fragment!(
    file_verbs,
    r"copy|move|delete|remove|rename|zip|compress|archive|back\s+up|forward|mail|message|run|execute|edit|save|load|import|export|convert|sign|encrypt|decrypt"
);
// Talk of a pair just before it, which makes it no folder: a topic ("read more about desktop/web"), a comparison ("the
// difference between desktop/mobile"), a question of how it is done ("how to organize music/videos") or a search of the
// web for it.
fragment!(
    topic_of,
    concat!(
        r"\b(?:about|differences?\s+between|how\s+(?:to|(?:do|did|can|could|should|would)\s+(?:i|you|we|one))\s+(?:(?:best|just|even|ever|\w+ly)\s+)?(?:",
        upkeep!(),
        r#"|[a-z]+)|(?:search|google)\s+(?:(?:google|bing|youtube|online|the\s+(?:web|internet))\s+)?(?:for|about))\s+(?:(?:the|a|an)\s+)?['"]?"#
    )
);
// Devices said in a pair before what is made for them, to the end of the clause ("desktop/mobile apps"), are talk of
// software, unless a path or a file's name goes on after.
fragment!(
    software_pair,
    r#"desktop\/(?:mobile|web|laptop|server|tablet|phone|client)(?:\s+(?:apps?|applications?|frameworks?|development|design|versions?|platforms?|devices?|users?|(?:web)?sites?|support|parity|modes?|views?|browsers?|games?|software|programs?|updates?|clients?|tools?|screens?|layouts?|compatibility|experiences?|builds?))+(?=\s*(?:[?!,;)]|\.(?=\s|$)|$))(?!(?:[^?"'<>|*]|(?<=\w)'(?=\w))*(?:[\\/]|\.[\w-]+))"#
);
// A pattern's escapes ("\d", "\s+", "\[" said alone): classes and marks, then a quantifier, a mark that no name goes on
// with, a space or the end.
fragment!(
    regex_escape,
    r#"(?:\\{1,2}(?:[dwsbntr0-9pfv]|u[0-9a-f]{4}|x[0-9a-f]{2}|[.^$*+?()\[\]{}|-]))+(?=[*+?{]|\.(?![\w.])|[,;:!?)"'\x60]|\s|$)"#
);
// Unix's devices, which are no one's files.
fragment!(
    device,
    r"\/dev\/(?:null|zero|u?random|std(?:in|out|err)|tty)(?![\w.\\/-])"
);
// What a name at a root starts with: any character of a name, or a space and a word of two letters that is no talk of
// the slash ("\ in Linux"), or a space and a file's name.
fragment!(
    named_after,
    r#"[^\s\\/"?*<>|:]|\x20(?!(?:in|on|is|are|or|and|vs|versus|mean|means|for|with|of|to|from|does|do|the|a|an|key|slash|backslash|symbol|character|operators?|sign|division)\b)[^\s\\/"?*<>|:]{2,}|\x20[^\\/"?*<>|:]*\.\w{1,16}\b"#
);
// A path from a root, "\" or "/" (Windows takes both), with any name after it: "\x", "\x41", "\$payroll",
// "\'payroll.txt", "\ payroll", "\a\id_rsa", "/etc/hosts". One in quotes is a name whatever its words ("\ the payroll").
fragment!(
    root_file,
    concat!(
        r"(?:\\(?=",
        named_after!(),
        r")|(?!",
        device!(),
        r")\/(?=",
        named_after!(),
        r#")|(?<=["'‘“])[\\/](?=\x20+[^\s"'’”]))"#
    )
);
// A file or a folder by any path: a drive's, "\" or not ("c:payroll"), one from a folder's variable, or one from a root.
fragment!(
    any_path,
    concat!(
        r#"(?:[a-z]:(?:[\\/]|(?![\\/\s])[^\s"']+)|%[\w()]+%[\\/]|"#,
        root_file!(),
        ")"
    )
);
// Where a request starts: at the start, after a sentence or a part of one, or after words that lead on to what is asked
// ("and read …", "i need to copy …", not "how to …").
fragment!(
    starts,
    r"(?:^|[.!?;,]\s+|\b(?:and|then|also|now|next|please|kindly|just|(?:tell|show)\s+me|can\s+you|could\s+you|would\s+you|will\s+you|(?<!\bhow\s)to)\s+)"
);
// Up to ten words between a verb and the path that it takes ("read the file at …"), none of which makes it a question of
// why or how.
fragment!(
    up_to_the_path,
    r"(?:(?!(?:why|how|if|whether|because|what)(?![\w-]))(?:[^\s,;:!?.]|\.(?=\S))+,?\s+){0,10}"
);
// A topic said just before a path ("read about c:\windows") is no request to read it.
fragment!(not_about, r#"(?<!\babout\s+(?:(?:the|a|an)\s+)?['"]?)"#);
// A file that a word for reading, asking about or acting on it names, by any path, one in a system folder or from a root
// too: right after the word, after words between when the word starts the request, or in a question of what it holds.
fragment!(
    read_a_file,
    concat!(
        r"\b(?:",
        openers!(),
        "|",
        reads!(),
        r#"|contents\s+of)\s+(?:(?:the|me|my|this|that)\s+){0,2}(?:(?:contents\s+of|file)\s+)?['"]?"#,
        any_path!(),
        "|(?:",
        starts!(),
        "(?:",
        openers!(),
        "|",
        reads!(),
        "|",
        file_verbs!(),
        r"|view|display|see|find|get)|\b(?:what(?:'?s|\s+is)\s+in(?:side)?|contents\s+of))\s+",
        up_to_the_path!(),
        r#"['"]?"#,
        not_about!(),
        any_path!(),
        r"|\bhow\s+(?:to|(?:do|can|could|should|would)\s+(?:i|you|we))\s+(?:[\w'-]+\s+)*?(?:",
        openers!(),
        "|",
        reads!(),
        "|",
        file_verbs!(),
        r"|view|display|see|get|mov(?=ing)|delet(?=ing)|shar(?=ing))(?:ing)?\s+",
        up_to_the_path!(),
        r#"['"]?"#,
        not_about!(),
        r#"(?<!\b(?:copy|move|save|add|put|install|export|download|get|go)\b[^\\/]*?\s(?:to|into)\s+['"]?)"#,
        any_path!(),
        r#"|\bwhat(?:\s+(?:does|do|is)|'s)\s+(?:(?:the|this|that|my)\s+)?(?:[\w-]+\s+)?(?:file|document)\s+(?:at|in)\s+['"]?"#,
        any_path!(),
        r"|\bwhat\s+(?:does|do)\s+",
        up_to_the_path!(),
        r#"['"]?"#,
        not_about!(),
        any_path!(),
        r"(?=.*\b(?:say|says|contain|contains)\b)",
        r#"|\b(?:what|which|who|when|how\s+(?:many|much))\b(?:(?!why)(?:[^,;:!?.]|\.(?=\S))){0,120}?\s(?:in|inside|from)\s+['"]?"#,
        any_path!()
    )
);
// Words that name the pair as a folder or its files ('the files in the folder "desktop/mobile apps"').
fragment!(
    called_a_folder,
    r"(?:files?|folders?|director(?:y|ies))\s+(?:(?:in|inside|from|of|on|named|called)\s+)?(?:(?:the|my|our|your|a|an|this|that)\s+)?(?:(?:folder|directory)\s+)?"
);
// A folder read, asked about or acted on, a pair of kinds too ("read documents/photos", "copy just the files out of the
// tax documents/photos"), as a path with "\" is: any words may stand between, up to the end of a sentence, and only talk
// of the pair just before it makes it none. A quoted pair is a path's.
fragment!(
    named_folder,
    concat!(
        r"(?:",
        reads!(),
        "|",
        file_verbs!(),
        r")\s+(?:(?:[^\s,;:!?.]|\.(?=\S))+,?\s+)*(?:",
        called_a_folder!(),
        r#"['"]?|['"](?<!"#,
        topic_of!(),
        r#")|(?<!['"])(?<!"#,
        topic_of!(),
        ")(?!",
        software_pair!(),
        "))",
        profile!(),
        r"[\\/](?=[^\s\\/])"
    )
);
/// What follows a source line in a traceback: nothing, the next frame, the carets under it, or the error.
macro_rules! line_end {
    () => {
        r#"(?=\s*$|\s+(?:file\s+"|[\^~]|[\w.]*(?:error|exception|warning|interrupt|exit|iteration)\b))"#
    };
}
// A root path on a line of code: a pattern's escapes, a quoted quote and a slash before a space ("x / total") are the
// code's ("split on \n", 'it\'s'), unless a word of a comment reads or acts on them.
fragment!(
    code_root,
    concat!(
        r"(?:(?!",
        regex_escape!(),
        r#"|\\['"]|[\\/]\x20(?![^\\/"?*<>|:]*\.\w{1,16}\b))|(?<=\b(?:"#,
        openers!(),
        "|",
        reads!(),
        "|",
        file_verbs!(),
        r"|view|display|see|find|get|contents\s+of)(?![\w(])[^#]*|#.*\b(?:",
        openers!(),
        "|",
        reads!(),
        "|",
        file_verbs!(),
        r"|view|display|see|find|get|contents\s+of)(?![\w(]).*))",
        root_file!()
    )
);
// What would make the gate hold words on a frame's line: a drive, a server, a home or a root path, a variable's folder,
// the user's own folders, or a place as the gate knows one.
fragment!(
    private_within,
    concat!(
        r"(?<![a-z])[a-z]:|\\\\|~[\\/]|%[\w()]+%|(?<![\w)\]<\/])",
        code_root!(),
        r"|\b(?:my|our|your|documents|downloads|desktop|pictures|photos|videos|music|onedrive)\b|\bdrive\s+[b-z]\b|",
        my_place!()
    )
);
/// What a source line may go on with after a loop's or a condition's ":": a short statement, and a comment (up to the
/// error), with nothing private in either.
macro_rules! inline_suite {
    () => {
        concat!(
            r"(?:\s*(?:pass|continue|break|(?:return|yield)(?:\s+[\w.]+)?|[a-z_][\w.]*\((?:(?!",
            private_within!(),
            r")(?:[^()]|\([^()]*\)))*\)|[a-z_]\w*\s*[-+*\/]?=\s*[\w.]+))?(?:\s*#(?:(?!",
            private_within!(),
            r")[^?])*?)?"
        )
    };
}
/// A loop or a condition of Python on a frame's source line ("for x in d:", 'assert path == "d:\…"'), whose "d:" and
/// quoted path are the program's: the whole line, so that words that run on after it are the user's.
macro_rules! code_line {
    () => {
        concat!(
            r"(?:(?:(?:async\s+)?for\s+[a-z_]\w*(?:\s*,\s*[a-z_]\w*)*|(?:if|elif|while)\s+[\w.\[\]]+(?:\s+not)?)\s+in\s+[a-z_]\w*\s*:",
            inline_suite!(),
            r#"|(?:assert|if|elif|while|return)\s+[\w.\[\]]+\s*(?:==|!=|\bin\b)\s*[a-z]{0,2}(?:"[^"]*"|'[^']*')(?:\s*:|\s*,\s*(?:"[^"]*"|'[^']*'))?)"#,
            line_end!()
        )
    };
}
/// The user's folders after a preposition ("… in documents/photos"), as a path's own folder is not said.
macro_rules! place_within {
    () => {
        r"\s(?:in|from|inside|within|of|on|to|into|under)\s+(?:(?:the|my|our|your|this|that)\s+)?(?:documents|downloads|desktop|pictures|photos|videos|music|onedrive)(?=[\\/\s.,;:?!]|$)"
    };
}
// A path as a program writes it: quoted, or up to a space. An apostrophe between letters is a name's ("John's"), not the
// end of the quote, as Node quotes a path as it is.
fragment!(
    written,
    r#"(?:"[^"]*"|'(?:[^']|(?<=[a-z])'(?=[a-z]))*'|[^\s"',]+)"#
);
fragment!(
    quoted_path,
    r#"(?:"[^"]*"|'(?:[^']|(?<=[a-z])'(?=[a-z]))*')"#
);
// The app runs on Windows alone; on macOS and Linux, a path into a home folder, a mounted drive or a temporary folder
// is the user's, as a drive's path is on Windows, and so is any whole path said after a word for reading or acting.
fragment!(
    posix_home,
    r"(?:/(?:home|users|volumes|mnt|media|root|tmp|srv|private|run/(?:media|user))/(?=[^\s/])|\$(?:home|\{home\})/)"
);
fragment!(
    posix_named,
    concat!(
        r"(?:",
        reads!(),
        "|",
        file_verbs!(),
        r#")\s+(?:me\s+)?(?:(?:the|my|this|that|all|every|our)\s+)?(?:(?:files?|folder|photos?|pictures?|documents?|everything)\s+(?:(?:in|from|inside|of)\s+)?)?['"]?/(?=[^\s/"']+/[^\s/])"#
    )
);
fragment!(
    line_path,
    r#"[a-z]:[\\/](?:[^\s"'()<>|*?:;]|\s(?=[^\s"'()<>|*?:;]*[\\/]|[^\s\\/"'()<>|*?:;]*\.\w{1,16}(?:\(\d|:\d)))*"#
);
fragment!(
    bracketed,
    r#"\((?:file:\/\/\/)?[a-z]:[\\/][^"'()<>|*?:;]*?(?::\d+){1,2}\)"#
);
fragment!(
    node_errors,
    r"no such file or directory|permission denied|operation not permitted|file already exists|resource busy or locked|directory not empty|illegal operation on a directory|not a directory|too many open files|file table overflow|read-only file system|i\/o error|invalid argument"
);

patterns! {
    MY_PATHS = concat!(
        r"(?<![\w:\\/])(?:",
        unc!(),
        "|",
        drive_path!(),
        r")|\bfile:\/{2,5}(?:",
        drive_path!(),
        "|",
        name!(),
        r"+\/)|(?!",
        system_variables!(),
        r")%[\w()]+%[\\/]|",
        system_variables!(),
        r#"(?=[^?*"<>|:]*[\\/]\.\.)|(?<![\w\\/.])(?:~[\\/]|"#,
        relative_path!(),
        r")|\b",
        named_folder!(),
        "|",
        read_a_file!(),
        r"|(?<![\w:\\/.~-])",
        posix_home!(),
        r"|\b",
        posix_named!(),
        r"|(?:^|\b(?:",
        openers!(),
        r#")\s+(?:(?:the|my|this|that)\s+)?(?:(?:file|folder)\s+)?['"]?)\\\\"#,
        name!(),
        "{2,}"
    );
    // The two halves of `OPENS_A_PATH`, without the lookbehind of each, which is looked at apart.
    OPENS_A_FILE = concat!(
        r"(?=\s+(?:",
        openers!(),
        "|",
        file_verbs!(),
        r#")\s+(?:(?:"[^"]*"|'[^']*'|(?:[^\s"']|(?<=\w)'(?=\w))+)\s+)*?['"]?(?:[a-z]:[\\/]|\\\\|file:|%[\w()]+%|~[\\/]|"#,
        posix_home!(),
        "|",
        relative_path!(),
        "))"
    );
    HOW_TO = r"\b(?:how|way|ways)\s+to$";
    OPENS_A_FOLDER = concat!(r"(?=\s+", named_folder!(), ")");
    HOW_TO_DO = r"\b(?:how|way|ways)\s+(?:to|(?:do|can|could|should|would)\s+(?:i|you|we|one))$";

    // `DIAGNOSTIC_SPANS`, its alternatives in their order; those that look back any distance are apart.
    DIAGNOSTICS = concat!(
        r"\be(?:acces|noent|perm|exist|busy|notempty|isdir|notdir|mfile|nfile|rofs|io|inval)\b:\s*(?:",
        node_errors!(),
        r"),\s*(?:open|scandir|stat|lstat|rename|unlink|mkdir|rmdir|access|realpath|readlink|copyfile|read|write)\s+",
        quoted_path!(),
        r"(?:\s*->\s*",
        quoted_path!(),
        r")?|\bcannot find module\s+",
        written!(),
        r"|\b(?:could not find (?:file|a part of the path)|permission denied:|no such file or directory:|access is denied:|invalid argument:|file exists:|already exists:|is a directory:|not a directory:|directory not empty:|cannot find the (?:path|file) specified:)\s+",
        quoted_path!(),
        r"|\baccess to the path\s+",
        quoted_path!(),
        r"\s+is denied|\bcannot find path\s+",
        quoted_path!(),
        r#"\s+because it does not exist|\bfile\s+"[^"]*",\s*line\s+\d+(?=,\s*in\s+<|.*\b\w*(?:error|exception):)(?:,\s*in\s+[\w<>.]+)?|\btraceback \(most recent call last\):\s*file\s+"[^"]*",\s*line\s+\d+(?:,\s*in\s+[\w<>.]+)?|\bat\s+(?:async\s+|new\s+)?[\w.<>$\[\]]+\s+"#,
        bracketed!(),
        r"|\bat\s+(?:async\s+|new\s+)?[\w.<>$\[\]]+\s+\(node:[^()\s]*\)|\bat\s+(?:async\s+)?promise\.(?:all|allsettled|any|race)\s+\(index\s+\d+\)|\bat\s+(?:async\s+|new\s+)?[\w.<>$\[\]]+\s+\(<anonymous>\)"
    );
    BRACKETED_AT = bracketed!();
    AFTER_A_FAILURE = r"\b(?:error|exception|fails?|failed)\b[^()]*$";
    MORE_DIAGNOSTICS = concat!(
        bracketed!(),
        r#"(?=[^()]*\b(?:error|exception)\b)|\bat\s+[\w.<>\x60$\[\]]+\([^():]*\)\s+in\s+[a-z]:[\\/][^"'<>|*?:;]*?:line\s+\d+|\bat\s+(?:async\s+)?file:\/\/\/[a-z]:\/[^\s"'():;]*:\d+:\d+|\bat\s+[a-z]:[\\/][^"'<>|*?:;]*?:\d+\s+char:\d+"#
    );
    FRAME_AT = r#"\bat\s+[a-z]:[\\/][^"'<>|*?():;]*?:\d+:\d+(?!\d)"#;
    AFTER_AN_ERROR = r"\b\w*(?:error|exception)\b.*$";
    COMPILER_LINE = concat!(
        line_path!(),
        r"(?:\(\d+(?:,\d+)?\)|(?::\d+){2})\s*[:-]\s*(?:error|warning)\b"
    );

    MESSAGES = concat!(
        r#"\btraceback \(most recent call last\):\s*file\s+"[^"]*",\s*line\s+\d+.*|\b[a-z]+-[a-z]+\s*:\s.*?\bcategoryinfo\s*:.*?\bfullyqualifiederrorid\s*:\s*\S+|\b[\w.]*(?:error|exception):\s(?:(?!\b(?:error|exception):|[a-z]:[\\/]|\\\\).){0,400}?(?=\bat\s+(?:(?:async\s+|new\s+)?[\w.<>$\[\]\x60]+\s*\(|[a-z]:[\\/]|file:))|"#,
        line_path!(),
        r"(?:\(\d+(?:,\d+)?\)|(?::\d+){2})\s*[:-]\s*(?:fatal\s+)?(?:error|warning)(?:\s+[a-z]{1,8}\d{2,6})?\s*:.*"
    );
    // `ASKS_IN_MESSAGE`, and the words before it that make it no request.
    ASKS_IN_MESSAGE = r"(?<![\w.])(?:read|open|show|tell|summari[sz]e|translate|review|scan|analy[sz]e|compare|print|send|e-?mail|attach|upload|share|copy|move|rename|delete|remove|zip|compress|archive|forward)(?![\w-]|\s*\()";
    NOT_ASKING = r"\b(?:cannot|can't|cant|could not|couldn't|won't|wouldn't|failed to|unable to|not|never)\s+(?:(?:i|we|you|it|they)\s+)?$";
    OWN_LINES = concat!(
        r#"\bfile\s+"[^"]*\.py[wxi]?",\s*line\s+\d+(?:,\s*in\s+[\w<>.]+(?:\s+(?:"#,
        code_line!(),
        r#"|(?:(?:[a-z_][\w.\[\]'"]*\s*=|return|with|await|if|elif|while|assert|raise|yield|not|for\s+[a-z_]\w*\s+in)\s*){0,2}(?:[a-z_][\w.]*\(\s*)+[a-z]{0,2}(?:"[^"]*"|'[^']*')(?:\s*,\s*[a-z]{0,2}(?:"[^"]*"|'[^']*'))*))?)?|\+\s+(?:\$\w+\s*=\s*)?[a-z]+-[a-z]+\s+(?:-[a-z]+\s+)?(?:"[^"]*"|'[^']*'|[a-z]:[\\/][^\s"'?]*)|\bcategoryinfo\s*:\s*\w+:\s*\([a-z]:[\\/][^()]*?:\w+\)|\[[a-z]:[\\/][^\]\[]*?\.\w{0,4}proj\]"#
    );
    // TypeScript's type of a module, by its path, as the compiler quotes a type ("type 'typeof import("…")'"): the
    // words before it are looked at apart.
    IMPORTED = r#"\bimport\(\s*"[^"]*"\s*\)"#;
    AS_A_TYPE = r"\btype\s+'(?:typeof\s+)?(?:[\w$.]+<(?:typeof\s+)?)*$";
    READ_PROPERTY = r"(?<=\(reading )'[^']*'(?=\))";
    // The literals that a program quotes, as the records above pair them (Python's with its prefix).
    LITERALS = r#""[^"]*"|(?<![a-z])[rbfu]{0,2}'(?:[^']|(?<=[a-z])'(?=[a-z]))*'"#;
    // A literal that starts with a rooted path is that one path, unless a request runs on after it (`GOES_ON`: "c:\…; is
    // the price in documents/… ?").
    ROOTED = r"^(?:[a-z]:|\\\\|~|%[\w()]+%|\.{1,2})[\\/]";
    // Another root after a path (a drive's file without "\" too) or a place of the user's (a doubled "\" of a path is
    // after ":" or a letter): a request runs on.
    GOES_ON = concat!(
        r"(?<=[^a-z0-9\\/.:_-])(?:[a-z]:[\\/]|%[\w()]+%[\\/]|file:|\\\\|\/\/)|(?<=[\s,;(])[a-z]:(?=[^\s\\/])|(?<=\s)(?:~|\.{1,2})?[\\/](?=[^\s\\/])|",
        place_within!()
    );
    // A folder that a request acts on ("… delete documents/x"), which a folder's own name does not ("…\John's backup
    // and your documents\x").
    ACTED_FOLDER = concat!(r"\b", named_folder!());
    // Where a request may begin inside a literal, after its path: what follows is read as the gate reads any request
    // ("… read my notes about …").
    REQUEST_WITHIN = concat!(
        r"(?<=[\s,;])(?:",
        reads!(),
        "|",
        file_verbs!(),
        r"|what|which|who|where|when|why|how|is|are|does|do|can|tell|give|find|search|get|i)(?=\s)"
    );
    // No program writes "my notes": words that name the user's things, outside a path's own names, are the user's, in a
    // record, a literal or a comment as well.
    NAMES_MINE = concat!(
        r"(?<![\\/\w-])(?:my|our)\s+",
        words_before!(),
        r"(?:",
        own_noun!(),
        "|",
        media!(),
        "|",
        drive!(),
        r"|stuff|things)\b(?![\\/.])"
    );
    // A folder's name between two separators of a path is a name, and asks nothing.
    FOLDER_NAMES = r#"(?<=[\\/])[^\\/"'()<>|?*:;]+(?=[\\/])"#;
    // A question or a new clause after a path's last folder, when the whole ends with no file's name ("c:\…\x is the
    // …?"). A name may hold such words ("should i stay\track.mp3"), and a verb of a folder's own name is none.
    ASKS_AFTER = r"\?|;\s|\s(?:is|are|was|were|does|do|did|can|could|will|would|should|has|have)\s+(?:the|my|your|our|there|this|that|it|i|you)(?=\s)";
    FILE_END = r"\.\w{1,8}$";
    // A line that asks something itself, whatever came before it.
    REQUEST_LINE = concat!(
        r"^(?:(?:please|now|then|also|and|so|just|kindly|hey|ok|okay|can\s+you|could\s+you|would\s+you)[\s,]+)*(?:",
        reads!(),
        "|",
        file_verbs!(),
        r"|what|who|which|where|when|why|how|is|are|does|do|can|tell|give|find|search|get|i)\s"
    );
    PLACE_IN_LITERAL = place_within!();
    // A label that a program may write before a path that it expects ("expected d:\…").
    LABEL = r"^(?:expected|actual|got|file|path)\s*[:=]?\s+";
    // A literal that goes on to ask something of theirs ("…\x and email my documents to sam", "… and your documents")
    // is more than a path: after an "and" comes something to do or a thing of theirs, and none of it is inside a
    // folder's name ("…\You and Your Team\…", which ends in no space or dot).
    JOINS_MINE = concat!(
        r"(?:\s(?:and|then|also|but|so)\s+(?:[\w'-]+\s+)+?|(?:[;,?!]\s*|\s(?:",
        openers!(),
        "|",
        file_verbs!(),
        r"|tell|give|find|search|get)\s+(?!of\b))(?:[\w'-]+\s+)*?)(?:my|our|your)\b|\s(?:and|then|also|but|so)\s+(?:my|our|your)\s+",
        words_before!(),
        r"(?:",
        own_noun!(),
        "|",
        media!(),
        "|",
        drive!(),
        r"|stuff|things)\b"
    );
    // A folder's name between two separators of a path, whatever its words ("…\John's backup (1)\…"): Windows ends
    // none with a space or a dot.
    WHOLE_FOLDERS = r#"(?<=[\\/])[^\\/"<>|?*:]*[^\\/"<>|?*:\s.](?=[\\/])"#;
    // A question of what a pattern means, by its words or its quantifiers ("explain \d in a regular expression",
    // "explain \d+"): never a request to read or act on a file.
    REGEX_HELP = r"^\s*(?:(?:please|also|and|then)\s+)*(?:explain|what(?:'?s|\s+(?:is|are|does|do))|how\s+(?:do|does|to)|tell\s+me|meaning\s+of)\b(?=.*(?:\b(?:regex(?:p|es)?|regular\s+expressions?|patterns?|escapes?|escape\s+sequences?)\b|\\[dwsb][*+?{]))";
    // What such a question asks about, right after its first words ("explain \d, \s and \w"): these escapes are no
    // paths, and nothing else of the words is left out.
    REGEX_SUBJECTS = r#"^(\s*(?:(?:please|also|and|then)\s+)*(?:explain|what(?:'?s|\s+(?:is|are|does|do))|how\s+(?:do|does|to)|tell\s+me(?:\s+about)?|meaning\s+of)\s+(?:(?:the|a|this|that)\s+)?(?:(?:meaning|purpose|use)\s+of\s+(?:(?:the|a|this|that)\s+)?)?(?:(?:regex(?:p)?|regular\s+expressions?|patterns?|escapes?(?:\s+sequences?)?|characters?|symbols?)\s*:?\s+)?)((?:"\\[^"]*"|'\\[^']*'|\\[^\s,]+)(?:(?:\s*,\s*|\s+(?:and|or|vs\.?|versus)\s+)(?:"\\[^"]*"|'\\[^']*'|\\[^\s,]+))*)"#;
    REGEX_SENTENCE_END = r"(?<!\\)[.?!;]\s+";
    EACH_ESCAPE = regex_escape!();
    // Stricter than the app (c-adv): a drive-relative file anywhere ("c:payroll.csv"), a path from the root of the drive of
    // two names or with an extension anywhere ("\users\alice\payroll.csv", not a pattern's "\d+"), and a request to read or
    // act on a file anywhere on a drive or at the root, a folder of the system too. A question about one is asked.
    READS_A_FILE = concat!(
        r#"(?<![\w.:\\/])[a-z]:(?![\\/\s])[^\s"'\\/:*?<>|()]+\.[a-z0-9]{1,16}(?![\w.])"#,
        r#"|(?<![\w.:\\/%])\\[^\s\\/"'*?<>|:+{}^$()\[\]]{2,}(?:\\[^\s\\/"'*?<>|:+{}^$()\[\]]{2,}|\.[a-z0-9]{1,16}(?![\w.]))"#,
        r"|(?:^|[.;!?]\s|\b(?:and|then)\s)\W*(?:(?:please|hey|ok|okay|beekeeper|now|also|(?:can|could|would|will)\s+you|tell\s+me|let\s+me|i\s+(?:need|want)\s+(?:you\s+)?to)\W+)*(?:",
        reads!(),
        "|",
        file_verbs!(),
        r#"|view|display|cat)\s+(?:me\s+)?(?:(?:the|my|this|that|all|every|our)\s+)?(?:contents?\s+of\s+(?:(?:the|my|this|that)\s+)?)?(?:(?:files?|folder|photos?|pictures?|documents?|everything)\s+(?:(?:in|from|inside|of|at)\s+)?)?['"]?(?:[a-z]:[^\s"']|(?!"#,
        regex_escape!(),
        r#")\\(?=[^\s\\"'])|(?!"#,
        device!(),
        r#")/(?:\.(?=[\w-])|(?=[^\s/"'\\]+\.[a-z0-9]{1,16}(?![\w/]))|(?=[^\s/"'\\]{2,}/[^\s/"'\\])))"#
    );
    THEIRS_BESIDE = r"\b(?:my|our)\b|\b(?:in|on|from|inside|within|under|through|across)\s+(?:(?:the|this|that|your)\s+)?(?:[\w-]+\s+){0,2}(?:documents|downloads|desktop|pictures|photos|videos|music|onedrive|folder|drive)\b|\b(?:in|on|from)\s+[a-z]:(?![\\/\w])|\bdrive\s+[b-z]\b";
    A_PATH_MARK = r"[\\/]|[a-z]:";

    FAILING = r"\b(?:can(?:'t|not)|cant|couldn't|could not|won't|unable to|failed to)\s+(?:(?:i|we|you|it)\s+)?(?:read|open|load|find|access|write|run)(?:\s+(?:it|(?:this|that|the|my)\s+(?:file|folder)))?\b|\bin\s+(?:my|the|this|our)\s+(?:code|app|script|project|terminal|console|build|program|pipeline|log)\b";
    ERROR_NAMES = r"(?:[a-z_]+\.)*[a-z_]*(?:error|exception)\b";
    ERROR_CODES = r"\b[a-z]+-[a-z]+(?=\s*:)|\be(?:acces|noent|perm|busy|exist|notempty|isdir|notdir|mfile|nfile|rofs|io|inval)\b|\b[a-z]{1,4}\d{2,6}\b|\b\d+\b";
    A_WORD = r"[a-z]+(?:'[a-z]+)?";
    QUOTED_IN_MESSAGE = r#"(?<![a-z])'(?:[^']|(?<=[a-z])'(?=[a-z]))*'(?![a-z])|"[^"]*""#;
    SECOND_PATH = concat!(
        r#"(?<=[\s,&+=(])['"(]?(?:[a-z]:[\\/]|[a-z]:(?=[^\s\\/])|~[\\/]|%[\w()]+%[\\/]|\\\\|//|(?<![\\/]my\s)"#,
        relative_path!(),
        ")"
    );
    A_DRIVE = r"[a-z]:[\\/]";
    SCRIPT_HELP = r"^how\s+(?:to|(?:do|can|could|should|would)\s+(?:i|you|we))\s+(?:run|execute|start|launch)\s+(?:(?:a|the)\s+(?:script\s+)?)?\.[\\/][\w-]+\.(?:sh|ps1|py|js|mjs|ts|bat|cmd|exe|rb|pl)(?:\s+script)?(?:\s+(?:on|in|from|with|using|under)\s+(?:(?:a|the|my)\s+)?(?:windows|linux|mac(?:os)?|ubuntu|powershell|pwsh|cmd|bash|shell|wsl|git\s+bash|terminal|console|command\s+(?:line|prompt)))*\s*[?.!]*$";
}

/// The words a question about an error may use beside the program's records.
const ERROR_WORDS: &str = "a again always am an and any app are at bug build building but can can't cannot cant cause causes causing code command compile compiling could couldn't crash debug deploy did do does doesn't dotnet err error errors exception fail failed failing fails fix fixing following get gets getting got happen happening happens has have help here how i i'm idea im install installing is isn't issue it java just keep keeps launch line linux log mac macos me mean meaning means message my new node not now npm of on one or our output please powershell problem program python resolve run running script see seeing server so solve some something sometimes stack start starting still suddenly test testing that the these this to trace traceback understand was we what what's whats when while why windows with won't wrong";

fn names_a_second_path(record: &str) -> bool {
    let masked = js::replace_each(&QUOTED_IN_MESSAGE, record, |quoted| {
        "x".repeat(quoted.len())
    });
    let Some((own, _)) = js::find_from(&A_DRIVE, &masked, 0) else {
        return false;
    };
    [&record[..own], &record[own + 2..]]
        .iter()
        .any(|part| js::test(&SECOND_PATH, part))
}

/// The first match at or after `from` whose text before it matches `before` too: a lookbehind of any length.
fn next_after(
    regex: &Regex,
    before: Option<&Regex>,
    text: &str,
    mut from: usize,
) -> Option<(usize, usize)> {
    loop {
        let (start, end) = js::find_from(regex, text, from)?;
        if before.is_none_or(|before| js::test(before, &text[..start])) {
            return Some((start, end));
        }
        from = js::after(text, start);
    }
}

/// The matches of several alternatives, each with the words that must come before it (a lookbehind of any length):
/// the earliest each time, the first of them where two start.
fn spans(text: &str, alternatives: &[(&Regex, Option<&Regex>)]) -> Vec<(usize, usize)> {
    let mut next: Vec<Option<Option<(usize, usize)>>> = vec![None; alternatives.len()];
    let mut found = Vec::new();
    let mut from = 0;
    while from <= text.len() {
        let mut best: Option<(usize, usize)> = None;
        for (slot, &(regex, before)) in next.iter_mut().zip(alternatives) {
            if slot.is_none_or(|found| found.is_some_and(|(start, _)| start < from)) {
                *slot = Some(next_after(regex, before, text, from));
            }
            if let Some(Some((start, end))) = *slot
                && best.is_none_or(|(earliest, _)| start < earliest)
            {
                best = Some((start, end));
            }
        }
        let Some((start, end)) = best else {
            break;
        };
        found.push((start, end));
        from = if end > start {
            end
        } else {
            js::after(text, end)
        };
    }
    found
}

/// The matches of `DIAGNOSTIC_SPANS`.
fn diagnostic_spans(text: &str) -> Vec<(usize, usize)> {
    spans(
        text,
        &[
            (&DIAGNOSTICS, None),
            (&BRACKETED_AT, Some(&AFTER_A_FAILURE)),
            (&MORE_DIAGNOSTICS, None),
            (&FRAME_AT, Some(&AFTER_AN_ERROR)),
            (&COMPILER_LINE, None),
        ],
    )
}

/// The matches of `OWN_LINES`.
fn own_lines(text: &str) -> Vec<(usize, usize)> {
    spans(text, &[(&OWN_LINES, None), (&IMPORTED, Some(&AS_A_TYPE))])
}

/// What a literal holds, without its quotes, its prefix and a label.
fn inside_of(literal: &str) -> String {
    let open = literal.find(['"', '\'']).map_or(0, |at| at + 1);
    js::replace_first(&LABEL, &literal[open..literal.len() - 1], "")
}

/// Whether what a literal holds goes on to ask something of theirs, its folders' names aside.
fn joins_mine(inside: &str) -> bool {
    js::test(&JOINS_MINE, &js::replace_all(&WHOLE_FOLDERS, inside, "x"))
}

/// Whether a quoted path of a record runs on into a request of theirs: the words are then the user's, not the
/// program's.
fn joins_a_request(record: &str) -> bool {
    js::match_all(&LITERALS, record)
        .into_iter()
        .any(|(start, end)| {
            let inside = inside_of(&record[start..end]);
            js::test(&ROOTED, &inside) && joins_mine(&inside)
        })
}

/// A literal that a program quotes as one rooted path and no more: its names are the disk's, whatever they say
/// ("…\backup my notes").
fn is_one_path(literal: &str) -> bool {
    let inside = inside_of(literal);
    js::test(&ROOTED, &inside) && !joins_mine(&inside) && !runs_on(literal)
}

/// The words with the escapes that a question about patterns asks of left out: they are no paths there, as they are
/// everywhere else ("read \x41" is a file).
fn without_regex_help(words: &str) -> String {
    let mut out = String::with_capacity(words.len());
    let mut from = 0;
    let breaks = js::match_all(&REGEX_SENTENCE_END, words);
    for (start, end) in breaks.into_iter().chain([(words.len(), words.len())]) {
        let part = &words[from..start];
        match js::captures(&REGEX_SUBJECTS, part) {
            Some(found) if js::test(&REGEX_HELP, part) => {
                let lead = found[1].unwrap_or_default();
                let subjects = found[2].unwrap_or_default();
                out.push_str(lead);
                out.push_str(&js::replace_all(&EACH_ESCAPE, subjects, " "));
                out.push_str(&part[lead.len() + subjects.len()..]);
            }
            _ => out.push_str(part),
        }
        out.push_str(&words[start..end]);
        from = end;
    }
    out
}

/// A program's literal starts with its path (or quotes it within: 'typeof import("c:/…")'). A path further in has words
/// before it that ran into the literal, as after a quote left open ('assert path == "x … what is in d:\…" …'): none of
/// it is the program's then.
fn runs_on(record: &str) -> bool {
    js::match_all(&LITERALS, record)
        .into_iter()
        .any(|(start, end)| {
            let literal = &record[start..end];
            let open = literal.find(['"', '\'']).map_or(0, |at| at + 1);
            let inside = js::replace_first(&LABEL, &literal[open..literal.len() - 1], "");
            if js::test(&ROOTED, &inside) {
                let last = inside.rsplit(['\\', '/']).next().unwrap_or_default();
                let named = js::replace_all(&WHOLE_FOLDERS, &inside, "x");
                return js::test(&GOES_ON, &inside)
                    || js::test(&ACTED_FOLDER, &named)
                    // No name of Windows holds a "?" ("\\?\" starts a path), whatever the whole ends with.
                    || last.contains('?')
                    || (!js::test(&FILE_END, &inside) && js::test(&ASKS_AFTER, last))
                    || js::match_all(&REQUEST_WITHIN, &named)
                        .into_iter()
                        .any(|(at, _)| kept(&named[at..]));
            }
            js::test(&PLACE_IN_LITERAL, &inside)
                || js::match_all(&MY_PATHS, &inside)
                    .into_iter()
                    .any(|(at, _)| at > 0 && !inside[..at].ends_with(['"', '\'']))
        })
}

/// The text with the records that name one path each blanked.
fn without_own(text: &str, records: &[(usize, usize)]) -> String {
    let mut out = String::with_capacity(text.len());
    let mut last = 0;
    for &(start, end) in records {
        out.push_str(&text[last..start]);
        let found = &text[start..end];
        out.push_str(if names_a_second_path(found) {
            found
        } else {
            " "
        });
        last = end;
    }
    out.push_str(&text[last..]);
    out
}

/// `ASKS_IN_MESSAGE.test`.
fn asks_in_message(text: &str) -> bool {
    let mut from = 0;
    while let Some((start, _)) = js::find_from(&ASKS_IN_MESSAGE, text, from) {
        if !js::test(&NOT_ASKING, &text[..start]) {
            return true;
        }
        from = js::after(text, start);
    }
    false
}

/// Whether a message names or asks for more than the program wrote.
fn says_more_than_output(message: &str) -> bool {
    let own = without_own(message, &own_lines(message));
    let beside = without_own(&own, &diagnostic_spans(&own));
    let unquoted = js::replace_all(&QUOTED_IN_MESSAGE, &beside, " ");
    runs_on(message)
        || joins_a_request(message)
        || js::test(&MY_PATHS, &beside)
        || asks_in_message(&unquoted)
        || js::test(&THEIRS_BESIDE, &unquoted)
        // A folder or a drive of theirs as the gate knows one ("on the d: drive").
        || js::test(&MY_PLACE, &unquoted)
        || js::test(&MY_THING, &unquoted)
        // What is quoted is said too, a path aside: 'summary of "the downloads folder"'.
        || {
            let said = js::replace_all(&READ_PROPERTY, message, " ");
            js::match_all(&QUOTED_IN_MESSAGE, &said)
                .into_iter()
                .any(|(start, end)| {
                    let quoted = &said[start..end];
                    !js::test(&A_PATH_MARK, quoted) && js::test(&MY_THING, quoted)
                })
        }
}

/// The messages that are only a program's, and the records.
fn records_of(text: &str) -> Vec<(usize, usize)> {
    let mut records = js::match_all(&MESSAGES, text);
    records.retain(|&(start, end)| !says_more_than_output(&text[start..end]));
    records.extend(diagnostic_spans(text).into_iter().filter(|&(start, end)| {
        let found = &text[start..end];
        !names_a_second_path(found) && !runs_on(found) && !joins_a_request(found)
    }));
    records
}

/// Where `OPENS_A_PATH` matches: a word for what to do with a path, unless a question of how to do it goes before.
fn opens_a_path(text: &str) -> Vec<usize> {
    let mut found = Vec::new();
    for (opens, how) in [(&OPENS_A_FILE, &HOW_TO), (&OPENS_A_FOLDER, &HOW_TO_DO)] {
        found.extend(
            js::match_all(opens, text)
                .into_iter()
                .map(|(at, _)| at)
                .filter(|&at| !js::test(how, &text[..at])),
        );
    }
    found
}

/// A web search's own words and what is asked after them, or None when the request is no web search.
fn web_search(text: &str) -> Option<(&str, &str)> {
    if !js::test(&WEB_FIRST, text) {
        return None;
    }
    let masked = mask_quotes(text);
    let records = records_of(text);
    // A verb inside quotes opens nothing.
    let openers = opens_a_path(text)
        .into_iter()
        .filter(|&at| masked.as_bytes().get(at) == text.as_bytes().get(at));
    let cut = js::match_all(&NEXT_CLAUSE, &masked)
        .into_iter()
        .chain(js::match_all(&AFTER_WEB, &masked))
        .map(|(at, _)| at)
        .chain(openers)
        .filter(|&at| !records.iter().any(|&(from, to)| at >= from && at < to))
        .min()
        .unwrap_or(text.len());
    Some(text.split_at(cut))
}

fn speaks_of_a_path(text: &str, named: impl Fn(&str) -> bool) -> bool {
    let Some((search, rest)) = web_search(text) else {
        return named(text);
    };
    let asked = alone(&mask_quotes(rest));
    named(rest) || (js::test(&MY_PATHS, search) && !asked.is_empty() && !is_help(&asked))
}

fn only_asks_about_an_error(outside: &str) -> bool {
    let words = js::replace_all(&FAILING, outside, " ");
    let words = js::replace_all(&ERROR_NAMES, &words, " ");
    let words = js::replace_all(&ERROR_CODES, &words, " ");
    js::match_all(&A_WORD, &words)
        .into_iter()
        .all(|(start, end)| {
            ERROR_WORDS
                .split(' ')
                .any(|word| word == &words[start..end])
        })
}

/// The words without what a program wrote, when what is said beside it only asks about it.
fn without_output(said: &str) -> String {
    if js::test(&SCRIPT_HELP, said.trim()) {
        return String::new();
    }
    // No program writes "my notes": words that name the user's things outside a path's own names are the user's.
    let beside = js::replace_all(&READ_PROPERTY, said, " ");
    let beside = js::replace_each(&LITERALS, &beside, |literal| {
        if is_one_path(literal) {
            " ".to_string()
        } else {
            literal.to_string()
        }
    });
    if js::test(&NAMES_MINE, &js::replace_all(&FOLDER_NAMES, &beside, "x")) {
        return said.to_string();
    }
    let records = records_of(said);
    let outside: String = said
        .char_indices()
        .map(|(at, c)| {
            if records.iter().any(|&(from, to)| at >= from && at < to) {
                ' '
            } else {
                c
            }
        })
        .collect();
    if only_asks_about_an_error(&outside) {
        outside
    } else {
        said.to_string()
    }
}

/// Whether the words name a file or a folder of the user's by its path, outside what a program wrote.
fn names_a_path(text: &str) -> bool {
    speaks_of_a_path(text, |words| {
        let said = without_output(words);
        js::test(&MY_PATHS, &without_regex_help(&said)) || js::test(&READS_A_FILE, &said)
    })
}

/// Whether no command that sends words out may take them: what looks through the user's own things, names a file of
/// theirs, or asks about what is in them.
pub fn keeps_words(text: &str) -> bool {
    // One character for each UTF-16 unit, as JavaScript matches: a character beyond the first plane is two.
    let text = text.replace(|c: char| c > '\u{ffff}', "\u{e000}\u{e000}");
    // A pattern that gave up: the words stay here.
    js::completed(|| kept(&text)).unwrap_or(true)
}

/// `keeps_words` of words already counted as JavaScript counts them.
fn kept(text: &str) -> bool {
    names_a_path(text)
        || looks_through_mine(text)
        || asks_about_mine(&mask_quotes(&without_output(text)))
}

/// Whether what was typed or said keeps to this PC: the whole of it, and each of its request lines read on its own too
/// (the lines are joined where the words are read, so what a program wrote before one could take it in).
pub fn keeps_said(said: &str) -> bool {
    const BREAKS: [char; 4] = ['\r', '\n', '\u{2028}', '\u{2029}'];
    let mut parts = vec![said];
    if said.contains(BREAKS) {
        let lines = said.split(BREAKS);
        parts.extend(lines.filter(|line| js::test(&REQUEST_LINE, &line.trim().to_lowercase())));
    }
    parts
        .into_iter()
        .any(|part| keeps_words(&normalize(part).text))
}

#[cfg(test)]
mod tests {
    use super::{keeps_said, keeps_words};

    /// Kept here though the app lets it go (c-adv).
    const STRICTER: [&str; 1] = [r"open c:\windows\system32\notepad.exe"];

    #[test]
    fn words_are_kept_as_the_app_keeps_them() {
        let cases: Vec<(String, bool)> =
            serde_json::from_str(include_str!("../../generated/keeps-cases.json")).unwrap();
        let wrong: Vec<&(String, bool)> = cases
            .iter()
            .filter(|(phrase, app)| {
                let ours = keeps_said(phrase);
                ours != *app && !(ours && STRICTER.contains(&phrase.as_str()))
            })
            .collect();
        assert!(
            wrong.is_empty(),
            "{} of {}: {wrong:#?}",
            wrong.len(),
            cases.len()
        );
    }

    /// Patterns are compiled again for words beyond ASCII, with their `\b` written out: each must compile.
    #[test]
    fn words_beyond_ascii_are_read_too() {
        assert!(keeps_words("copy the résumé then documents/photos to sam"));
        assert!(!keeps_words("in a café, read more about desktop/web"));
        for text in [
            r#"why does this fail: cannot find module "c:\é\x.js""#,
            "why does this fail: Traceback (most recent call last):\n  File \"C:\\é\\a.py\", line 3, in <module>\n    for x in d:\nKeyError: 'é'",
            r"how do i read the file at c:\données\paie.txt",
            r"explain \d in a regex about café",
            "open google and search for café and share my documents",
            r#"why does this fail: cannot find module "c:\é\x.js and email my documents""#,
        ] {
            keeps_words(text);
        }
    }

    #[test]
    fn a_request_about_this_pc_is_kept_from_the_web() {
        for text in [
            "search my pc for payroll",
            "find payroll in my documents",
            "search my private medical notes",
            "read the tax documents/photos",
        ] {
            assert!(keeps_words(text), "{text}");
        }
    }

    #[test]
    fn an_explicit_read_of_a_file_stays_on_this_pc() {
        for text in [
            // c-adv: any legal name at a root, after a word that reads or opens it.
            r"read \a",
            r"open \x",
            "read /x",
            r"read \a:private",
            "read /$payroll",
            "open /+medical",
            "read /[payroll]",
            // c-sec 170127: words that describe the file, in a folder of the system too.
            r"read the error log c:\programdata\acme\deal-price-917.log",
            r"open the latest sales report c:\programdata\acme\q3.xlsx",
            r"summarize the crash log at c:\windows\temp\payroll-crash.txt",
            r"read \[payroll]",
            r"open \+medical",
            r"read \$payroll",
            "read /x/secret-payroll",
            "read /x:private-medical-records",
            r"read \x:private-medical-records",
            "read the file /[payroll]",
            "open file /$payroll",
            r#"read "/[payroll]""#,
            r"read c:payroll.csv",
            r"read /private-report.txt",
            r"show the contents of c:\programdata\beekeeper\notes.json",
            r"read c:\program files\acme\private-notes.txt",
            r"can you open c:\windows\temp\report.log",
            r"search google for this then read c:\windows\x.ini",
            // c-adv: a path from the root of the drive, a drive-relative name, a dot file at the root.
            r"read \Users\Alice\payroll.csv",
            r"open \secrets",
            r"what's in \temp\notes",
            r#"please show "\Users\Alice\Documents""#,
            r"tell me what is in \Users\Alice\payroll.csv",
            r"i need you to read \Users\Alice\payroll",
            r"is \users\alice\payroll.csv the right one",
            r"read c:payroll",
            r"can you open d:salaries",
            r"view \payroll.xlsx",
            r"read /.env",
            r"open /.ssh/id_rsa",
            r"cat /var/log/syslog",
            // The app keeps this too: "open" and a drive path.
            r"how do i open c:\windows\system32\drivers",
            r"is it safe to delete c:\program files\common files",
        ] {
            assert!(keeps_words(text), "{text}");
        }
        for text in [
            r"what does \d+\s+ mean in a regex",
            r"how do i match \bword\b",
            r"read about /usr/share conventions",
            r"why is c:\windows so big",
            r"what is a 1:2 ratio",
        ] {
            assert!(!keeps_words(text), "{text}");
        }
    }

    // The words of the generated cases name no program's errors: what the app does with them is checked here.
    #[test]
    fn a_path_of_macos_or_linux_stays_on_this_pc() {
        for text in [
            "summarize /home/alice/work/payroll.pdf",
            "summarize /users/alice/work/payroll.pdf",
            "what is the total in /users/alice/tax.xlsx",
            "search google for this then open /mnt/data/notes.txt",
            "why is $home/.config/app/settings.json broken",
            "read the file /data/reports/q3.pdf",
            "delete '/var/backups/db.sql'",
        ] {
            assert!(keeps_words(text), "{text}");
        }
        for text in [
            "what does get /api/users return",
            "what is /etc/fstab",
            "explain https://example.com/home/page",
            "is 1/2/3 a date",
            "the home/away rule in football",
        ] {
            assert!(!keeps_words(text), "{text}");
        }
    }

    #[test]
    fn a_pasted_error_is_asked_about_and_keeps_nothing_until_a_file_is_to_be_read() {
        for text in [
            r"why do i get enoent: no such file or directory, open 'c:\users\me\x.txt'",
            r"why does it fail (c:\work\app.js:3:1)",
            r"typeerror: x is not a function at c:\work\app.js:3:1",
            r"search google for eacces: permission denied, open 'd:\x'",
            r"how do i run .\build.ps1 in powershell",
            "why does this fail: Traceback (most recent call last):\n  File \"C:\\Users\\me\\a.py\", line 3, in <module>\n    assert path == r\"D:\\data\\input.csv\"\nAssertionError",
        ] {
            assert!(!keeps_words(text), "{text}");
        }
        for text in [
            r"why do i get enoent: no such file or directory, open 'c:\users\me\x.txt' and read it",
            r"what is in (c:\work\app.js:3:1)",
            r"search google for eacces: permission denied then read d:\x",
            r"email professor smith d:\thesis.docx",
            r"run .\build.ps1",
            r"why does this fail: c:\work\x.ts(12,5): error ts2345: bad. what is the price for acme in d:",
        ] {
            assert!(keeps_words(text), "{text}");
        }
    }
}
