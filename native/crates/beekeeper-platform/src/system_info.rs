//! The figures of "system info": the processor, the memory, the system drive and how long the PC has been on
//! (`system/sysinfo.ts`).

use std::path::Path;
use std::time::Duration;

use beekeeper_core::actions::{ErrorKind, SystemError, SystemInfo};
use sysinfo::{Disks, System};

/// Between the two readings of the processor's times.
const CPU_SAMPLE: Duration = Duration::from_millis(400);

pub fn read() -> Result<SystemInfo, SystemError> {
    let mut system = System::new();
    system.refresh_cpu_all();
    std::thread::sleep(CPU_SAMPLE);
    system.refresh_cpu_usage();
    system.refresh_memory();
    let cpus = system.cpus();
    let cpu_name = cpus
        .first()
        .map(|cpu| cpu.brand().split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "Unknown processor".into());
    let memory_total = system.total_memory();

    let (drive, root) = if cfg!(windows) {
        let drive = std::env::var("SystemDrive").unwrap_or_else(|_| "C:".into());
        let root = format!("{drive}\\");
        (drive, root)
    } else {
        ("/".into(), "/".into())
    };
    let disks = Disks::new_with_refreshed_list();
    let disk = disks
        .list()
        .iter()
        .find(|disk| {
            let mount = disk.mount_point();
            mount == Path::new(&root)
                || (cfg!(windows) && mount.as_os_str().eq_ignore_ascii_case(&root))
        })
        .ok_or_else(|| {
            SystemError::new(
                ErrorKind::Failed,
                format!("Could not read the size of drive {drive}."),
            )
        })?;

    Ok(SystemInfo {
        os: os_name(),
        cpu_name,
        cores: cpus.len(),
        cpu_percent: (f64::from(system.global_cpu_usage()).clamp(0.0, 100.0) * 10.0).round() / 10.0,
        memory_total,
        memory_used: memory_total.saturating_sub(system.available_memory()),
        drive,
        disk_total: disk.total_space(),
        disk_free: disk.available_space(),
        uptime_seconds: System::uptime(),
    })
}

/// On Windows as the app names it, e.g. "Windows 11 Enterprise (build 26100)".
fn os_name() -> String {
    let name = System::long_os_version().unwrap_or_else(|| std::env::consts::OS.into());
    match System::kernel_version() {
        Some(build) if cfg!(windows) => format!("{name} (build {build})"),
        _ => name,
    }
}
