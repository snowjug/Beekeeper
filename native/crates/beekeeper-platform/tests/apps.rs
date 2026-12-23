//! The lists of apps, from folders made like those of each system.

use std::fs;
use std::path::{Path, PathBuf};

use beekeeper_core::apps::InstalledApp;
use beekeeper_platform::apps::{bundles, desktop_entries, packaged, shortcuts};
use serde_json::json;

fn folder(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("bk-apps-{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn put(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

fn names(apps: &[InstalledApp]) -> Vec<&str> {
    apps.iter().map(|app| app.name.as_str()).collect()
}

#[test]
fn start_menu_shortcuts_are_listed_without_uninstallers_and_help() {
    let dir = folder("start");
    let (user, all) = (dir.join("user"), dir.join("all"));
    put(&user.join("Spotify.lnk"), "");
    put(&all.join("Vendor").join("Tool.LNK"), "");
    put(&all.join("Vendor").join("Uninstall Tool.lnk"), "");
    put(&all.join("Tool Help.lnk"), "");
    put(&all.join("notes.txt"), "");
    let found = shortcuts(&[user, all.clone(), dir.join("absent")]);
    assert_eq!(names(&found), ["Spotify", "Tool"]);
    assert_eq!(
        found[1].target,
        all.join("Vendor").join("Tool.LNK").to_string_lossy()
    );
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn bundles_are_found_below_a_folder_and_not_inside_each_other() {
    let dir = folder("bundles");
    fs::create_dir_all(dir.join("Safari.app/Contents/Helper.app")).unwrap();
    fs::create_dir_all(dir.join("Utilities/Terminal.app")).unwrap();
    assert_eq!(
        names(&bundles(std::slice::from_ref(&dir))),
        ["Safari", "Terminal"]
    );
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn desktop_entries_are_the_menu_s_and_the_user_s_hide_the_system_s() {
    let dir = folder("desktop");
    let (user, system) = (dir.join("user"), dir.join("system"));
    let entry = |name: &str, more: &str| {
        format!(
            "[Desktop Entry]\nType=Application\nName={name}\nName[de]=x\n{more}\n[Desktop Action a]\nName=Other\n"
        )
    };
    put(
        &user.join("applications/hidden.desktop"),
        &entry("Hidden", "NoDisplay=true"),
    );
    put(
        &system.join("applications/hidden.desktop"),
        &entry("Hidden", ""),
    );
    put(
        &system.join("applications/files.desktop"),
        &entry("Files", "Exec=nautilus %U"),
    );
    put(
        &system.join("applications/kde/kate.desktop"),
        &entry("Kate", ""),
    );
    put(
        &system.join("applications/link.desktop"),
        "[Desktop Entry]\nType=Link\nName=Web\n",
    );
    assert_eq!(names(&desktop_entries(&[user, system])), ["Files", "Kate"]);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn packaged_apps_are_those_that_open_by_their_id() {
    let reply = json!([
        { "name": "Calculator", "appId": "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App" },
        { "name": "Chrome", "appId": "Chrome" },
        { "name": "A shortcut", "appId": "C:\\Tools\\x.exe" },
        { "name": "A folder", "appId": "{1AC14E77-02E7}\\cmd.exe" },
        { "name": "Uninstall X", "appId": "X_1!App" },
    ]);
    assert_eq!(names(&packaged(&reply)), ["Calculator", "Chrome"]);
}

/// A shortcut made as installers make them opens through Explorer, which says nothing, so it leaves a mark.
#[cfg(windows)]
#[test]
fn a_shortcut_is_opened_as_the_shell_opens_it() {
    use beekeeper_core::actions::Platform;
    use beekeeper_core::apps::AppKind;
    use beekeeper_platform::SystemPlatform;

    let dir = folder("launch");
    let (link, mark) = (dir.join("Mark.lnk"), dir.join("opened.txt"));
    let script = format!(
        "$s = (New-Object -ComObject WScript.Shell).CreateShortcut('{}'); \
         $s.TargetPath = \"$env:SystemRoot\\System32\\cmd.exe\"; \
         $s.Arguments = '/c echo opened> \"{}\"'; $s.WindowStyle = 7; $s.Save()",
        link.display(),
        mark.display()
    );
    let made = std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .status()
        .unwrap();
    assert!(made.success() && link.exists());
    let app = InstalledApp::new("Mark", AppKind::Shortcut, link.to_string_lossy());
    SystemPlatform::new(dir.clone(), None)
        .launch_app(&app)
        .unwrap();
    let started = std::time::Instant::now();
    while !mark.exists() && started.elapsed().as_secs() < 30 {
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    assert!(mark.exists(), "the shortcut did not run");
}

/// A real window is listed, and asked to close, it goes.
#[cfg(windows)]
#[test]
fn a_window_is_listed_and_closed_as_its_close_button_closes_it() {
    use beekeeper_core::actions::Platform;
    use beekeeper_platform::SystemPlatform;

    let dir = folder("close");
    let mut shown = std::process::Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "Add-Type -AssemblyName System.Windows.Forms; \
             $f = New-Object System.Windows.Forms.Form; $f.Text = 'bk close test'; [void]$f.ShowDialog()",
        ])
        .spawn()
        .unwrap();
    let platform = SystemPlatform::new(dir.clone(), None);
    let started = std::time::Instant::now();
    let window = loop {
        let windows = platform.open_windows().unwrap();
        if let Some(window) = windows.into_iter().find(|w| w.title == "bk close test") {
            break window;
        }
        assert!(started.elapsed().as_secs() < 60, "the window did not show");
        std::thread::sleep(std::time::Duration::from_millis(500));
    };
    assert_eq!(window.pid, shown.id());
    let left = platform.close_windows(std::slice::from_ref(&window));
    // It ends by itself once its window closes; the kill only cleans up.
    let asked = std::time::Instant::now();
    let mut ended = false;
    while !ended && asked.elapsed().as_secs() < 30 {
        std::thread::sleep(std::time::Duration::from_millis(200));
        ended = shown.try_wait().unwrap().is_some();
    }
    let _ = shown.kill();
    let _ = shown.wait();
    assert!(ended, "the window did not close");
    let left = left.unwrap();
    assert!(left.is_empty(), "still open: {left:?}");
    fs::remove_dir_all(dir).unwrap();
}

/// The helper that lists the Store's apps runs on this Windows.
#[cfg(windows)]
#[test]
fn windows_lists_its_packaged_apps() {
    let apps = beekeeper_platform::packaged_apps(&folder("uwp")).unwrap();
    assert!(!apps.is_empty());
}
