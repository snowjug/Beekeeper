use beekeeper_core::actions::{Battery, ErrorKind, Volume};
use beekeeper_platform::{parse, powershell, step};

#[test]
fn volume_tools() {
    let muted = Volume {
        percent: 40,
        muted: true,
    };
    assert_eq!(parse::wpctl("Volume: 0.40 [MUTED]\n"), Some(muted));
    assert_eq!(
        parse::pactl(
            "Volume: front-left: 26214 /  40% / -23.89 dB,   front-right: 26214 /  40% / -23.89 dB",
            "Mute: yes"
        ),
        Some(muted)
    );
    assert_eq!(parse::osascript_volume("40 true\n"), Some(muted));
    assert_eq!(parse::osascript_volume("missing value missing value"), None);
    // Raising unmutes, lowering does not; the level stays in 0 to 100.
    assert_eq!(step(muted, 10), (50, true));
    assert_eq!(step(muted, -60), (0, false));
}

#[test]
fn the_windows_of_a_linux_desktop() {
    let out = "0x02000003  0 1234   vm New Tab - Google Chrome\n\
               0x0280000a -1 1500   vm Desktop panel\n\
               0x03000001  1 0      vm no program\n\
               0x03200002  1 77     vm   main.rs  — Code\n";
    let window = |id: &str, pid, title: &str, sticky| parse::WmWindow {
        id: id.to_string(),
        pid,
        title: title.to_string(),
        sticky,
    };
    assert_eq!(
        parse::wmctrl(out),
        [
            window("0x02000003", 1234, "New Tab - Google Chrome", false),
            // On every workspace: its window type says whether it is a panel.
            window("0x0280000a", 1500, "Desktop panel", true),
            window("0x03200002", 77, "main.rs  — Code", false),
        ]
    );
    let type_of = |kind| format!("_NET_WM_WINDOW_TYPE(ATOM) = _NET_WM_WINDOW_TYPE_{kind}");
    assert!(parse::is_dock_or_desktop(&type_of("DOCK")));
    assert!(parse::is_dock_or_desktop(&type_of("DESKTOP")));
    assert!(!parse::is_dock_or_desktop(&type_of("NORMAL")));
    assert_eq!(parse::x_window("0x02000003"), Some(0x0200_0003));
    // "_NET_ACTIVE_WINDOW(WINDOW): window id # 0x0" when no window has the keys.
    assert_eq!(parse::x_window("0x0"), None);
}

#[test]
fn the_player_that_plays_is_commanded() {
    let states = |spotify: &str, music: &str| {
        let players = [
            ("Spotify", spotify.to_string()),
            ("Music", music.to_string()),
        ];
        parse::playing_player(&players)
    };
    assert_eq!(states("paused\n", "playing\n"), Some("Music"));
    assert_eq!(states("playing\n", "paused\n"), Some("Spotify"));
    assert_eq!(states("paused\n", "stopped\n"), Some("Spotify"));
    assert_eq!(parse::playing_player(&[]), None);
}

#[test]
fn a_switch_goes_only_to_a_window_that_alt_tab_shows() {
    let shown = parse::WindowLooks {
        visible: true,
        owned: false,
        ex_style: 0x0000_0100,
        cloaked: 0,
        titled: true,
    };
    assert!(parse::is_app_window(shown));
    for window in [
        // A suspended UWP app's frame, or a window of another virtual desktop.
        parse::WindowLooks {
            cloaked: 2,
            ..shown
        },
        // WS_EX_TOOLWINDOW.
        parse::WindowLooks {
            ex_style: 0x0000_0180,
            ..shown
        },
        parse::WindowLooks {
            visible: false,
            ..shown
        },
        parse::WindowLooks {
            owned: true,
            ..shown
        },
        parse::WindowLooks {
            titled: false,
            ..shown
        },
    ] {
        assert!(!parse::is_app_window(window), "{window:?}");
    }
}

#[test]
fn an_unknown_windows_battery_is_no_reading() {
    assert_eq!(parse::windows_battery(255, 0, 40, u32::MAX), None);
    // An AC line that is unknown is not "on battery"; a desktop without one is still told.
    assert_eq!(parse::windows_battery(1, 255, 80, 3600), None);
    let desktop = parse::windows_battery(128, 255, 255, u32::MAX).unwrap();
    assert!(!desktop.has_battery && desktop.on_ac);
    let none = parse::windows_battery(128, 1, 255, u32::MAX).unwrap();
    assert!(!none.has_battery && none.on_ac && none.percent.is_none());
    let draining = parse::windows_battery(1, 0, 80, 3600).unwrap();
    assert_eq!(
        (draining.percent, draining.minutes_remaining),
        (Some(80), Some(60))
    );
}

#[test]
fn mac_battery() {
    let draining = parse::pmset(
        "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=4587619)\t87%; discharging; 4:12 remaining present: true\n",
    );
    assert_eq!(
        draining,
        Battery {
            has_battery: true,
            percent: Some(87),
            charging: false,
            on_ac: false,
            minutes_remaining: Some(252),
        }
    );
    let full = parse::pmset(
        "Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t100%; charged; 0:00 remaining present: true\n",
    );
    assert!(full.on_ac && !full.charging && full.minutes_remaining.is_none());
    assert!(!parse::pmset("Now drawing from 'AC Power'\n").has_battery);
}

#[test]
fn helper_replies() {
    let data = powershell::reply(
        "audio",
        "compiling...\r\n{\"ok\":true,\"data\":{\"percent\":5}}\r\n",
    );
    assert_eq!(data.unwrap()["percent"], 5);
    let failure = powershell::reply(
        "brightness",
        "{\"ok\":false,\"code\":\"unsupported\",\"message\":\"No panel.\"}",
    )
    .unwrap_err();
    assert_eq!(failure.kind, ErrorKind::Unsupported);
    assert_eq!(failure.message, "No panel.");
    assert!(powershell::reply("audio", "Access denied").is_err());
}
