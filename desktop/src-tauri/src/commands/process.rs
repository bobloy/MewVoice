use std::io::ErrorKind;

pub const GAME_RUNNING_ERROR: &str =
    "Mewgenics is currently running. Close Mewgenics before modifying voice packs or the voice patch.";

/// Returns true if a process name or command-line argument refers to the Mewgenics game binary.
pub fn is_mewgenics_process_name(raw: &str) -> bool {
    let trimmed = raw.trim().trim_matches('"').trim_matches('\'');
    if trimmed.is_empty() {
        return false;
    }
    let basename = trimmed
        .rsplit(|c| c == '/' || c == '\\')
        .next()
        .unwrap_or(trimmed);
    basename.eq_ignore_ascii_case("mewgenics.exe") || basename.eq_ignore_ascii_case("mewgenics")
}

#[cfg(target_os = "windows")]
mod os_proc {
    use std::ffi::c_void;

    const TH32CS_SNAPPROCESS: u32 = 0x0000_0002;
    const INVALID_HANDLE_VALUE: *mut c_void = (-1isize) as *mut c_void;
    const MAX_PATH: usize = 260;

    #[repr(C)]
    struct ProcessEntry32W {
        dw_size: u32,
        cnt_usage: u32,
        th32_process_id: u32,
        th32_default_heap_id: usize,
        th32_module_id: u32,
        cnt_threads: u32,
        th32_parent_process_id: u32,
        pc_pri_class_base: i32,
        dw_flags: u32,
        sz_exe_file: [u16; MAX_PATH],
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateToolhelp32Snapshot(dw_flags: u32, th32_process_id: u32) -> *mut c_void;
        fn Process32FirstW(h_snapshot: *mut c_void, lppe: *mut ProcessEntry32W) -> i32;
        fn Process32NextW(h_snapshot: *mut c_void, lppe: *mut ProcessEntry32W) -> i32;
        fn CloseHandle(h_object: *mut c_void) -> i32;
    }

    struct SnapshotGuard(*mut c_void);

    impl Drop for SnapshotGuard {
        fn drop(&mut self) {
            unsafe {
                CloseHandle(self.0);
            }
        }
    }

    pub fn any_process_matches<F: Fn(&str) -> bool>(predicate: F) -> bool {
        let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
        if snapshot.is_null() || snapshot == INVALID_HANDLE_VALUE {
            return false;
        }
        let _guard = SnapshotGuard(snapshot);

        let mut entry = ProcessEntry32W {
            dw_size: std::mem::size_of::<ProcessEntry32W>() as u32,
            cnt_usage: 0,
            th32_process_id: 0,
            th32_default_heap_id: 0,
            th32_module_id: 0,
            cnt_threads: 0,
            th32_parent_process_id: 0,
            pc_pri_class_base: 0,
            dw_flags: 0,
            sz_exe_file: [0u16; MAX_PATH],
        };

        let mut ok = unsafe { Process32FirstW(snapshot, &mut entry) };
        while ok != 0 {
            let len = entry
                .sz_exe_file
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(MAX_PATH);
            let name = String::from_utf16_lossy(&entry.sz_exe_file[..len]);
            if predicate(&name) {
                return true;
            }
            ok = unsafe { Process32NextW(snapshot, &mut entry) };
        }
        false
    }

    pub fn detect_mewgenics_running() -> bool {
        any_process_matches(super::is_mewgenics_process_name)
    }
}

#[cfg(target_os = "linux")]
mod os_proc {
    use std::fs;

    pub fn detect_mewgenics_running() -> bool {
        let Ok(entries) = fs::read_dir("/proc") else {
            return false;
        };
        for entry in entries.flatten() {
            let file_name = entry.file_name();
            let pid_str = file_name.to_string_lossy();
            if !pid_str.bytes().all(|b| b.is_ascii_digit()) {
                continue;
            }
            let pid_dir = entry.path();
            if let Ok(comm) = fs::read_to_string(pid_dir.join("comm")) {
                if super::is_mewgenics_process_name(comm.trim()) {
                    return true;
                }
            }
            if let Ok(cmdline) = fs::read(pid_dir.join("cmdline")) {
                for arg in cmdline.split(|&b| b == 0) {
                    if let Ok(text) = std::str::from_utf8(arg) {
                        if super::is_mewgenics_process_name(text) {
                            return true;
                        }
                    }
                }
            }
        }
        false
    }
}

#[cfg(not(any(target_os = "windows", target_os = "linux")))]
mod os_proc {
    pub fn detect_mewgenics_running() -> bool {
        false
    }
}

#[cfg(test)]
thread_local! {
    static TEST_GAME_RUNNING_OVERRIDE: std::cell::Cell<Option<bool>> = const { std::cell::Cell::new(None) };
}

