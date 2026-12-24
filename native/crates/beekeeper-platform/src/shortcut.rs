//! What a Start menu shortcut (`.lnk`, MS-SHLLINK) starts, as `leadOfShortcut` of `system/apps.ts` tells it, so that one
//! that starts something else than it did when it was listed is not opened.

use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::Path;

use beekeeper_core::actions::{ErrorKind, SystemError};
use beekeeper_core::apps::InstalledApp;

const HEADER: usize = 0x4C;
const HAS_ID_LIST: u32 = 0x1;
const HAS_LINK_INFO: u32 = 0x2;
/// The first of the flags of the five strings: name, relative path, working folder, arguments and icon.
const HAS_NAME: u32 = 0x4;
const IS_UNICODE: u32 = 0x80;
const HAS_ENVIRONMENT: u32 = 0x200;
const ENVIRONMENT_BLOCK: u32 = 0xA000_0001;
const INSTALLER_BLOCK: u32 = 0xA000_0006;

/// Programs that start whatever their arguments say (`appPrograms.ts`).
const STARTS_WHAT_IT_IS_TOLD: [&str; 16] = [
    "explorer",
    "rundll32",
    "regsvr32",
    "mshta",
    "wscript",
    "cscript",
    "msiexec",
    "forfiles",
    "pcalua",
    "runas",
    "schtasks",
    "wmic",
    "msbuild",
    "installutil",
    "cmstp",
    "control",
];

struct Link<'a> {
    /// The ID list, which the shell follows.
    ids: &'a [u8],
    directory: bool,
    target: Option<String>,
    arguments: String,
    /// What an installer's advertised shortcut names.
    advertised: String,
}

/// What the shortcut at `path` starts now, to be compared with what it starts later.
pub fn listed(path: &Path) -> String {
    std::fs::read(path).map_or_else(|_| "unread".to_string(), |bytes| lead(&bytes))
}

/// Refuses a shortcut that is gone, or that starts something else than it did when it was listed.
pub fn checked(app: &InstalledApp) -> Result<(), SystemError> {
    let path = Path::new(&app.target);
    if !path.exists() {
        return Err(SystemError::new(
            ErrorKind::NotFound,
            format!("The shortcut for {} no longer exists.", app.name),
        ));
    }
    if app.lead.as_ref().is_some_and(|lead| *lead != listed(path)) {
        return Err(SystemError::new(
            ErrorKind::Failed,
            format!(
                "The shortcut for {} leads somewhere else than it did, so it was not opened.",
                app.name
            ),
        ));
    }
    Ok(())
}

fn hash(bytes: &[u8]) -> u64 {
    let mut hasher = DefaultHasher::new();
    bytes.hash(&mut hasher);
    hasher.finish()
}

fn lead(bytes: &[u8]) -> String {
    let Some(link) = parse(bytes) else {
        return format!("unread {:x}", hash(bytes));
    };
    let starts = match &link.target {
        Some(target) => starts(target, &link.arguments, link.directory),
        // Only the ID list says (a system place, an address): any change of it or of the arguments counts.
        None => format!("list {:x} {}", hash(link.ids), link.arguments),
    };
    format!("{starts}|{}|{}", link.advertised, last_item(link.ids))
}

/// The program that a target is, whether its arguments say what it runs, and whether it opens a web app in it.
fn starts(target: &str, arguments: &str, directory: bool) -> String {
    if directory {
        return "folder".to_string();
    }
    let file = target.rsplit(['\\', '/']).next().unwrap_or_default();
    let file = file.trim().to_lowercase();
    let (stem, ending) = file.rsplit_once('.').unwrap_or((&file, ""));
    let program = match ending {
        "exe" => stem,
        "bat" | "cmd" => "cmd",
        // A script or a document, which another program opens.
        _ => return format!("document {ending}"),
    };
    // A shell runs what it is told, but for PowerShell 7 as its own Start menu shortcut starts it.
    let told = STARTS_WHAT_IT_IS_TOLD.contains(&program)
        || matches!(program, "cmd" | "powershell")
        || (program == "pwsh" && !(ending == "exe" && runs_nothing(arguments)));
    format!("{program} {told} {}", web_app(arguments))
}

fn runs_nothing(arguments: &str) -> bool {
    match arguments.split_whitespace().collect::<Vec<_>>().as_slice() {
        [] => true,
        [flag, "~"] => flag.eq_ignore_ascii_case("-WorkingDirectory"),
        _ => false,
    }
}

/// The switches by which a shortcut opens a web app in a browser of Chromium.
fn web_app(arguments: &str) -> bool {
    arguments
        .to_lowercase()
        .split(|c: char| c.is_whitespace() || c == '"')
        .filter_map(|word| {
            word.strip_prefix("--")
                .or_else(|| word.strip_prefix(['-', '/']))
        })
        .any(|switch| switch.starts_with("app=") || switch.starts_with("app-id="))
}

