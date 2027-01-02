use crate::commands::process::{ensure_game_not_running, format_fs_error};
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
const MANAGED_BEGIN: &str = "// BEGIN MEWVOICE MANAGED";
const MANAGED_END: &str = "// END MEWVOICE MANAGED";

#[derive(Debug, PartialEq, Eq)]
enum StripOutcome {
    RemoveFile,
    WriteCleaned(String),
    PreserveUnchanged,
}

fn is_legacy_mewvoice_only_patch(normalized: &str) -> bool {
    let trimmed = normalized.trim();
    let Some(rest) = trimmed.strip_prefix("voice_sets.append") else {
        return false;
    };
    let rest = rest.trim_start();
    let Some(inner) = rest.strip_prefix('{') else {
        return false;
    };
    let Some(body) = inner.strip_suffix('}') else {
        return false;
    };
    !body.contains('{') && !body.contains('}')
}

fn strip_managed_voice_patch(existing: &str) -> StripOutcome {
    let normalized = existing.replace("\r\n", "\n");
    let lines: Vec<&str> = normalized.split('\n').collect();

    if let Some(begin_idx) = lines.iter().position(|&line| line == MANAGED_BEGIN) {
        if let Some(rel_end) = lines[begin_idx + 1..]
            .iter()
            .position(|&line| line == MANAGED_END)
        {
            let end_idx = begin_idx + 1 + rel_end;
            let before = lines[..begin_idx].join("\n");
            let after = lines[end_idx + 1..].join("\n");
            let before_clean = before.trim_end_matches('\n');
            let after_clean = after.trim_start_matches('\n').trim_end_matches('\n');

            let has_before = !before_clean.trim().is_empty();
            let has_after = !after_clean.trim().is_empty();

            return match (has_before, has_after) {
                (false, false) => StripOutcome::RemoveFile,
                (true, false) => StripOutcome::WriteCleaned(format!("{before_clean}\n")),
                (false, true) => StripOutcome::WriteCleaned(format!("{after_clean}\n")),
                (true, true) => {
                    StripOutcome::WriteCleaned(format!("{before_clean}\n\n{after_clean}\n"))
                }
            };
        }
    }

    if is_legacy_mewvoice_only_patch(&normalized) {
        return StripOutcome::RemoveFile;
    }

    StripOutcome::PreserveUnchanged
}

