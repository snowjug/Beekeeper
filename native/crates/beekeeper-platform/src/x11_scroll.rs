//! Scroll capture on X11: the windows of the screen under the pointer, the mouse wheel through XTest, the keys and the
//! pointer, and pictures of a part of the screen.

use std::thread;
use std::time::Duration;

use beekeeper_core::actions::SystemError;
use beekeeper_core::scroll::engine::{Area, Point};
use beekeeper_core::scroll::service::{Screen, ScrollSystem};
use beekeeper_core::scroll::stitch::Frame;
use beekeeper_core::scroll::target::{ScreenWindow, intersect};
use x11rb::connection::Connection;
use x11rb::protocol::randr::ConnectionExt as _;
use x11rb::protocol::xproto::{
    Atom, AtomEnum, BUTTON_PRESS_EVENT, BUTTON_RELEASE_EVENT, ClientMessageEvent,
    ConfigureWindowAux, ConnectionExt as _, EventMask, ImageFormat, ImageOrder, InputFocus,
    MapState, StackMode, Window,
};
use x11rb::protocol::xtest::ConnectionExt as _;
use x11rb::rust_connection::RustConnection;

use crate::{linux, unsupported};

struct Atoms {
    client_list: Atom,
    active: Atom,
    pid: Atom,
    name: Atom,
    utf8: Atom,
    kind: Atom,
    desktop: Atom,
    dock: Atom,
    state: Atom,
    above: Atom,
    hidden: Atom,
    workarea: Atom,
}

pub(crate) struct Desktop {
    connection: RustConnection,
    root: Window,
    atoms: Atoms,
    /// The keys and buttons that were down when the capture was asked for, which count once they were let go.
    held: [u8; 32],
    held_buttons: u16,
}

const BUTTONS: u16 = 0x0100 | 0x0200 | 0x0400;

impl Desktop {
    pub(crate) fn new() -> Result<Desktop, SystemError> {
        let failed = || unsupported("Scroll capture needs an X11 session for now.");
        if std::env::var_os("XDG_SESSION_TYPE").is_some_and(|kind| kind == "wayland") {
            return Err(failed());
        }
        let (connection, number) = x11rb::connect(None).map_err(|_| failed())?;
        let root = connection
            .setup()
            .roots
            .get(number)
            .ok_or_else(failed)?
            .root;
        let atom = |name: &str| -> Result<Atom, SystemError> {
            connection
                .intern_atom(false, name.as_bytes())
                .ok()
                .and_then(|asked| asked.reply().ok())
                .map(|reply| reply.atom)
                .ok_or_else(failed)
        };
        let atoms = Atoms {
            client_list: atom("_NET_CLIENT_LIST_STACKING")?,
            active: atom("_NET_ACTIVE_WINDOW")?,
            pid: atom("_NET_WM_PID")?,
            name: atom("_NET_WM_NAME")?,
            utf8: atom("UTF8_STRING")?,
            kind: atom("_NET_WM_WINDOW_TYPE")?,
            desktop: atom("_NET_WM_WINDOW_TYPE_DESKTOP")?,
            dock: atom("_NET_WM_WINDOW_TYPE_DOCK")?,
            state: atom("_NET_WM_STATE")?,
            above: atom("_NET_WM_STATE_ABOVE")?,
            hidden: atom("_NET_WM_STATE_HIDDEN")?,
            workarea: atom("_NET_WORKAREA")?,
        };
        let mut desktop = Desktop {
            connection,
            root,
            atoms,
            held: [0; 32],
            held_buttons: 0,
        };
        desktop.held = desktop.keys();
        desktop.held_buttons = desktop.buttons();
        Ok(desktop)
    }

    fn keys(&self) -> [u8; 32] {
        self.connection
            .query_keymap()
            .ok()
            .and_then(|asked| asked.reply().ok())
            .map_or([0; 32], |reply| reply.keys)
    }

    fn buttons(&self) -> u16 {
        self.connection
            .query_pointer(self.root)
            .ok()
            .and_then(|asked| asked.reply().ok())
            .map_or(0, |reply| u16::from(reply.mask) & BUTTONS)
    }

    /// The 32-bit values of a property, empty when there is none.
    fn values(&self, window: Window, property: Atom) -> Vec<u32> {
        self.connection
            .get_property(false, window, property, AtomEnum::ANY, 0, 1024)
            .ok()
            .and_then(|asked| asked.reply().ok())
            .and_then(|reply| reply.value32().map(Iterator::collect))
            .unwrap_or_default()
    }

