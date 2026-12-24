//! Typing into the window that has the keyboard on Windows: each character as a Unicode key press of `SendInput`,
//! whatever the layout, in small batches, as src/main/system/inputInjector.ts of the Electron app.

use std::thread;
use std::time::Duration;

use beekeeper_core::dictation::controller::Target;
use beekeeper_core::dictation::{Key, keys};
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
use windows_sys::Win32::Security::{
    GetTokenInformation, TOKEN_ELEVATION, TOKEN_QUERY, TokenElevation,
};
use windows_sys::Win32::System::Threading::{
    OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP,
    KEYEVENTF_UNICODE, SendInput, VK_CONTROL, VK_LWIN, VK_MENU, VK_RETURN, VK_RWIN, VK_SHIFT,
    VK_TAB,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};

use crate::typing::{TypingSystem, releases};

/// Events sent at once, and the pause between two batches so that slow apps keep up.
const BATCH: usize = 64;
const BETWEEN: Duration = Duration::from_millis(2);
/// How long the keys of the shortcut may stay down before the typing is given up.
const HELD_MS: u64 = 1500;
const HELD_LOOK_MS: u64 = 25;

pub(crate) struct WindowsTyping;

fn event(vk: u16, scan: u16, flags: u32) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: vk,
                wScan: scan,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

/// The presses and releases that type a key.
fn events(key: Key) -> Vec<INPUT> {
    let press = |vk, scan, flags| {
        [
            event(vk, scan, flags),
            event(vk, scan, flags | KEYEVENTF_KEYUP),
        ]
    };
    match key {
        Key::Enter => press(VK_RETURN, 0x1c, 0).to_vec(),
        Key::Tab => press(VK_TAB, 0x0f, 0).to_vec(),
        Key::Char(c) => c
            .encode_utf16(&mut [0; 2])
            .iter()
            .flat_map(|&unit| press(0, unit, KEYEVENTF_UNICODE))
            .collect(),
    }
}

fn held() -> bool {
    [VK_SHIFT, VK_CONTROL, VK_MENU, VK_LWIN, VK_RWIN]
        .iter()
        // SAFETY: a virtual key.
        .any(|&vk| unsafe { GetAsyncKeyState(i32::from(vk)) } < 0)
}

/// Whether the process runs elevated; none when that cannot be asked.
fn elevated(pid: u32) -> Option<bool> {
    // SAFETY: asks only for what any user may know of a process.
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if process.is_null() {
        return None;
    }
    let mut token: HANDLE = std::ptr::null_mut();
    // SAFETY: the process handle is open, and closed once.
    let opened = unsafe {
        let opened = OpenProcessToken(process, TOKEN_QUERY, &mut token);
        CloseHandle(process);
        opened
    };
    if opened == 0 {
        return None;
    }
    let mut elevation = TOKEN_ELEVATION { TokenIsElevated: 0 };
    let mut length = 0;
    // SAFETY: a token handle and a place of the size given; closed once.
    let asked = unsafe {
        let asked = GetTokenInformation(
            token,
            TokenElevation,
            std::ptr::from_mut(&mut elevation).cast(),
            std::mem::size_of::<TOKEN_ELEVATION>() as u32,
            &mut length,
        );
        CloseHandle(token);
        asked
    };
    (asked != 0).then_some(elevation.TokenIsElevated != 0)
}

impl TypingSystem for WindowsTyping {
    fn front(&mut self) -> Option<Target> {
        // SAFETY: no arguments.
        let window = unsafe { GetForegroundWindow() };
        if window.is_null() {
            return None;
        }
        let mut pid = 0;
        // SAFETY: a window handle and a place for the id.
        unsafe { GetWindowThreadProcessId(window, &mut pid) };
        Some(Target {
            id: window as u64,
            pid,
        })
    }

    fn blocks_input(&mut self, target: &Target) -> bool {
        elevated(target.pid) == Some(true) && elevated(std::process::id()) != Some(true)
    }

    fn type_text(&mut self, text: &str, go_on: &dyn Fn() -> bool) -> usize {
        for waited in (0..).step_by(HELD_LOOK_MS as usize) {
            if !held() {
                break;
            }
            if waited >= HELD_MS {
                return 0;
            }
            thread::sleep(Duration::from_millis(HELD_LOOK_MS));
        }
        let mut typed = 0;
        let mut batch: Vec<INPUT> = Vec::new();
        // The characters of the batch, each with the events that it takes.
        let mut chars: Vec<(usize, usize)> = Vec::new();
        let mut send = |batch: &mut Vec<INPUT>, chars: &mut Vec<(usize, usize)>| {
            if !go_on() {
                return false;
            }
            let count = batch.len() as u32;
            // SAFETY: `count` events of this size.
            let sent =
                unsafe { SendInput(count, batch.as_ptr(), std::mem::size_of::<INPUT>() as i32) };
            if sent < count {
                // A key that went down is let go of, so that none stays pressed.
                let held = releases(batch, sent as usize, |input| {
                    // SAFETY: every event of a batch is a keyboard's.
                    let key = unsafe { input.Anonymous.ki };
                    ((key.wVk, key.wScan), key.dwFlags & KEYEVENTF_KEYUP != 0)
                });
                if !held.is_empty() {
                    // SAFETY: `held.len()` events of this size.
                    unsafe {
                        SendInput(
                            held.len() as u32,
                            held.as_ptr(),
                            std::mem::size_of::<INPUT>() as i32,
                        )
                    };
                }
            }
            let mut taken = sent as usize;
            for &(events, characters) in chars.iter() {
                if events > taken {
                    break;
                }
                taken -= events;
                typed += characters;
            }
            batch.clear();
            chars.clear();
            sent == count
        };
        for (key, characters) in keys(text) {
            let events = key.map(events).unwrap_or_default();
            if batch.len() + events.len() > BATCH {
                if !send(&mut batch, &mut chars) {
                    return typed;
                }
                thread::sleep(BETWEEN);
            }
            chars.push((events.len(), characters));
            batch.extend(events);
        }
        send(&mut batch, &mut chars);
        typed
    }
}
