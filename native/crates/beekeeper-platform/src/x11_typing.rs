//! Typing into the window that has the keyboard on X11: its characters are put on unused keys, whatever the layout, and
//! pressed through XTest.

use std::thread;
use std::time::Duration;

use beekeeper_core::dictation::controller::Target;
use beekeeper_core::dictation::{Key, keys, privileged};
use x11rb::connection::Connection;
use x11rb::protocol::res::{ClientIdMask, ClientIdSpec, ConnectionExt as _};
use x11rb::protocol::xproto::{
    Atom, AtomEnum, ConnectionExt as _, KEY_PRESS_EVENT, KEY_RELEASE_EVENT, Keycode, Window,
};
use x11rb::protocol::xtest::ConnectionExt as _;
use x11rb::rust_connection::RustConnection;

use crate::typing::{TypingSystem, press_each};

const XK_RETURN: u32 = 0xff0d;
const XK_TAB: u32 = 0xff09;
/// How long the keys of the shortcut may stay down before the typing is given up.
const HELD_MS: u64 = 1500;
const HELD_LOOK_MS: u64 = 25;
/// Time for the window to take a new keyboard mapping, and between two keys.
const MAPPED: Duration = Duration::from_millis(12);
const BETWEEN: Duration = Duration::from_millis(2);

pub(crate) struct X11Typing {
    connection: RustConnection,
    root: Window,
    active: Atom,
    pid: Atom,
    /// Whether the server tells a client's process (XRes 1.2).
    client_ids: bool,
    /// Shift, Control, Mod1 and Mod4: what would turn typing into shortcuts.
    modifiers: Vec<Keycode>,
}

impl X11Typing {
    pub(crate) fn new() -> Option<X11Typing> {
        if std::env::var_os("XDG_SESSION_TYPE").is_some_and(|kind| kind == "wayland") {
            return None;
        }
        let (connection, number) = x11rb::connect(None).ok()?;
        let root = connection.setup().roots.get(number)?.root;
        let atom = |name: &str| {
            let reply = connection.intern_atom(false, name.as_bytes()).ok()?.reply();
            reply.ok().map(|reply| reply.atom)
        };
        let (active, pid) = (atom("_NET_ACTIVE_WINDOW")?, atom("_NET_WM_PID")?);
        let client_ids = connection
            .res_query_version(1, 2)
            .ok()
            .and_then(|c| c.reply().ok())
            .is_some_and(|version| (version.server_major, version.server_minor) >= (1, 2));
        let mapping = connection.get_modifier_mapping().ok()?.reply().ok()?;
        let each = usize::from(mapping.keycodes_per_modifier());
        // Of the eight modifiers: Shift (0), Control (2), Mod1 (3, Alt) and Mod4 (6, Super).
        let modifiers = [0, 2, 3, 6]
            .iter()
            .flat_map(|&m| mapping.keycodes.iter().skip(m * each).take(each))
            .copied()
            .filter(|&code| code != 0)
            .collect();
        Some(X11Typing {
            connection,
            root,
            active,
            pid,
            client_ids,
            modifiers,
        })
    }

    fn window_of(&self, window: Window, property: Atom) -> Option<u32> {
        self.connection
            .get_property(false, window, property, AtomEnum::ANY, 0, 1)
            .ok()?
            .reply()
            .ok()?
            .value32()?
            .next()
    }

    /// The process of the window or of the nearest window around it that says one.
    fn process(&self, mut window: Window) -> u32 {
        while window != 0 && window != self.root {
            if let Some(pid) = self.window_of(window, self.pid) {
                return pid;
            }
            window = match self
                .connection
                .query_tree(window)
                .ok()
                .and_then(|c| c.reply().ok())
            {
                Some(tree) => tree.parent,
                None => break,
            };
        }
        0
    }

    /// The process of the client that made the window, as the server knows it from the connection (XRes).
    fn client_process(&self, window: Window) -> Option<u32> {
        let spec = ClientIdSpec {
            client: window,
            mask: ClientIdMask::LOCAL_CLIENT_PID,
        };
        let reply = self
            .connection
            .res_query_client_ids(&[spec])
            .ok()?
            .reply()
            .ok()?;
        reply
            .ids
            .iter()
            .find(|id| id.spec.mask == ClientIdMask::LOCAL_CLIENT_PID)
            .and_then(|id| id.value.first().copied())
    }

    /// Whether no words may go to the window (`privileged`): so too when its program cannot be told.
    fn keeps_out(&self, window: Window) -> bool {
        // The server's word for the process where it has one: a window's own can be wrong or missing.
        let pid = if self.client_ids {
            self.client_process(window)
        } else {
            Some(self.process(window))
        };
        let Some(pid) = pid.filter(|&pid| pid > 0) else {
            return true;
        };
        let file = |name| std::fs::read(format!("/proc/{pid}/{name}")).unwrap_or_default();
        let own = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
        privileged(
            &own,
            &String::from_utf8_lossy(&file("status")),
            &file("cmdline"),
        )
    }