    /// A text property, and whether only its beginning was read.
    fn text(&self, window: Window, property: Atom, kind: Atom) -> Option<(String, bool)> {
        let reply = self
            .connection
            .get_property(false, window, property, kind, 0, 1024)
            .ok()?
            .reply()
            .ok()?;
        (!reply.value.is_empty()).then(|| {
            let text = String::from_utf8_lossy(&reply.value).into_owned();
            // One not in UTF-8 is not read in full either.
            let cut = reply.bytes_after > 0 || text.contains('\u{FFFD}');
            (text, cut)
        })
    }

    /// Where the window's content is on the root window, when it is mapped.
    fn bounds(&self, window: Window) -> Option<Area> {
        let attributes = self
            .connection
            .get_window_attributes(window)
            .ok()?
            .reply()
            .ok()?;
        if attributes.map_state != MapState::VIEWABLE {
            return None;
        }
        let geometry = self.connection.get_geometry(window).ok()?.reply().ok()?;
        let at = self
            .connection
            .translate_coordinates(window, self.root, 0, 0)
            .ok()?
            .reply()
            .ok()?;
        Some(Area {
            x: i32::from(at.dst_x),
            y: i32::from(at.dst_y),
            width: i32::from(geometry.width),
            height: i32::from(geometry.height),
        })
    }

    fn window(&self, window: Window, override_redirect: bool) -> Option<ScreenWindow> {
        let bounds = self.bounds(window)?;
        let state = self.values(window, self.atoms.state);
        if state.contains(&self.atoms.hidden) {
            return None;
        }
        let kind = self.values(window, self.atoms.kind);
        let pid = self
            .values(window, self.atoms.pid)
            .first()
            .copied()
            .unwrap_or(0);
        let app = (pid > 0)
            .then(|| linux::program_name(pid))
            .flatten()
            .unwrap_or_default();
        let (title, title_cut) = self
            .text(window, self.atoms.name, self.atoms.utf8)
            .or_else(|| self.text(window, AtomEnum::WM_NAME.into(), AtomEnum::ANY.into()))
            .unwrap_or_default();
        Some(ScreenWindow {
            id: u64::from(window),
            pid,
            app,
            title,
            title_cut,
            bounds,
            own: pid == std::process::id(),
            click_through: false,
            // Menus and tooltips are above the others, too.
            topmost: override_redirect || state.contains(&self.atoms.above),
            shell: kind.contains(&self.atoms.desktop) || kind.contains(&self.atoms.dock),
        })
    }

    /// The windows, the topmost first: the window manager's list, else the root's children.
    fn windows(&self) -> Vec<ScreenWindow> {
        let listed = self.values(self.root, self.atoms.client_list);
        if !listed.is_empty() {
            return listed
                .iter()
                .rev()
                .filter_map(|&window| self.window(window, false))
                .collect();
        }
        let children = self
            .connection
            .query_tree(self.root)
            .ok()
            .and_then(|asked| asked.reply().ok())
            .map(|reply| reply.children)
            .unwrap_or_default();
        children
            .iter()
            .rev()
            .filter_map(|&window| {
                let attributes = self.connection.get_window_attributes(window).ok()?;
                let override_redirect = attributes.reply().ok()?.override_redirect;
                self.window(window, override_redirect)
            })
            .collect()
    }

    fn pointer(&self) -> Option<Point> {
        let pointer = self
            .connection
            .query_pointer(self.root)
            .ok()?
            .reply()
            .ok()?;
        Some(Point {
            x: i32::from(pointer.root_x),
            y: i32::from(pointer.root_y),
        })
    }

    /// The monitor under the pointer, and the part of it that is free of the panels of the desktop.
    fn areas(&self) -> Option<(Area, Area)> {
        let geometry = self.connection.get_geometry(self.root).ok()?.reply().ok()?;
        let whole = Area {
            x: 0,
            y: 0,
            width: i32::from(geometry.width),
            height: i32::from(geometry.height),
        };
        let pointer = self.pointer()?;
        let monitor = self
            .connection
            .randr_get_monitors(self.root, true)
            .ok()
            .and_then(|asked| asked.reply().ok())
            .and_then(|reply| {
                reply
                    .monitors
                    .iter()
                    .map(|monitor| Area {
                        x: i32::from(monitor.x),
                        y: i32::from(monitor.y),
                        width: i32::from(monitor.width),
                        height: i32::from(monitor.height),
                    })
                    .find(|area| {
                        (area.x..area.x + area.width).contains(&pointer.x)
                            && (area.y..area.y + area.height).contains(&pointer.y)
                    })
            })
            .unwrap_or(whole);
        let free = self.values(self.root, self.atoms.workarea);
        let free = match free[..] {
            [x, y, width, height, ..] => Some(Area {
                x: x as i32,
                y: y as i32,
                width: width as i32,
                height: height as i32,
            }),
            _ => None,
        };
        Some((
            monitor,
            free.and_then(|free| intersect(monitor, free))
                .unwrap_or(monitor),
        ))
    }

