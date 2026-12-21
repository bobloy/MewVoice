use std::fs;
use std::path::{Path, PathBuf};

/// Mewgenics 1.2+ refuses to load a mod folder without a modinfo.gon declaring
/// the game versions it supports. List form covers stable (1.0/1.1) and 1.2.
const MODINFO_GON: &str = "requires_version [1.0 1.1 1.2]\n";

/// Atomic write of the merged catgen.gon.patch to the MewVoice mod data directory.
///
/// Write target: <mod_root>/MewVoice/data/catgen.gon.patch
///
/// Safety:
/// - Creates MewVoice/data/ if it doesn't exist
/// - Writes to a temp file first, then renames (atomic on most filesystems)
/// - Never touches base game directories
#[tauri::command]
pub fn write_voice_patch(mod_root: String, content: String) -> Result<(), String> {
    let data_dir = PathBuf::from(&mod_root)
        .join("MewVoice")
        .join("data");

    fs::create_dir_all(&data_dir)
        .map_err(|e| format!("Failed to create data directory: {e}"))?;

    let patch_path = data_dir.join("catgen.gon.patch");
    let temp_path = data_dir.join("catgen.gon.patch.tmp");

    // Also ensure MewVoice/description.json exists (Mewtator needs this)
    ensure_mod_metadata(&PathBuf::from(&mod_root).join("MewVoice"))?;

    // Write to temp file first
    fs::write(&temp_path, &content)
        .map_err(|e| format!("Failed to write temp patch file: {e}"))?;

    // Atomic rename
    fs::rename(&temp_path, &patch_path)
        .map_err(|e| format!("Failed to finalize patch file: {e}"))?;

    log::info!("Voice patch written to {}", patch_path.display());
    Ok(())
}

/// Read the existing catgen.gon.patch, or return Ok(None) if it does not exist yet.
#[tauri::command]
pub fn read_voice_patch(mod_root: String) -> Result<Option<String>, String> {
    let patch_path = PathBuf::from(&mod_root)
        .join("MewVoice")
        .join("data")
        .join("catgen.gon.patch");
    if !patch_path.exists() {
        return Ok(None);
    }
    fs::read_to_string(&patch_path)
        .map(Some)
        .map_err(|e| format!("Failed to read existing patch file: {e}"))
}

/// Ensure the MewVoice mod has a valid description.json (Mewtator) and
/// modinfo.gon (Mewgenics 1.2+). Existing files are never overwritten.
pub(crate) fn ensure_mod_metadata(mewvoice_dir: &Path) -> Result<(), String> {
    fs::create_dir_all(mewvoice_dir)
        .map_err(|e| format!("Failed to create mod directory: {e}"))?;

    let meta_path = mewvoice_dir.join("description.json");
    if !meta_path.exists() {
        let metadata = serde_json::json!({
            "name": "MewVoice Master Mod",
            "description": "Merged voice pack registrations from MewVoice Desktop",
            "author": "MewVoice",
            "version": "1.0.0"
        });
        fs::write(&meta_path, serde_json::to_string_pretty(&metadata).unwrap())
            .map_err(|e| format!("Failed to write description.json: {e}"))?;
    }

    let modinfo_path = mewvoice_dir.join("modinfo.gon");
    if !modinfo_path.exists() {
        fs::write(&modinfo_path, MODINFO_GON)
            .map_err(|e| format!("Failed to write modinfo.gon: {e}"))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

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
        write_voice_patch(root.to_string_lossy().to_string(), "voice_sets.append {\n}\n".to_string()).unwrap();

        let mew = root.join("MewVoice");
        assert!(mew.join("data").join("catgen.gon.patch").exists());
        assert!(mew.join("description.json").exists());
        assert_eq!(fs::read_to_string(mew.join("modinfo.gon")).unwrap(), "requires_version [1.0 1.1 1.2]\n");

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn ensure_mod_metadata_preserves_existing_modinfo() {
        let root = temp_root("preserve");
        let mew = root.join("MewVoice");
        fs::create_dir_all(&mew).unwrap();
        fs::write(mew.join("modinfo.gon"), "requires_version 1.3\n").unwrap();

        ensure_mod_metadata(&mew).unwrap();

        assert_eq!(fs::read_to_string(mew.join("modinfo.gon")).unwrap(), "requires_version 1.3\n");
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