/// The name of the file at the end of the ID list, else a mark of its last item.
fn last_item(ids: &[u8]) -> String {
    let mut at = 0;
    let mut last: &[u8] = &[];
    while let Some(size) = u16_at(ids, at).filter(|&size| size > 2) {
        let Some(item) = ids.get(at..at + usize::from(size)) else {
            break;
        };
        last = item;
        at += item.len();
    }
    // A file's item: its class, a spare byte, the size, the time, the attributes and then the name.
    match (last.get(2), last.get(14..)) {
        (Some(&class), Some(name)) if class & 0x70 == 0x30 => {
            let name = if class & 0x04 != 0 {
                wide(name)
            } else {
                narrow(name)
            };
            name.to_lowercase()
        }
        _ => format!("{:x}", hash(last)),
    }
}

fn u16_at(bytes: &[u8], at: usize) -> Option<u16> {
    let bytes = bytes.get(at..at.checked_add(2)?)?;
    Some(u16::from_le_bytes(bytes.try_into().ok()?))
}

fn u32_at(bytes: &[u8], at: usize) -> Option<u32> {
    let bytes = bytes.get(at..at.checked_add(4)?)?;
    Some(u32::from_le_bytes(bytes.try_into().ok()?))
}

/// Text of one byte a character, up to a zero.
fn narrow(bytes: &[u8]) -> String {
    let end = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
    String::from_utf8_lossy(&bytes[..end]).into_owned()
}

/// UTF-16 text, up to a zero.
fn wide(bytes: &[u8]) -> String {
    let units: Vec<u16> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|&pair| u16::from_le_bytes(pair))
        .take_while(|&unit| unit != 0)
        .collect();
    String::from_utf16_lossy(&units)
}

fn parse(bytes: &[u8]) -> Option<Link<'_>> {
    if u32_at(bytes, 0)? as usize != HEADER {
        return None;
    }
    let flags = u32_at(bytes, 20)?;
    let directory = u32_at(bytes, 24)? & 0x10 != 0;
    let mut at = HEADER;
    let mut ids: &[u8] = &[];
    if flags & HAS_ID_LIST != 0 {
        let size = usize::from(u16_at(bytes, at)?);
        ids = bytes.get(at + 2..at + 2 + size)?;
        at += 2 + size;
    }
    let mut local = None;
    if flags & HAS_LINK_INFO != 0 {
        let size = u32_at(bytes, at)? as usize;
        local = info_path(bytes.get(at..at.checked_add(size)?)?);
        at += size;
    }
    let mut strings: [String; 5] = Default::default();
    for (n, string) in strings.iter_mut().enumerate() {
        if flags & (HAS_NAME << n) == 0 {
            continue;
        }
        let each = if flags & IS_UNICODE != 0 { 2 } else { 1 };
        let length = usize::from(u16_at(bytes, at)?) * each;
        let text = bytes.get(at + 2..at + 2 + length)?;
        *string = if each == 2 { wide(text) } else { narrow(text) };
        at += 2 + length;
    }
    let [_, relative, _, arguments, _] = strings;
    let (mut environment, mut advertised) = (String::new(), String::new());
    while let Some(size) = u32_at(bytes, at).filter(|&size| size >= 8) {
        let block = bytes.get(at..at.checked_add(size as usize)?)?;
        // The text of these blocks: 260 bytes of the one kind, then 520 of UTF-16.
        let text = || {
            let unicode = block.get(268..).map(wide).unwrap_or_default();
            if unicode.is_empty() {
                block.get(8..).map(narrow).unwrap_or_default()
            } else {
                unicode
            }
        };
        match u32_at(block, 4)? {
            ENVIRONMENT_BLOCK if flags & HAS_ENVIRONMENT != 0 => environment = text(),
            INSTALLER_BLOCK => advertised = text(),
            _ => {}
        }
        at += block.len();
    }
    let target = [Some(environment), local, Some(relative)]
        .into_iter()
        .flatten()
        .find(|target| !target.is_empty());
    Some(Link {
        ids,
        directory,
        target,
        arguments,
        advertised,
    })
}

/// The path that a LinkInfo gives: on a drive, or on a share.
fn info_path(info: &[u8]) -> Option<String> {
    let unicode = u32_at(info, 4)? >= 0x24;
    let flags = u32_at(info, 8)?;
    // The offsets of a text, narrow and UTF-16.
    let text = |narrow_at: usize, wide_at: usize| {
        let offset = u32_at(info, if unicode { wide_at } else { narrow_at })? as usize;
        info.get(offset..).map(if unicode { wide } else { narrow })
    };
    let base = if flags & 0x1 != 0 {
        text(0x10, 0x1C)?
    } else if flags & 0x2 != 0 {
        let network = info.get(u32_at(info, 0x14)? as usize..)?;
        let share = network.get(u32_at(network, 8)? as usize..)?;
        format!("{}\\", narrow(share))
    } else {
        return None;
    };
    Some(base + &text(0x18, 0x20)?)
}