/// Atomic write of the merged catgen.gon.patch to the MewVoice mod data directory.
///
/// Write target: <mod_root>/MewVoice/data/catgen.gon.patch
#[tauri::command]
pub fn write_voice_patch(mod_root: String, content: String) -> Result<(), String> {
    ensure_game_not_running()?;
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

/// Safely roll back MewVoice's managed block in `catgen.gon.patch` so the game
/// falls back to vanilla voices without disturbing any unrelated user edits.
///
/// Returns one of: `"already_clean"`, `"removed"`, `"cleaned"`, `"preserved"`.
#[tauri::command]
pub fn restore_vanilla_voices(mod_root: String) -> Result<String, String> {
    ensure_game_not_running()?;
    let root = validate_mod_root(&mod_root)?;
    let canonical_root = fs::canonicalize(&root)
        .map_err(|e| format!("Failed to resolve mod root directory: {e}"))?;

    let mewvoice_dir = root.join("MewVoice");
    match fs::symlink_metadata(&mewvoice_dir) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err("Refusing to modify patch through symlinked directory".to_string());
            }
            if !meta.is_dir() {
                return Ok("already_clean".to_string());
            }
        }
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok("already_clean".to_string()),
        Err(e) => return Err(format!("Failed to inspect patch directory: {e}")),
    }

    let canonical_mewvoice = fs::canonicalize(&mewvoice_dir)
        .map_err(|e| format!("Failed to resolve MewVoice directory: {e}"))?;
    if !canonical_mewvoice.starts_with(&canonical_root) {
        return Err("MewVoice directory escapes mod root".to_string());
    }

    // Remove optional chat emote manifest if present so vanilla rollback leaves zero active hooks
    crate::commands::emotes::remove_emote_manifest_if_present(&mewvoice_dir, &canonical_mewvoice)?;

    let data_dir = mewvoice_dir.join("data");
    match fs::symlink_metadata(&data_dir) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err("Refusing to modify patch through symlinked directory".to_string());
            }
            if !meta.is_dir() {
                return Ok("already_clean".to_string());
            }
        }
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok("already_clean".to_string()),
        Err(e) => return Err(format!("Failed to inspect patch directory: {e}")),
    }

    let canonical_data = fs::canonicalize(&data_dir)
        .map_err(|e| format!("Failed to resolve patch directory: {e}"))?;
    if !canonical_data.starts_with(&canonical_root) {
        return Err("Patch directory escapes mod root".to_string());
    }

    let patch_path = data_dir.join("catgen.gon.patch");
    match fs::symlink_metadata(&patch_path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.is_file() {
                return Err("Refusing to modify unsafe patch file".to_string());
            }
        }
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok("already_clean".to_string()),
        Err(e) => return Err(format!("Failed to inspect existing patch file: {e}")),
    }

    let canonical_patch = fs::canonicalize(&patch_path)
        .map_err(|e| format!("Failed to resolve patch file: {e}"))?;
    if !canonical_patch.starts_with(&canonical_data) {
        return Err("Patch file escapes patch directory".to_string());
    }

    let file = fs::File::open(&patch_path)
        .map_err(|e| format_fs_error("Failed to open existing patch file", &e))?;
    let bytes = read_bounded(file, MAX_PATCH_BYTES as u64, "existing patch file")?;
    let text = String::from_utf8(bytes)
        .map_err(|e| format!("Existing patch file is not valid UTF-8: {e}"))?;

    match strip_managed_voice_patch(&text) {
        StripOutcome::RemoveFile => {
            fs::remove_file(&patch_path)
                .map_err(|e| format_fs_error("Failed to remove voice patch", &e))?;
            log::info!("Restored vanilla voices by removing {}", patch_path.display());
            Ok("removed".to_string())
        }
        StripOutcome::WriteCleaned(cleaned) => {
            atomic_write_new_temp(&data_dir, &patch_path, cleaned.as_bytes())?;
            log::info!(
                "Restored vanilla voices by cleaning managed block in {}",
                patch_path.display()
            );
            Ok("cleaned".to_string())
        }
        StripOutcome::PreserveUnchanged => {
            log::info!(
                "No MewVoice managed block found in {}; left custom patch intact",
                patch_path.display()
            );
            Ok("preserved".to_string())
        }
    }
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
    use crate::commands::process::{with_game_running_override, GAME_RUNNING_ERROR};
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
        with_game_running_override(false, || {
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
        });
    }

    #[test]
    fn write_voice_patch_rejects_when_mewgenics_is_running() {
        let root = temp_root("patch-game-running");
        let err = with_game_running_override(true, || {
            write_voice_patch(
                root.to_string_lossy().to_string(),
                "voice_sets.append {\n    cat1 1\n}\n".to_string(),
            )
        })
        .unwrap_err();
        assert_eq!(err, GAME_RUNNING_ERROR);
        assert!(!root.join("MewVoice").join("data").join("catgen.gon.patch").exists());
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn write_voice_patch_rejects_oversized_and_nul_content() {
        with_game_running_override(false, || {
            let root = temp_root("patch-limits");
            let root_str = root.to_string_lossy().to_string();

            let too_big = "a".repeat(MAX_PATCH_BYTES + 1);
            assert!(write_voice_patch(root_str.clone(), too_big).is_err());

            assert!(write_voice_patch(root_str, "voice_sets.append {\0}\n".to_string()).is_err());

            fs::remove_dir_all(&root).ok();
        });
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
        with_game_running_override(false, || {
            let root = temp_root("readpatch");
            let root_str = root.to_string_lossy().to_string();
            assert_eq!(read_voice_patch(root_str.clone()).unwrap(), None);

            let content = "voice_sets.append {\n    cat1 1\n}\n".to_string();
            write_voice_patch(root_str.clone(), content.clone()).unwrap();
            assert_eq!(read_voice_patch(root_str).unwrap(), Some(content));

            fs::remove_dir_all(&root).ok();
        });
    }

    #[test]
    fn restore_vanilla_voices_removes_managed_only_and_legacy_patches() {
        with_game_running_override(false, || {
            let root = temp_root("restore-remove");
            let root_str = root.to_string_lossy().to_string();

            assert_eq!(
                restore_vanilla_voices(root_str.clone()).unwrap(),
                "already_clean"
            );

            let managed_only = format!(
                "{MANAGED_BEGIN}\nvoice_sets.append {{\n    cat1 2\n}}\n{MANAGED_END}\n"
            );
            write_voice_patch(root_str.clone(), managed_only).unwrap();
            let patch_path = root.join("MewVoice").join("data").join("catgen.gon.patch");
            assert!(patch_path.exists());

            assert_eq!(restore_vanilla_voices(root_str.clone()).unwrap(), "removed");
            assert!(!patch_path.exists());

            // Legacy unmarked MewVoice-only patch is also removed cleanly
            let legacy = "voice_sets.append {\n    old_cat 1\n}\n".to_string();
            write_voice_patch(root_str.clone(), legacy).unwrap();
            assert_eq!(restore_vanilla_voices(root_str).unwrap(), "removed");
            assert!(!patch_path.exists());

            fs::remove_dir_all(&root).ok();
        });
    }

    #[test]
    fn restore_vanilla_voices_preserves_unrelated_edits_around_managed_block() {
        with_game_running_override(false, || {
            let root = temp_root("restore-preserve");
            let root_str = root.to_string_lossy().to_string();
            let patch_path = root.join("MewVoice").join("data").join("catgen.gon.patch");

            let mixed = format!(
                "// custom header\ncustom_flag true\n\n{MANAGED_BEGIN}\nvoice_sets.append {{\n    cat1 2\n    male1 0\n}}\n{MANAGED_END}\n// trailing custom note\n"
            );
            write_voice_patch(root_str.clone(), mixed).unwrap();

            assert_eq!(restore_vanilla_voices(root_str.clone()).unwrap(), "cleaned");
            let remaining = fs::read_to_string(&patch_path).unwrap();
            assert!(remaining.contains("// custom header\ncustom_flag true"));
            assert!(remaining.contains("// trailing custom note"));
            assert!(!remaining.contains(MANAGED_BEGIN));
            assert!(!remaining.contains("cat1 2"));

            // Unrelated multi-block file without markers is left completely untouched
            let custom_multi =
                "voice_sets.append {\n    manual 1\n}\nother_section {\n    x 1\n}\n".to_string();
            write_voice_patch(root_str.clone(), custom_multi.clone()).unwrap();
            assert_eq!(restore_vanilla_voices(root_str).unwrap(), "preserved");
            assert_eq!(fs::read_to_string(&patch_path).unwrap(), custom_multi);

            fs::remove_dir_all(&root).ok();
        });
    }

    #[test]
    fn restore_vanilla_voices_rejects_when_mewgenics_is_running() {
        let root = temp_root("restore-running");
        let root_str = root.to_string_lossy().to_string();
        let managed = format!("{MANAGED_BEGIN}\nvoice_sets.append {{\n    cat1 1\n}}\n{MANAGED_END}\n");
        with_game_running_override(false, || {
            write_voice_patch(root_str.clone(), managed.clone()).unwrap();
        });

        let err = with_game_running_override(true, || restore_vanilla_voices(root_str)).unwrap_err();
        assert_eq!(err, GAME_RUNNING_ERROR);
        assert_eq!(
            fs::read_to_string(root.join("MewVoice").join("data").join("catgen.gon.patch"))
                .unwrap(),
            managed
        );
        fs::remove_dir_all(&root).ok();
    }
}
