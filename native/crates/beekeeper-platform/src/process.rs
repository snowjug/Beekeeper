//! Running a program with a time limit, without a console window on Windows.

use std::cell::RefCell;
use std::io::Read;
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use beekeeper_core::actions::{ErrorKind, SystemError};

thread_local! {
    /// Whether the request that this thread answers was stopped: a program that it waits for is ended then.
    static STOPPED: RefCell<Option<Box<dyn Fn() -> bool>>> = const { RefCell::new(None) };
}

/// Runs `act`, ending a program that it waits for as soon as `stopped` says so.
pub fn stopping<T>(stopped: impl Fn() -> bool + 'static, act: impl FnOnce() -> T) -> T {
    let before = STOPPED.replace(Some(Box::new(stopped)));
    let result = act();
    STOPPED.set(before);
    result
}

/// Runs `act` to its end: what it reads is kept for later requests too.
pub(crate) fn unstoppable<T>(act: impl FnOnce() -> T) -> T {
    let before = STOPPED.take();
    let result = act();
    STOPPED.set(before);
    result
}

/// Whether the request that this thread answers was stopped: nothing is started for it then.
pub(crate) fn stopped() -> bool {
    STOPPED.with_borrow(|stopped| stopped.as_ref().is_some_and(|stopped| stopped()))
}

pub(crate) struct Ran {
    pub success: bool,
    pub stdout: String,
}

fn command(program: &str) -> Command {
    let mut command = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command.stdin(Stdio::null());
    command
}

/// What the program printed; it is ended when it takes longer than `timeout`. None is started for a stopped request.
pub(crate) fn run(program: &str, args: &[&str], timeout: Duration) -> Result<Ran, SystemError> {
    let failed = |message: String| SystemError::new(ErrorKind::Failed, message);
    if stopped() {
        return Err(failed("Stopped.".to_string()));
    }
    let mut child = command(program)
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| match error.kind() {
            std::io::ErrorKind::NotFound => SystemError::new(
                ErrorKind::Unsupported,
                format!("{program} is not installed."),
            ),
            _ => failed(format!("{program} could not be started.")),
        })?;
    let mut pipe = child.stdout.take().expect("stdout is piped");
    let reader = thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = pipe.read_to_end(&mut bytes);
        String::from_utf8_lossy(&bytes).into_owned()
    });
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                return Ok(Ran {
                    success: status.success(),
                    stdout: reader.join().unwrap_or_default(),
                });
            }
            Ok(None) if stopped() => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(failed("Stopped.".to_string()));
            }
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(15)),
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(SystemError::new(
                    ErrorKind::Timeout,
                    format!("{program} did not answer in time."),
                ));
            }
            Err(_) => return Err(failed(format!("{program} could not be waited for."))),
        }
    }
}

/// Starts a program and does not wait for it: false when it could not start or the request was stopped.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn spawn(program: &str, args: &[&str]) -> bool {
    !stopped()
        && command(program)
            .args(args)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .is_ok()
}

/// Starts a program that may stay (a browser): false when it could not start or ended with a failure at once, and
/// none for a stopped request.
#[cfg_attr(windows, allow(dead_code))]
pub(crate) fn start(program: &str, args: &[&str]) -> bool {
    if stopped() {
        return false;
    }
    let Ok(mut child) = command(program)
        .args(args)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    else {
        return false;
    };
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) => thread::sleep(Duration::from_millis(20)),
            Err(_) => return false,
        }
    }
    true
}

#[cfg(all(test, unix))]
mod tests {
    use std::cell::Cell;

    use super::*;

    #[test]
    fn a_stopped_request_ends_the_program_it_waits_for() {
        let started = Instant::now();
        // Stopped after the program started.
        let asked = Cell::new(0);
        let stopped = move || asked.replace(asked.get() + 1) > 0;
        let ran = stopping(stopped, || run("sleep", &["10"], Duration::from_secs(30)));
        assert!(ran.is_err());
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn a_stopped_request_starts_no_program() {
        let ran = stopping(
            || true,
            || run("beekeeper-no-such-program", &[], Duration::from_secs(5)),
        );
        // Had it tried to start it, the answer would be that it is not installed.
        assert!(ran.is_err_and(|error| error.message == "Stopped."));
    }

    #[test]
    fn a_stopped_request_starts_nothing_that_it_does_not_wait_for() {
        let started = stopping(|| true, || [start("true", &[]), spawn("true", &[])]);
        assert_eq!(started, [false, false]);
        assert_eq!([start("true", &[]), spawn("true", &[])], [true, true]);
    }
}
