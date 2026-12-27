use crate::commands::security::{
    atomic_write_new_temp, ensure_real_dir, read_bounded, validate_mod_root,
};
use std::fs;
use std::io::{ErrorKind, Write};
use std::path::Path;

/// Mewgenics 1.2+ refuses to load a mod folder without a modinfo.gon declaring
/// the game versions it supports. List form covers stable (1.0/1.1) and 1.2.
const MODINFO_GON: &str = "requires_version [1.0 1.1 1.2]\n";

const MAX_PATCH_BYTES: usize = 1024 * 1024;

/// Atomic write of the merged catgen.gon.patch to the MewVoice mod data directory.
///
/// Write target: <mod_root>/MewVoice/data/catgen.gon.patch
#[tauri::command]
pub fn write_voice_patch(mod_root: String, content: String) -> Result<(), String> {
    let root = validate_mod_root(&mod_root)?;

    if content.len() > MAX_PATCH_BYTES {
        return Err("Voice patch exceeds maximum allowed size (1 MiB)".to_string());
    }
    if content.as_bytes().contains(&0) {
        return Err("Voice patch must not contain NUL bytes".to_string());
    }

    let mewvoice_dir = ensure_real_dir(&root, "MewVoice")?;
    let data_dir = ensure_real_dir(&mewvoice_dir, "data")?;

    // Ensure MewVoice/description.json and modinfo.gon exist (Mewtator / Mewgenics 1.2+)
    ensure_mod_metadata(&mewvoice_dir)?;

    let patch_path = data_dir.join("catgen.gon.patch");
    atomic_write_new_temp(&data_dir, &patch_path, content.as_bytes())?;

    log::info!("Voice patch written to {}", patch_path.display());
    Ok(())
}

/// Read the existing catgen.gon.patch, or return Ok(None) if it does not exist yet.
#[tauri::command]
pub fn read_voice_patch(mod_root: String) -> Result<Option<String>, String> {
    let root = validate_mod_root(&mod_root)?;

    let mewvoice_dir = root.join("MewVoice");
    let data_dir = mewvoice_dir.join("data");
    for dir in [&mewvoice_dir, &data_dir] {
        match fs::symlink_metadata(dir) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return Err("Refusing to read patch through symlinked directory".to_string());
                }
                if !meta.is_dir() {
                    return Ok(None);
                }
            }
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(format!("Failed to inspect patch directory: {e}")),
        }
    }

    let patch_path = data_dir.join("catgen.gon.patch");
    match fs::symlink_metadata(&patch_path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.is_file() {
                return Err("Refusing to read unsafe patch file".to_string());
            }
        }
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("Failed to inspect existing patch file: {e}")),
    }

    let file = fs::File::open(&patch_path)
        .map_err(|e| format!("Failed to open existing patch file: {e}"))?;
    let bytes = read_bounded(file, MAX_PATCH_BYTES as u64, "existing patch file")?;
    let text = String::from_utf8(bytes)
        .map_err(|e| format!("Existing patch file is not valid UTF-8: {e}"))?;
    Ok(Some(text))
}

fn create_file_if_absent_no_symlink(path: &Path, bytes: &[u8], label: &str) -> Result<(), String> {
    if let Ok(meta) = fs::symlink_metadata(path) {
        if meta.file_type().is_symlink() {
            return Err(format!("Refusing to use symlinked {label}"));
        }
        return Ok(());
    }

    match fs::OpenOptions::new().write(true).create_new(true).open(path) {
        Ok(mut file) => {
            file.write_all(bytes)
                .map_err(|e| format!("Failed to write {label}: {e}"))?;
            file.flush()
                .map_err(|e| format!("Failed to flush {label}: {e}"))?;
            Ok(())
        }
        Err(e) if e.kind() == ErrorKind::AlreadyExists => Ok(()),
        Err(e) => Err(format!("Failed to write {label}: {e}")),
    }
}

/// Ensure the MewVoice mod has a valid description.json (Mewtator) and
/// modinfo.gon (Mewgenics 1.2+). Existing files are never overwritten.
pub(crate) fn ensure_mod_metadata(mewvoice_dir: &Path) -> Result<(), String> {
    match fs::symlink_metadata(mewvoice_dir) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.is_dir() {
                return Err("MewVoice mod directory must be a non-symlink directory".to_string());
            }
        }
        Err(e) if e.kind() == ErrorKind::NotFound => {
            fs::create_dir_all(mewvoice_dir)
                .map_err(|e| format!("Failed to create mod directory: {e}"))?;
        }
        Err(e) => return Err(format!("Failed to inspect mod directory: {e}")),
    }

    let meta_path = mewvoice_dir.join("description.json");
    let metadata = serde_json::json!({
        "name": "MewVoice Master Mod",
        "description": "Merged voice pack registrations from MewVoice Desktop",
        "author": "MewVoice",
        "version": "1.0.0"
    });
    let meta_bytes = serde_json::to_string_pretty(&metadata)
        .map_err(|e| format!("Failed to serialize description.json: {e}"))?;
    create_file_if_absent_no_symlink(&meta_path, meta_bytes.as_bytes(), "description.json")?;

    let modinfo_path = mewvoice_dir.join("modinfo.gon");
    create_file_if_absent_no_symlink(&modinfo_path, MODINFO_GON.as_bytes(), "modinfo.gon")?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp_root(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "mewvoice-test-{}-{}-{}",
            tag,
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
    fn write_voice_patch_creates_patch_metadata_and_modinfo() {
        let root = temp_root("patch");
        write_voice_patch(
            root.to_string_lossy().to_string(),
            "voice_sets.append {\n}\n".to_string(),
        )
        .unwrap();

        let mew = root.join("MewVoice");
        assert!(mew.join("data").join("catgen.gon.patch").exists());
        assert!(mew.join("description.json").exists());
        assert_eq!(
            fs::read_to_string(mew.join("modinfo.gon")).unwrap(),
            "requires_version [1.0 1.1 1.2]\n"
        );

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn write_voice_patch_rejects_oversized_and_nul_content() {
        let root = temp_root("patch-limits");
        let root_str = root.to_string_lossy().to_string();

        let too_big = "a".repeat(MAX_PATCH_BYTES + 1);
        assert!(write_voice_patch(root_str.clone(), too_big).is_err());

        assert!(write_voice_patch(root_str, "voice_sets.append {\0}\n".to_string()).is_err());

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn ensure_mod_metadata_preserves_existing_modinfo() {
        let root = temp_root("preserve");
        let mew = root.join("MewVoice");
        fs::create_dir_all(&mew).unwrap();
        fs::write(mew.join("modinfo.gon"), "requires_version 1.3\n").unwrap();

        ensure_mod_metadata(&mew).unwrap();

        assert_eq!(
            fs::read_to_string(mew.join("modinfo.gon")).unwrap(),
            "requires_version 1.3\n"
        );
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn read_voice_patch_returns_none_then_some() {
        let root = temp_root("readpatch");
        let root_str = root.to_string_lossy().to_string();
        assert_eq!(read_voice_patch(root_str.clone()).unwrap(), None);

        let content = "voice_sets.append {\n    cat1 1\n}\n".to_string();
        write_voice_patch(root_str.clone(), content.clone()).unwrap();
        assert_eq!(read_voice_patch(root_str).unwrap(), Some(content));

        fs::remove_dir_all(&root).ok();
    }
}