#[cfg(test)]
pub(crate) fn with_game_running_override<T>(running: bool, f: impl FnOnce() -> T) -> T {
    struct ResetGuard(Option<bool>);
    impl Drop for ResetGuard {
        fn drop(&mut self) {
            TEST_GAME_RUNNING_OVERRIDE.with(|cell| cell.set(self.0));
        }
    }

    let previous = TEST_GAME_RUNNING_OVERRIDE.with(|cell| cell.replace(Some(running)));
    let _guard = ResetGuard(previous);
    f()
}

/// Detect whether `Mewgenics.exe` (or Linux/Proton `Mewgenics`) is currently running.
pub fn is_mewgenics_running() -> bool {
    #[cfg(test)]
    if let Some(override_val) = TEST_GAME_RUNNING_OVERRIDE.with(|cell| cell.get()) {
        return override_val;
    }
    os_proc::detect_mewgenics_running()
}

/// Fail closed if Mewgenics is currently running so voice packs and `catgen.gon.patch`
/// are never mutated under a live game process.
pub fn ensure_game_not_running() -> Result<(), String> {
    if is_mewgenics_running() {
        return Err(GAME_RUNNING_ERROR.to_string());
    }
    Ok(())
}

/// Returns true if an I/O error looks like a file-lock / sharing violation (commonly
/// caused when Mewgenics or another process has the target file or folder open).
pub fn is_file_lock_io_error(err: &std::io::Error) -> bool {
    if err.kind() == ErrorKind::PermissionDenied {
        return true;
    }
    #[cfg(target_os = "windows")]
    {
        // ERROR_ACCESS_DENIED (5), ERROR_SHARING_VIOLATION (32), ERROR_LOCK_VIOLATION (33)
        if matches!(err.raw_os_error(), Some(5 | 32 | 33)) {
            return true;
        }
    }
    false
}

/// Enrich filesystem mutation errors with a clear game-lock hint when the OS reports
/// a sharing/lock/permission error.
pub fn format_fs_error(action: &str, err: &std::io::Error) -> String {
    if is_file_lock_io_error(err) {
        format!(
            "{action}: {err}. A file may be locked by Mewgenics or another program — close Mewgenics and try again."
        )
    } else {
        format!("{action}: {err}")
    }
}

/// Tauri IPC command used by the Desktop UI to display a live running-game warning banner.
#[tauri::command]
pub fn is_game_running() -> bool {
    is_mewgenics_running()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_mewgenics_executable_names_and_rejects_unrelated() {
        for matched in [
            "Mewgenics.exe",
            "mewgenics.exe",
            "MEWGENICS.EXE",
            "mewgenics",
            r"C:\Program Files (x86)\Steam\steamapps\common\Mewgenics\Mewgenics.exe",
            r#""Z:\home\deck\.steam\steam\steamapps\common\Mewgenics\Mewgenics.exe""#,
            "/home/deck/.local/share/Steam/steamapps/common/Mewgenics/Mewgenics",
        ] {
            assert!(
                is_mewgenics_process_name(matched),
                "expected match for {matched}"
            );
        }

        for rejected in [
            "",
            "   ",
            "MewVoice.exe",
            "mewvoice-desktop",
            "Mewtator.exe",
            "MewgenicsLauncher.exe",
            "notepad.exe",
        ] {
            assert!(
                !is_mewgenics_process_name(rejected),
                "expected non-match for {rejected}"
            );
        }
    }

    #[test]
    fn ensure_game_not_running_enforces_guard() {
        let err = with_game_running_override(true, ensure_game_not_running).unwrap_err();
        assert_eq!(err, GAME_RUNNING_ERROR);
        assert!(with_game_running_override(false, ensure_game_not_running).is_ok());
    }

    #[test]
    fn format_fs_error_flags_permission_denied_as_possible_file_lock() {
        let locked = std::io::Error::new(ErrorKind::PermissionDenied, "access denied");
        let msg = format_fs_error("Failed to finalize file write", &locked);
        assert!(msg.contains("locked by Mewgenics"));

        let missing = std::io::Error::new(ErrorKind::NotFound, "missing");
        let plain = format_fs_error("Failed to open", &missing);
        assert!(!plain.contains("locked by Mewgenics"));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_process_snapshot_finds_current_test_executable() {
        let current_exe = std::env::current_exe().unwrap();
        let current_name = current_exe
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap()
            .to_string();
        assert!(
            os_proc::any_process_matches(|name| name.eq_ignore_ascii_case(&current_name)),
            "expected Toolhelp32 snapshot to observe current test process {current_name}"
        );
    }
}
