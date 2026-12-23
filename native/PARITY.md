# The Rust app: what it does so far

The Electron app stays the one to install until every row here says **done**. The Rust app reads the Electron app's
settings file and changes nothing in it.

| Step | Part                                            | State   |
| ---- | ----------------------------------------------- | ------- |
| 1    | Assistant bar: shortcut, tray, second launch    | done    |
| 1    | Bar on the pointer's screen; hides on Esc, blur | done    |
| 1    | Wake word                                       | not yet |
| 2    | Commands (typed or spoken)                      | not yet |
| 3    | Screenshot, Capture Studio, scroll capture      | not yet |
| 4    | Speech in and out, push-to-talk, dictation      | not yet |
| 5    | Settings window, first-run tour                 | not yet |
| 5    | Circle to Search, edge glow                     | not yet |
| 5    | Memory, workflows, bees, guardian, focus mode   | not yet |
| 5    | Installer, updates, autostart                   | not yet |

## What differs per system

| System  | Note                                                                                                |
| ------- | --------------------------------------------------------------------------------------------------- |
| Windows | Needs WebView2 (part of Windows 10 and 11).                                                         |
| macOS   | The see-through bar uses a private Apple API: no App Store build.                                   |
| Linux   | The global shortcut works on X11, not on Wayland. Without a compositor the bar's corners are black. |

## Run it

```sh
npm ci
npx vite build -c native/ui/vite.config.mjs   # the pages, the same React screens as the Electron app
cd native && cargo run -p beekeeper-app
```

Linux needs `libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev`.

## Check it

```sh
cd native && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace
node native/gen/generate.mjs   # after a change to channels, settings or looks in src/: the result must be committed
```
