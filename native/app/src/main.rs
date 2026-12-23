//! Beekeeper in Rust: the pages of the app in Tauri's webview, everything else here.

// No console window on Windows in a release.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod ask;
mod bridge;
mod desk;
mod glow;
mod shell;
mod wake;
mod watch;

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            shell::on_main(app, |app| shell::show(app, "second-instance"));
        }))
        .plugin(shell::shortcuts())
        .plugin(tauri_plugin_notification::init())
        .manage(shell::Shell::new())
        .invoke_handler(tauri::generate_handler![
            bridge::ipc,
            bridge::ipc_slow,
            bridge::bridge_ready
        ])
        .setup(|app| {
            shell::setup(app.handle())?;
            Ok(())
        })
        .on_window_event(shell::on_window_event)
        .run(tauri::generate_context!())
        .expect("Beekeeper could not start");
}
