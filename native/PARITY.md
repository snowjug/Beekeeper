# The Rust app: what it does so far

The Electron app stays the one to install until every row here says **done**. The Rust app reads the Electron app's
settings file (`BEEKEEPER_USER_DATA` moves its folder, as there) and changes nothing in it; a change of the file takes
effect within a second or two.

| Step | Part                                            | State              |
| ---- | ----------------------------------------------- | ------------------ |
| 1    | Assistant bar: shortcut, tray, second launch    | done               |
| 1    | Bar on the pointer's screen; hides on Esc, blur | done               |
| 1    | Wake word                                       | done               |
| 2    | Commands (typed or spoken)                      | partly             |
| 3    | Screenshot, Capture Studio, scroll capture      | partly (see below) |
| 4    | Speech in and out, push-to-talk, dictation      | partly (see below) |
| 5    | Settings window, first-run tour                 | not yet            |
| 5    | Edge glow while the bar listens                 | done               |
| 5    | Circle to Search                                | not yet            |
| 5    | Memory, workflows, bees, guardian, focus mode   | not yet            |
| 5    | Installer, updates, autostart                   | not yet            |

The wake word wakes as often as the Electron app's on the same audio (97% of sayings; 7.5% of near-phrases; none in an
hour of noise). It opens the bar listening, and is paused while the bar is open. It needs the speech model that the
Electron app downloads, `libvosk` beside the program (or `BEEKEEPER_VOSK_LIB`), and uses the default microphone; it
does not pause in battery saver. When it cannot listen, a notification says why.

Speech in and out use the Electron app's downloaded Whisper and natural voice packs with the same sherpa-onnx, which the
program looks for beside itself (or `BEEKEEPER_SHERPA_LIB`); the voice makes the same audio as the Electron app's. The
shortcut, the tray and the wake word open the bar listening, where a Whisper pack is there, and a question of a command
is listened to for its answer; push-to-talk sends the words when the shortcut is let go. Dictation (its shortcut, the
tray item or "start dictation") types into the window that has the keyboard on Windows and X11, and copies on macOS and
Wayland; its paste method types too. Into a window of an elevated program (on X11, of root's or another user's) it types
nothing and copies instead. ElevenLabs, Azure and pack downloads are not there yet.

## Commands

The Rust engine reads requests as the Electron app's does (checked on thousands of sentences). Typed requests that no
command takes are searched on the web; spoken ones show the words with a Search button.

| Commands                                                     | State                                 |
| ------------------------------------------------------------ | ------------------------------------- |
| Time and date, battery, volume, brightness, lock, stop       | done                                  |
| Weather                                                      | done                                  |
| Dictionary definitions                                       | done                                  |
| Calculator, unit conversion                                  | done                                  |
| Timers, alarms, reminders, notes                             | done (copied from the Electron app)   |
| Web search, YouTube, websites                                | done                                  |
| Open apps                                                    | done                                  |
| Close apps                                                   | done (asks before force closing)      |
| Play, pause, next, previous, stop                            | done                                  |
| Switch to an app, close this window                          | done (macOS: switching only)          |
| Repeat that, copy that, system info, dark mode               | done (Linux dark mode: GNOME)         |
| Shut down, restart, sleep                                    | done (asks, then 10 s to cancel)      |
| Empty the Recycle Bin                                        | done (asks first)                     |
| Wi-Fi, Bluetooth, display and sound settings pages           | done (Linux: GNOME)                   |
| Daily briefing, task status                                  | read, answered "Not in this version"  |
| Organise, rename and undo files, suggest how to organise     | read, answered "Not in this version"  |
| Writing from and pasting the clipboard, arranging windows    | read, answered "Not in this version"  |
| Screenshot                                                   | done, previewed in Capture Studio     |
| Hindi and Hinglish, and everything else the Electron app has | not yet (a typed one is web searched) |

Volume needs `wpctl` or `pactl` on Linux; brightness needs `brightnessctl` there, and macOS has none. Closing apps
and switching need `wmctrl` on Linux (X11), "close this window" also `xprop`, and the media keys `playerctl`. macOS
asks once for permission to control other apps; its media keys reach Spotify and Music only. A screenshot is of the
screen under the pointer, without the bar, and its shortcut and the tray take one too; Linux needs X11 (not Wayland),
and macOS asks for Screen Recording. Capture Studio edits, copies, saves and deletes, and scroll capture makes one long
picture of the window under the screenshot on Windows and Linux (not on macOS yet); pinning, sharing, "Save as", the
wallpaper and Photo assist are not there yet.

## What differs per system

| System  | Note                                                                                                |
| ------- | --------------------------------------------------------------------------------------------------- |
| Windows | Needs WebView2 (part of Windows 10 and 11).                                                         |
| macOS   | The see-through bar uses a private Apple API: no App Store build.                                   |
| Linux   | The global shortcut works on X11, not on Wayland. Without a compositor the bar's corners are black. |
| Linux   | No listening glow without a compositor or on Wayland: it would black out or miss the screen.        |

## Run it

```sh
npm ci
npx vite build -c native/ui/vite.config.mjs   # the pages, the same React screens as the Electron app
cd native && cargo run -p beekeeper-app      # BEEKEEPER_GLOW_DEMO=1 lights the glow with the bar (debug builds)
```

Linux needs `libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libasound2-dev libxdo-dev`.
For the wake word, download `libvosk` for the system from the [Vosk releases](https://github.com/alphacep/vosk-api/releases)
(0.3.45 for Windows and Linux, 0.3.42 for macOS) and set `BEEKEEPER_VOSK_LIB` to it. For speech, set
`BEEKEEPER_SHERPA_LIB` to the `sherpa-onnx-c-api` library in `node_modules/sherpa-onnx-<system>-<arch>` (version 2.0.1),
and, without the Electron app's downloaded packs, `BEEKEEPER_SPEECH_MODELS` to a folder of them.

## Check it

```sh
(cd native && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace)
node native/gen/generate.mjs   # after a change to channels, settings or looks in src/: the result must be committed
```
