use std::fs;
use std::io::{ErrorKind, Read, Write};
use std::path::{Component, Path, PathBuf};

const WINDOWS_RESERVED_NAMES: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// Returns true if `stem` matches a Windows reserved device name (case-insensitive).
pub fn is_windows_reserved_name(stem: &str) -> bool {
    WINDOWS_RESERVED_NAMES
        .iter()
        .any(|reserved| stem.eq_ignore_ascii_case(reserved))
}

/// Validate a voice pack folder name: `^[A-Za-z0-9_-]{1,64}$` and not a Windows reserved device name.
pub fn validate_safe_folder_name(name: &str) -> Result<(), String> {
    if name.is_empty()
        || name.len() > 64
        || !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        || is_windows_reserved_name(name)
    {
        return Err(format!("Invalid pack folder name: {name}"));
    }
    Ok(())
}

/// Validate a remote pack ID: `^[A-Za-z0-9_-]{1,128}$`.
pub fn validate_pack_id(pack_id: &str) -> Result<&str, String> {
    if pack_id.is_empty()
        || pack_id.len() > 128
        || !pack_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err(format!("Invalid pack ID: {pack_id}"));
    }
    Ok(pack_id)
}

/// Validate a mod root directory path:
/// - non-empty and free of NUL bytes
/// - absolute path without `..` traversal components
/// - not a filesystem root (`parent().is_some()`, both before and after canonicalization)
/// - existing non-symlink directory (`symlink_metadata` + `is_dir`)
pub fn validate_mod_root(mod_root: &str) -> Result<PathBuf, String> {
    if mod_root.trim().is_empty() || mod_root.contains('\0') {
        return Err("Mod root path is required".to_string());
    }

    let path = PathBuf::from(mod_root);
    if !path.is_absolute() {
        return Err("Mod root path must be an absolute directory path".to_string());
    }
    if path.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err("Mod root path must not contain parent directory segments".to_string());
    }
    if path.parent().is_none() {
        return Err("Mod root path cannot be a filesystem root".to_string());
    }

    let meta = fs::symlink_metadata(&path)
        .map_err(|e| format!("Invalid mod root directory: {e}"))?;
    if meta.file_type().is_symlink() {
        return Err("Mod root directory cannot be a symlink".to_string());
    }
    if !meta.is_dir() {
        return Err("Mod root path must be an existing directory".to_string());
    }

    let canonical = fs::canonicalize(&path)
        .map_err(|e| format!("Failed to resolve mod root directory: {e}"))?;
    if canonical.parent().is_none() {
        return Err("Mod root path cannot resolve to a filesystem root".to_string());
    }

    Ok(path)
}

/// Ensure `<parent>/<child>` exists as a real non-symlink directory, creating it if absent.
pub fn ensure_real_dir(parent: &Path, child: &str) -> Result<PathBuf, String> {
    let dir = parent.join(child);
    match fs::symlink_metadata(&dir) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err(format!("Refusing to use symlinked directory: {}", dir.display()));
            }
            if !meta.is_dir() {
                return Err(format!("Expected directory but found file: {}", dir.display()));
            }
            Ok(dir)
        }
        Err(e) if e.kind() == ErrorKind::NotFound => {
            match fs::create_dir(&dir) {
                Ok(()) => Ok(dir),
                Err(create_err) if create_err.kind() == ErrorKind::AlreadyExists => {
                    let meta = fs::symlink_metadata(&dir)
                        .map_err(|e| format!("Failed to inspect directory: {e}"))?;
                    if meta.file_type().is_symlink() || !meta.is_dir() {
                        return Err(format!("Refusing to use unsafe directory: {}", dir.display()));
                    }
                    Ok(dir)
                }
                Err(create_err) => Err(format!("Failed to create directory: {create_err}")),
            }
        }
        Err(e) => Err(format!("Failed to inspect directory: {e}")),
    }
}