    fn front(&self) -> Option<u64> {
        self.values(self.root, self.atoms.active)
            .first()
            .copied()
            .filter(|&window| window != 0)
            .map(u64::from)
    }
}

impl ScrollSystem for Desktop {
    fn screen(&mut self) -> Result<Screen, String> {
        let (monitor, work) = self.areas().ok_or("The screen could not be read.")?;
        Ok(Screen {
            monitor,
            work,
            windows: self.windows(),
            front: self.front(),
        })
    }

    fn activate(&mut self, id: u64) -> bool {
        let Ok(window) = Window::try_from(id) else {
            return false;
        };
        // Asked of the window manager, as a pager does; without one, raised and given the keys.
        let message = ClientMessageEvent::new(32, window, self.atoms.active, [2, 0, 0, 0, 0]);
        let asked = self.connection.send_event(
            false,
            self.root,
            EventMask::SUBSTRUCTURE_REDIRECT | EventMask::SUBSTRUCTURE_NOTIFY,
            message,
        );
        let raise = ConfigureWindowAux::new().stack_mode(StackMode::ABOVE);
        let raised = self.connection.configure_window(window, &raise);
        let focused =
            self.connection
                .set_input_focus(InputFocus::PARENT, window, x11rb::CURRENT_TIME);
        if asked.is_err() || raised.is_err() || focused.is_err() || self.connection.flush().is_err()
        {
            return false;
        }
        thread::sleep(Duration::from_millis(30));
        self.front().is_none_or(|front| front == id)
    }

    fn grab(&mut self, area: Area) -> Result<Frame, String> {
        let failed = || "The screen could not be captured.".to_string();
        let (x, y) = (
            i16::try_from(area.x).map_err(|_| failed())?,
            i16::try_from(area.y).map_err(|_| failed())?,
        );
        let (width, height) = (
            u16::try_from(area.width).map_err(|_| failed())?,
            u16::try_from(area.height).map_err(|_| failed())?,
        );
        let image = self
            .connection
            .get_image(ImageFormat::Z_PIXMAP, self.root, x, y, width, height, !0)
            .ok()
            .and_then(|asked| asked.reply().ok())
            .ok_or_else(failed)?;
        let setup = self.connection.setup();
        let format = setup
            .pixmap_formats
            .iter()
            .find(|format| format.depth == image.depth)
            .ok_or_else(failed)?;
        if format.bits_per_pixel != 32 || setup.image_byte_order != ImageOrder::LSB_FIRST {
            return Err(failed());
        }
        let mut data = image.data;
        // The fourth byte of a 24-bit screen holds nothing.
        for pixel in data.as_chunks_mut::<4>().0 {
            pixel[3] = 255;
        }
        Ok(Frame {
            width: usize::from(width),
            height: usize::from(height),
            data,
        })
    }

    fn cursor(&mut self) -> Option<Point> {
        self.pointer()
    }

    fn move_cursor(&mut self, point: Point) {
        let (Ok(x), Ok(y)) = (i16::try_from(point.x), i16::try_from(point.y)) else {
            return;
        };
        if let Err(error) = self
            .connection
            .warp_pointer(x11rb::NONE, self.root, 0, 0, 0, 0, x, y)
            .map(drop)
            .and_then(|()| self.connection.flush())
        {
            eprintln!("The pointer could not be moved: {error}");
        }
    }

    fn pressed(&mut self) -> bool {
        let keys = self.keys();
        let mut any = false;
        for (held, down) in self.held.iter_mut().zip(keys) {
            any |= down & !*held != 0;
            // Let go: from then on it counts.
            *held &= down;
        }
        let buttons = self.buttons();
        any |= buttons & !self.held_buttons != 0;
        self.held_buttons &= buttons;
        any
    }

    fn wheel(&mut self, notches: f64) -> bool {
        // Button 4 turns up, 5 down; X has no parts of a notch.
        let button = if notches > 0.0 { 4 } else { 5 };
        let turns = notches.abs().round().max(1.0) as u32;
        for _ in 0..turns {
            for kind in [BUTTON_PRESS_EVENT, BUTTON_RELEASE_EVENT] {
                if self
                    .connection
                    .xtest_fake_input(kind, button, 0, self.root, 0, 0, 0)
                    .is_err()
                {
                    return false;
                }
            }
        }
        self.connection
            .get_input_focus()
            .ok()
            .and_then(|asked| asked.reply().ok())
            .is_some()
    }

    fn sleep(&mut self, ms: u64) {
        thread::sleep(Duration::from_millis(ms));
    }
}