    fn held(&self) -> bool {
        let Some(keymap) = self
            .connection
            .query_keymap()
            .ok()
            .and_then(|c| c.reply().ok())
        else {
            return false;
        };
        self.modifiers
            .iter()
            .any(|&code| keymap.keys[usize::from(code / 8)] & (1 << (code % 8)) != 0)
    }

    /// The keys that have no symbol, and how many symbols each may have.
    fn spare(&self) -> Option<(Vec<Keycode>, u8)> {
        let setup = self.connection.setup();
        let (first, last) = (setup.min_keycode, setup.max_keycode);
        let mapping = self
            .connection
            .get_keyboard_mapping(first, last - first + 1)
            .ok()?
            .reply()
            .ok()?;
        let each = usize::from(mapping.keysyms_per_keycode);
        let spare = mapping
            .keysyms
            .chunks(each.max(1))
            .enumerate()
            .filter(|(_, symbols)| symbols.iter().all(|&s| s == 0))
            .filter_map(|(n, _)| u8::try_from(n).ok().and_then(|n| first.checked_add(n)))
            .collect::<Vec<_>>();
        (!spare.is_empty()).then_some((spare, mapping.keysyms_per_keycode))
    }

    /// Gives the key the symbol (0 takes it away), in every level, so that no modifier changes it.
    fn map(&self, code: Keycode, symbol: u32, each: u8) -> Option<()> {
        let symbols = vec![symbol; usize::from(each)];
        self.connection
            .change_keyboard_mapping(1, code, each, &symbols)
            .ok()?;
        Some(())
    }

    /// Waits until the server has done what was asked.
    fn synced(&self) -> Option<()> {
        self.connection.get_input_focus().ok()?.reply().ok()?;
        Some(())
    }

    fn press(&self, code: Keycode) -> Option<()> {
        for event in [KEY_PRESS_EVENT, KEY_RELEASE_EVENT] {
            self.connection
                .xtest_fake_input(event, code, 0, x11rb::NONE, 0, 0, 0)
                .ok()?;
        }
        self.connection.flush().ok()
    }
}

fn symbol(key: Key) -> u32 {
    match key {
        Key::Enter => XK_RETURN,
        Key::Tab => XK_TAB,
        // Latin-1 is its own symbol; the rest of Unicode is marked as such.
        Key::Char(c @ (' '..='~' | '\u{a0}'..='\u{ff}')) => u32::from(c),
        Key::Char(c) => 0x0100_0000 | u32::from(c),
    }
}

impl TypingSystem for X11Typing {
    fn front(&mut self) -> Option<Target> {
        let window = self
            .window_of(self.root, self.active)
            .filter(|&w| w != 0)
            .or_else(|| {
                // No window manager says which: the one that has the keyboard.
                let focus = self.connection.get_input_focus().ok()?.reply().ok()?.focus;
                (focus > 1 && focus != self.root).then_some(focus)
            })?;
        Some(Target {
            id: u64::from(window),
            pid: self.process(window),
        })
    }

    fn blocks_input(&mut self, target: &Target) -> bool {
        // The keys go where the keyboard is: the active window, and whichever has the focus.
        let focus = self
            .connection
            .get_input_focus()
            .ok()
            .and_then(|c| c.reply().ok())
            .map(|reply| reply.focus)
            .filter(|&focus| focus > 1 && focus != self.root);
        let active = u32::try_from(target.id).ok();
        active
            .into_iter()
            .chain(focus)
            .any(|window| self.keeps_out(window))
    }

    fn type_text(&mut self, text: &str, go_on: &dyn Fn() -> bool) -> usize {
        for waited in (0..).step_by(HELD_LOOK_MS as usize) {
            if !self.held() {
                break;
            }
            if waited >= HELD_MS {
                return 0;
            }
            thread::sleep(Duration::from_millis(HELD_LOOK_MS));
        }
        let Some((spare, each)) = self.spare() else {
            return 0;
        };
        let keys = keys(text);
        let mut typed = 0;
        // As many at once as there are spare keys: the window takes the new mapping once.
        for batch in keys.chunks(spare.len()) {
            if !go_on() {
                break;
            }
            let mapped = batch.iter().zip(&spare).try_for_each(|((key, _), &code)| {
                key.map_or(Some(()), |key| self.map(code, symbol(key), each))
            });
            if mapped.and_then(|()| self.synced()).is_none() {
                break;
            }
            thread::sleep(MAPPED);
            // The window or the microphone may change within a batch: asked again before every key.
            let pressed = press_each(
                batch,
                go_on,
                |at| {
                    self.press(spare[at])?;
                    thread::sleep(BETWEEN);
                    Some(())
                },
                &mut typed,
            );
            thread::sleep(MAPPED);
            if pressed.is_none() {
                break;
            }
        }
        for &code in spare.iter().take(keys.len()) {
            let _ = self.map(code, 0, each);
        }
        let _ = self.connection.flush();
        typed
    }
}