/// Atomically write `bytes` to `target` by creating a unique `<filename>.<uuid>.tmp` file
/// inside `dir` with `create_new(true)`, flushing and closing it, then renaming into `target`.
pub fn atomic_write_new_temp(dir: &Path, target: &Path, bytes: &[u8]) -> Result<(), String> {
    let dir_meta = fs::symlink_metadata(dir)
        .map_err(|e| format!("Failed to inspect target directory: {e}"))?;
    if dir_meta.file_type().is_symlink() || !dir_meta.is_dir() {
        return Err("Target directory must be a non-symlink directory".to_string());
    }

    match fs::symlink_metadata(target) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err("Refusing to overwrite symlink target".to_string());
            }
            if meta.is_dir() {
                return Err("Target path is a directory".to_string());
            }
        }
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        Err(e) => return Err(format!("Failed to inspect target file: {e}")),
    }

    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "Invalid target filename".to_string())?;
    let temp_path = dir.join(format!("{file_name}.{}.tmp", uuid::Uuid::new_v4()));

    let write_res = (|| -> Result<(), String> {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp_path)
            .map_err(|e| format!("Failed to create temporary file: {e}"))?;
        file.write_all(bytes)
            .map_err(|e| format!("Failed to write temporary file: {e}"))?;
        file.flush()
            .map_err(|e| format!("Failed to flush temporary file: {e}"))?;
        drop(file);
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&temp_path);
        return Err(err);
    }

    if let Err(e) = fs::rename(&temp_path, target) {
        let _ = fs::remove_file(&temp_path);
        return Err(crate::commands::process::format_fs_error(
            "Failed to finalize file write",
            &e,
        ));
    }

    Ok(())
}

/// Read at most `max_bytes` from `reader` using `Read::take(max_bytes + 1)`.
/// Fails if the stream produces more than `max_bytes`.
pub fn read_bounded<R: Read>(reader: R, max_bytes: u64, label: &str) -> Result<Vec<u8>, String> {
    let mut buf = Vec::new();
    let mut limited = reader.take(max_bytes.saturating_add(1));
    limited
        .read_to_end(&mut buf)
        .map_err(|e| format!("Failed to read {label}: {e}"))?;
    if (buf.len() as u64) > max_bytes {
        return Err(format!(
            "{label} exceeds maximum allowed size of {max_bytes} bytes"
        ));
    }
    Ok(buf)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "mewvoice-security-test-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn validate_safe_folder_name_accepts_valid_and_rejects_unsafe() {
        assert!(validate_safe_folder_name("cat_voice-1").is_ok());
        assert!(validate_safe_folder_name(&"a".repeat(64)).is_ok());
        assert!(validate_safe_folder_name("COM0").is_ok());
        assert!(validate_safe_folder_name("COM10").is_ok());

        for bad in [
            "",
            &"a".repeat(65),
            "..",
            "../other",
            "bad name",
            "bad.name",
            "bad\\name",
            "bad:name",
            "CON",
            "con",
            "PrN",
            "aux",
            "NUL",
            "com1",
            "COM9",
            "lpt1",
            "LPT9",
        ] {
            assert!(
                validate_safe_folder_name(bad).is_err(),
                "expected invalid folder name: {bad}"
            );
        }
    }

    #[test]
    fn validate_pack_id_enforces_strict_charset_and_length() {
        assert_eq!(validate_pack_id("abc-123_XYZ").unwrap(), "abc-123_XYZ");
        assert!(validate_pack_id(&"x".repeat(128)).is_ok());

        for bad in [
            "",
            &"x".repeat(129),
            "../evil",
            "pack/id",
            "pack?x=1",
            "pack#frag",
            "pack id",
            "pack.id",
        ] {
            assert!(validate_pack_id(bad).is_err(), "expected invalid pack_id: {bad}");
        }
    }

    #[test]
    fn validate_mod_root_rejects_invalid_and_accepts_real_dir() {
        let dir = temp_dir("modroot");
        assert!(validate_mod_root(&dir.to_string_lossy()).is_ok());

        assert!(validate_mod_root("").is_err());
        assert!(validate_mod_root("   ").is_err());
        assert!(validate_mod_root("relative/path").is_err());

        let file_path = dir.join("not_a_dir.txt");
        fs::write(&file_path, b"hi").unwrap();
        assert!(validate_mod_root(&file_path.to_string_lossy()).is_err());

        let missing = dir.join("does_not_exist");
        assert!(validate_mod_root(&missing.to_string_lossy()).is_err());

        let with_parent = dir.join("..").join(dir.file_name().unwrap());
        assert!(validate_mod_root(&with_parent.to_string_lossy()).is_err());

        #[cfg(target_os = "windows")]
        assert!(validate_mod_root(r"C:\").is_err());
        #[cfg(not(target_os = "windows"))]
        assert!(validate_mod_root("/").is_err());

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn atomic_write_new_temp_writes_and_overwrites_without_leftover_temps() {
        let dir = temp_dir("atomic");
        let target = dir.join("test.txt");

        atomic_write_new_temp(&dir, &target, b"first").unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), "first");

        atomic_write_new_temp(&dir, &target, b"second").unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), "second");

        let leftovers: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty());

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn read_bounded_enforces_exact_cap() {
        let data = vec![b'a'; 16];
        assert_eq!(read_bounded(&data[..], 16, "test").unwrap().len(), 16);
        assert!(read_bounded(&data[..], 15, "test").is_err());
    }
}
