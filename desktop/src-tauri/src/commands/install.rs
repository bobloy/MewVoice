use crate::commands::process::{ensure_game_not_running, format_fs_error};
use crate::commands::security::{
    atomic_write_new_temp, ensure_real_dir, is_windows_reserved_name, read_bounded,
    validate_mod_root, validate_safe_folder_name,
};
use std::fs;
use std::io::{ErrorKind, Read, Write};
use std::path::{Component, Path, PathBuf};

const MAX_ZIP_ENTRIES: usize = 500;
const MAX_METADATA_BYTES: u64 = 256 * 1024;
const MAX_ENTRY_BYTES: u64 = 20 * 1024 * 1024;
const MAX_TOTAL_EXTRACTED_BYTES: u64 = 200 * 1024 * 1024;

struct StagingDirGuard {
    path: PathBuf,
}

impl Drop for StagingDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

fn is_allowed_audio_ext(filename: &str) -> bool {
    let lower = filename.to_ascii_lowercase();
    lower.ends_with(".wav") || lower.ends_with(".ogg") || lower.ends_with(".mp3")
}

/// Validate a direct child audio filename inside `audio/voices/<folder_name>/`.
fn validate_safe_audio_filename(filename: &str, relative: &str) -> Result<(), String> {
    if filename.is_empty()
        || filename.len() > 255
        || filename == "."
        || filename == ".."
        || filename.contains('/')
        || filename.contains('\\')
        || filename.contains(':')
        || filename.contains('\0')
        || filename.ends_with('.')
        || filename.ends_with(' ')
        || filename.chars().any(|c| c.is_control())
    {
        return Err(format!("Unsafe audio path in ZIP: {relative}"));
    }

    let mut comps = Path::new(filename).components();
    match (comps.next(), comps.next()) {
        (Some(Component::Normal(_)), None) => {}
        _ => return Err(format!("Unsafe audio path in ZIP: {relative}")),
    }

    if !is_allowed_audio_ext(filename) {
        return Err(format!(
            "Unsafe audio path in ZIP (unsupported file extension): {relative}"
        ));
    }

    let base_stem = filename.split('.').next().unwrap_or("");
    if base_stem.is_empty() || is_windows_reserved_name(base_stem) {
        return Err(format!(
            "Unsafe audio path in ZIP (reserved filename): {relative}"
        ));
    }

    Ok(())
}

/// Validate that a relative entry under `audio/voices/` has no traversal or backslashes.
fn ensure_clean_relative_path(relative: &str) -> Result<(), String> {
    if relative.is_empty() || relative.contains('\\') || relative.contains('\0') {
        return Err(format!("Unsafe audio path in ZIP: {relative}"));
    }
    let mut has_component = false;
    for component in Path::new(relative).components() {
        match component {
            Component::Normal(_) => has_component = true,
            _ => return Err(format!("Unsafe audio path in ZIP: {relative}")),
        }
    }
    if !has_component {
        return Err(format!("Unsafe audio path in ZIP: {relative}"));
    }
    Ok(())
}

/// Stream a single ZIP entry directly to disk while enforcing per-entry and cumulative limits.
fn stream_entry_bounded<R: Read>(
    reader: &mut R,
    dest: &Path,
    total_extracted_bytes: &mut u64,
) -> Result<(), String> {
    let mut out = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(dest)
        .map_err(|e| format!("Failed to create staged file: {e}"))?;

    let mut buf = [0u8; 16 * 1024];
    let mut entry_bytes: u64 = 0;

    loop {
        let n = reader
            .read(&mut buf)
            .map_err(|e| format!("Failed to read ZIP entry: {e}"))?;
        if n == 0 {
            break;
        }
        entry_bytes = entry_bytes
            .checked_add(n as u64)
            .ok_or_else(|| "ZIP entry size overflow".to_string())?;
        if entry_bytes > MAX_ENTRY_BYTES {
            return Err(format!(
                "ZIP entry exceeds maximum allowed size of {} MiB",
                MAX_ENTRY_BYTES / (1024 * 1024)
            ));
        }
        *total_extracted_bytes = total_extracted_bytes
            .checked_add(n as u64)
            .ok_or_else(|| "ZIP archive total size overflow".to_string())?;
        if *total_extracted_bytes > MAX_TOTAL_EXTRACTED_BYTES {
            return Err(format!(
                "ZIP archive exceeds maximum uncompressed size of {} MiB",
                MAX_TOTAL_EXTRACTED_BYTES / (1024 * 1024)
            ));
        }
        out.write_all(&buf[..n])
            .map_err(|e| format!("Failed to write staged file: {e}"))?;
    }

    out.flush()
        .map_err(|e| format!("Failed to flush staged file: {e}"))?;
    Ok(())
}

/// Install a MewVoice ZIP to the Mewtator mod folder.
///
/// Extracts ONLY `audio/voices/<folder>.gon` and direct audio children
/// `audio/voices/<folder>/<clip>.{wav,ogg,mp3}` into `<mod_root>/MewVoice/`
/// via a unique staging directory while enforcing strict ZIP bomb and path limits.
/// Ignores legacy `data/catgen.gon.*.patch` files and skips unused `description.json`.
///
/// Returns the installed pack metadata as JSON.
#[tauri::command]
pub fn install_pack(zip_path: String, mod_root: String) -> Result<String, String> {
    ensure_game_not_running()?;
    let root = validate_mod_root(&mod_root)?;
    let canonical_root = fs::canonicalize(&root)
        .map_err(|e| format!("Failed to resolve mod root directory: {e}"))?;

    let file = fs::File::open(&zip_path).map_err(|e| format!("Failed to open ZIP: {e}"))?;

    let mut archive =
        zip::ZipArchive::new(file).map_err(|e| format!("Failed to read ZIP: {e}"))?;

    if archive.len() > MAX_ZIP_ENTRIES {
        return Err(format!(
            "ZIP archive contains too many entries (max {MAX_ZIP_ENTRIES})"
        ));
    }

    let mut pack_name = String::new();
    let mut author = String::new();
    let mut gender = "male".to_string();
    let mut description = String::new();
    let mut folder_name = String::new();
    let mut clip_counts: serde_json::Map<String, serde_json::Value> = serde_json::Map::new();
    let mut pack_tool_version = String::new();
    let mut has_lufs_metadata = false;
    let mut gon_entry_name: Option<String> = None;

    // Pass 1: reject symlinks, read bounded metadata_*.json only, locate top-level .gon fallback.
    for i in 0..archive.len() {
        let entry = archive.by_index(i).map_err(|e| e.to_string())?;
        if entry.is_symlink() {
            return Err("Unsafe audio path in ZIP (symlink entries are not allowed)".to_string());
        }

        let name = entry.name().map_err(|e| e.to_string())?.to_string();
        if entry.is_dir() {
            continue;
        }

        // Skip unused description.json completely
        if name == "description.json" {
            continue;
        }

        if name.starts_with("metadata_")
            && name.ends_with(".json")
            && !name.contains('/')
            && !name.contains('\\')
        {
            if entry.size() > MAX_METADATA_BYTES {
                return Err(format!(
                    "Pack metadata JSON exceeds maximum allowed size of {} KiB",
                    MAX_METADATA_BYTES / 1024
                ));
            }
            let bytes = read_bounded(entry, MAX_METADATA_BYTES, "pack metadata JSON")?;
            if let Ok(content) = String::from_utf8(bytes) {
                if let Ok(meta) = serde_json::from_str::<serde_json::Value>(&content) {
                    pack_name = meta
                        .get("name")
                        .or_else(|| meta.get("pack_name"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    author = meta
                        .get("author")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    gender = meta
                        .get("gender")
                        .and_then(|v| v.as_str())
                        .unwrap_or("male")
                        .to_string();
                    description = meta
                        .get("description")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();

                    if let Some(counts) = meta.get("clip_counts").and_then(|v| v.as_object()) {
                        clip_counts = counts.clone();
                    }

                    if let Some(pn) = meta.get("pack_name").and_then(|v| v.as_str()) {
                        folder_name = pn.to_string();
                    }
                    if let Some(tv) = meta.get("tool_version").and_then(|v| v.as_str()) {
                        pack_tool_version = tv.to_string();
                        if !pack_tool_version.trim().is_empty() {
                            has_lufs_metadata = true;
                        }
                    }
                    if meta.get("lufs_target").is_some()
                        || meta
                            .get("normalized_lufs")
                            .and_then(|v| v.as_bool())
                            .unwrap_or(false)
                    {
                        has_lufs_metadata = true;
                    }
                }
            }
            continue;
        }

        if let Some(relative) = name.strip_prefix("audio/voices/") {
            if gon_entry_name.is_none()
                && relative.ends_with(".gon")
                && !relative.contains('/')
                && !relative.contains('\\')
            {
                gon_entry_name = Some(name);
            }
        }
    }

    // If no folder_name from metadata, infer from the first top-level .gon found
    if folder_name.is_empty() {
        if let Some(gon) = gon_entry_name.as_deref() {
            let stem = gon
                .strip_prefix("audio/voices/")
                .unwrap_or(gon)
                .strip_suffix(".gon")
                .unwrap_or(gon);
            if !stem.contains('/') && !stem.contains('\\') {
                folder_name = stem.to_string();
            }
        }
    }

    if folder_name.is_empty() {
        return Err("Could not determine pack folder name from ZIP".to_string());
    }
    validate_safe_folder_name(&folder_name)?;

    if pack_name.is_empty() {
        pack_name = folder_name.clone();
    }

    // Version compatibility check — only runs when the pack carries a tool_version
    let compatibility_warning: Option<String> = if !pack_tool_version.is_empty() {
        let app_ver = env!("CARGO_PKG_VERSION");
        match (parse_semver(&pack_tool_version), parse_semver(app_ver)) {
            (Some((pack_maj, pack_min, _)), Some((app_maj, app_min, _))) => {
                if pack_maj > app_maj {
                    return Err(format!(
                        "This pack requires MewVoice v{pack_tool_version} or later. \
                         Please update the MewVoice desktop app before installing."
                    ));
                } else if pack_maj == app_maj && pack_min > app_min {
                    Some(format!(
                        "This pack was built with MewVoice v{pack_tool_version}, which is newer \
                         than your installed version (v{app_ver}). \
                         It should still work, but consider updating."
                    ))
                } else {
                    None
                }
            }
            _ => None,
        }
    } else {
        None
    };

    // Prepare non-symlink directory hierarchy inside mod_root
    let mewvoice_dir = ensure_real_dir(&root, "MewVoice")?;
    let audio_parent = ensure_real_dir(&mewvoice_dir, "audio")?;
    let voices_dir = ensure_real_dir(&audio_parent, "voices")?;

    let canonical_voices = fs::canonicalize(&voices_dir)
        .map_err(|e| format!("Failed to resolve voices directory: {e}"))?;
    if !canonical_voices.starts_with(&canonical_root) {
        return Err("Voices directory escapes mod root".to_string());
    }

    // Create unique staging directory inside voices_dir (auto-cleaned on drop)
    let staging_dir = voices_dir.join(format!(".staging_{}", uuid::Uuid::new_v4()));
    fs::create_dir(&staging_dir)
        .map_err(|e| format!("Failed to create staging directory: {e}"))?;
    let _staging_guard = StagingDirGuard {
        path: staging_dir.clone(),
    };

    let staging_meta = fs::symlink_metadata(&staging_dir)
        .map_err(|e| format!("Failed to inspect staging directory: {e}"))?;
    if staging_meta.file_type().is_symlink() || !staging_meta.is_dir() {
        return Err("Staging directory is invalid".to_string());
    }
    let canonical_staging = fs::canonicalize(&staging_dir)
        .map_err(|e| format!("Failed to resolve staging directory: {e}"))?;
    if !canonical_staging.starts_with(&canonical_voices) {
        return Err("Staging directory escapes voices directory".to_string());
    }

    let expected_gon_rel = format!("{folder_name}.gon");
    let expected_dir_prefix = format!("{folder_name}/");
    let staged_gon_path = staging_dir.join(&expected_gon_rel);
    let staged_audio_dir = staging_dir.join(&folder_name);

    let mut total_extracted_bytes: u64 = 0;
    let mut has_gon = false;
    let mut has_audio = false;

    // Pass 2: validate and stream ONLY entries belonging to this pack into staging_dir
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        if entry.is_symlink() {
            return Err("Unsafe audio path in ZIP (symlink entries are not allowed)".to_string());
        }

        let name = entry.name().map_err(|e| e.to_string())?.to_string();

        // Skip legacy patch files
        if name.starts_with("data/catgen.gon.") && name.ends_with(".patch") {
            log::info!("Legacy patch detected (ignored): {}", name);
            continue;
        }

        if name.starts_with("audio\\voices\\")
            || name.starts_with("audio/voices\\")
            || name.starts_with("audio\\voices/")
        {
            return Err(format!("Unsafe audio path in ZIP: {name}"));
        }

        let Some(relative) = name.strip_prefix("audio/voices/") else {
            continue;
        };

        if entry.is_dir() {
            let trimmed = relative.trim_end_matches('/');
            if trimmed.is_empty() || trimmed == folder_name {
                continue;
            }
            return Err(format!(
                "Unsafe audio path in ZIP (unexpected directory): {relative}"
            ));
        }

        ensure_clean_relative_path(relative)?;

        if entry.size() > MAX_ENTRY_BYTES {
            return Err(format!(
                "ZIP entry exceeds maximum allowed size of {} MiB",
                MAX_ENTRY_BYTES / (1024 * 1024)
            ));
        }
        if total_extracted_bytes
            .checked_add(entry.size())
            .map_or(true, |n| n > MAX_TOTAL_EXTRACTED_BYTES)
        {
            return Err(format!(
                "ZIP archive exceeds maximum uncompressed size of {} MiB",
                MAX_TOTAL_EXTRACTED_BYTES / (1024 * 1024)
            ));
        }

        if relative == expected_gon_rel {
            stream_entry_bounded(&mut entry, &staged_gon_path, &mut total_extracted_bytes)?;
            has_gon = true;
        } else if let Some(filename) = relative.strip_prefix(&expected_dir_prefix) {
            validate_safe_audio_filename(filename, relative)?;
            if !has_audio {
                fs::create_dir(&staged_audio_dir)
                    .map_err(|e| format!("Failed to create staged audio directory: {e}"))?;
                let meta = fs::symlink_metadata(&staged_audio_dir)
                    .map_err(|e| format!("Failed to inspect staged audio directory: {e}"))?;
                if meta.file_type().is_symlink() || !meta.is_dir() {
                    return Err("Staged audio directory is invalid".to_string());
                }
                let canonical_staged_audio = fs::canonicalize(&staged_audio_dir)
                    .map_err(|e| format!("Failed to resolve staged audio directory: {e}"))?;
                if !canonical_staged_audio.starts_with(&canonical_voices) {
                    return Err("Staged audio directory escapes voices directory".to_string());
                }
            }
            let dest = staged_audio_dir.join(filename);
            stream_entry_bounded(&mut entry, &dest, &mut total_extracted_bytes)?;
            has_audio = true;
        } else {
            return Err(format!(
                "Unsafe audio path in ZIP (outside pack folder '{folder_name}'): {relative}"
            ));
        }
    }

    // Validate final destinations before swapping in staged content
    let final_gon = voices_dir.join(&expected_gon_rel);
    let final_audio_dir = voices_dir.join(&folder_name);

    match fs::symlink_metadata(&final_gon) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || meta.is_dir() {
                return Err("Refusing to overwrite unsafe .gon destination".to_string());
            }
        }
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        Err(e) => return Err(format!("Failed to inspect .gon destination: {e}")),
    }

    let mut had_existing_audio_dir = false;
    match fs::symlink_metadata(&final_audio_dir) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.is_dir() {
                return Err("Refusing to overwrite unsafe audio folder destination".to_string());
            }
            let canonical_existing = fs::canonicalize(&final_audio_dir)
                .map_err(|e| format!("Failed to resolve existing audio folder: {e}"))?;
            if !canonical_existing.starts_with(&canonical_voices) {
                return Err("Existing audio folder escapes voices directory".to_string());
            }
            had_existing_audio_dir = true;
        }
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        Err(e) => return Err(format!("Failed to inspect audio folder destination: {e}")),
    }

    let backup_audio_dir = staging_dir.join("._backup_audio");
    if has_audio {
        if had_existing_audio_dir {
            fs::rename(&final_audio_dir, &backup_audio_dir)
                .map_err(|e| format_fs_error("Failed to replace existing audio folder", &e))?;
        }
        if let Err(e) = fs::rename(&staged_audio_dir, &final_audio_dir) {
            if had_existing_audio_dir {
                let _ = fs::rename(&backup_audio_dir, &final_audio_dir);
            }
            return Err(format_fs_error("Failed to finalize audio folder", &e));
        }
    }

    if has_gon {
        if let Err(e) = fs::rename(&staged_gon_path, &final_gon) {
            if has_audio {
                let _ = fs::remove_dir_all(&final_audio_dir);
                if had_existing_audio_dir {
                    let _ = fs::rename(&backup_audio_dir, &final_audio_dir);
                }
            }
            return Err(format_fs_error("Failed to finalize .gon file", &e));
        }
    }

    // Ensure description.json (Mewtator) and modinfo.gon (Mewgenics 1.2+) exist even
    // when auto-sync hasn't written a patch yet.
    crate::commands::catgen::ensure_mod_metadata(&mewvoice_dir)?;

    // Run local Pack Doctor loudness & peak-clipping checks on external third-party
    // ZIPs that lack mewvoice.com LUFS normalization metadata.
    let audio_report = if has_audio && !has_lufs_metadata {
        Some(crate::commands::audio_check::analyze_pack_audio_dir(
            &final_audio_dir,
        ))
    } else {
        None
    };
    let pack_doctor_warnings: Vec<String> = audio_report
        .as_ref()
        .map(|r| r.warnings.clone())
        .unwrap_or_default();

    // Persist normalized metadata_<folder_name>.json so Rescan Folder preserves
    // display name, author, gender, description, and Pack Doctor warnings.
    let meta_dest = mewvoice_dir.join(format!("metadata_{folder_name}.json"));
    match fs::symlink_metadata(&meta_dest) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || meta.is_dir() {
                return Err("Refusing to overwrite unsafe metadata file destination".to_string());
            }
        }
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        Err(e) => return Err(format!("Failed to inspect metadata file destination: {e}")),
    }
    let mut persisted_meta = serde_json::json!({
        "name": pack_name,
        "author": author,
        "gender": gender,
        "description": description,
        "pack_name": folder_name,
        "clip_counts": clip_counts,
        "tool_version": pack_tool_version,
    });
    if !pack_doctor_warnings.is_empty() {
        persisted_meta["pack_doctor_warnings"] = serde_json::json!(pack_doctor_warnings);
    }
    let persisted_bytes = serde_json::to_vec_pretty(&persisted_meta)
        .map_err(|e| format!("Failed to serialize pack metadata: {e}"))?;
    atomic_write_new_temp(&mewvoice_dir, &meta_dest, &persisted_bytes)?;

    let voice_set_id = folder_name.clone();

    // Build result JSON matching InstalledVoicePack interface
    let mut result = serde_json::json!({
        "id": voice_set_id,
        "name": pack_name,
        "folderName": folder_name,
        "gonFileName": format!("{}.gon", folder_name),
        "author": author,
        "gender": gender,
        "description": description,
        "isEnabled": true,
        "frequency": 1,
        "isBasePack": false,
        "installedAt": chrono_now(),
        "clipCounts": clip_counts,
        "toolVersion": pack_tool_version,
    });
    if let Some(warning) = compatibility_warning {
        result["compatibilityWarning"] = serde_json::Value::String(warning);
    }
    if !pack_doctor_warnings.is_empty() {
        result["packDoctorWarnings"] = serde_json::json!(pack_doctor_warnings);
    }
    if let Some(report) = audio_report {
        result["audioReport"] = serde_json::to_value(report).unwrap_or(serde_json::Value::Null);
    }

    log::info!("Installed voice pack: {} ({})", pack_name, voice_set_id);
    Ok(result.to_string())
}

/// Uninstall a voice pack by removing its audio folder and .gon file.
#[tauri::command]
pub fn uninstall_pack(mod_root: String, folder_name: String) -> Result<(), String> {
    ensure_game_not_running()?;
    let root = validate_mod_root(&mod_root)?;
    validate_safe_folder_name(&folder_name)?;

    let canonical_root = fs::canonicalize(&root)
        .map_err(|e| format!("Failed to resolve mod root directory: {e}"))?;

    let mewvoice_dir = root.join("MewVoice");
    let audio_parent = mewvoice_dir.join("audio");
    let voices_dir = audio_parent.join("voices");

    for dir in [&mewvoice_dir, &audio_parent, &voices_dir] {
        match fs::symlink_metadata(dir) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return Err("Refusing to traverse symlinked mod directory".to_string());
                }
                if !meta.is_dir() {
                    return Ok(());
                }
            }
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(format!("Failed to inspect mod directory: {e}")),
        }
    }

    let canonical_voices = fs::canonicalize(&voices_dir)
        .map_err(|e| format!("Failed to resolve voices directory: {e}"))?;
    if !canonical_voices.starts_with(&canonical_root) {
        return Err("Voices directory escapes mod root".to_string());
    }

    // Remove audio folder
    let audio_dir = voices_dir.join(&folder_name);
    match fs::symlink_metadata(&audio_dir) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err("Refusing to remove symlinked audio folder".to_string());
            }
            if meta.is_dir() {
                let canonical_audio = fs::canonicalize(&audio_dir)
                    .map_err(|e| format!("Failed to resolve audio folder: {e}"))?;
                if !canonical_audio.starts_with(&canonical_voices) {
                    return Err("Audio folder escapes voices directory".to_string());
                }
                fs::remove_dir_all(&audio_dir)
                    .map_err(|e| format_fs_error("Failed to remove audio folder", &e))?;
            }
        }
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        Err(e) => return Err(format!("Failed to inspect audio folder: {e}")),
    }

    // Remove .gon file
    let gon_file = voices_dir.join(format!("{}.gon", folder_name));
    match fs::symlink_metadata(&gon_file) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err("Refusing to remove symlinked .gon file".to_string());
            }
            if meta.is_file() {
                let canonical_gon = fs::canonicalize(&gon_file)
                    .map_err(|e| format!("Failed to resolve .gon file: {e}"))?;
                if !canonical_gon.starts_with(&canonical_voices) {
                    return Err(".gon file escapes voices directory".to_string());
                }
                fs::remove_file(&gon_file)
                    .map_err(|e| format_fs_error("Failed to remove .gon file", &e))?;
            }
        }
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        Err(e) => return Err(format!("Failed to inspect .gon file: {e}")),
    }

    // Remove persisted metadata_<folder_name>.json if present
    let canonical_mewvoice = fs::canonicalize(&mewvoice_dir)
        .map_err(|e| format!("Failed to resolve MewVoice directory: {e}"))?;
    let meta_file = mewvoice_dir.join(format!("metadata_{}.json", folder_name));
    match fs::symlink_metadata(&meta_file) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err("Refusing to remove symlinked metadata file".to_string());
            }
            if meta.is_file() {
                let canonical_meta = fs::canonicalize(&meta_file)
                    .map_err(|e| format!("Failed to resolve metadata file: {e}"))?;
                if !canonical_meta.starts_with(&canonical_mewvoice) {
                    return Err("Metadata file escapes MewVoice directory".to_string());
                }
                fs::remove_file(&meta_file)
                    .map_err(|e| format_fs_error("Failed to remove metadata file", &e))?;
            }
        }
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        Err(e) => return Err(format!("Failed to inspect metadata file: {e}")),
    }

    log::info!("Uninstalled voice pack: {}", folder_name);
    Ok(())
}

/// Parse "major.minor.patch" into a numeric triple, returning None on malformed input.
fn parse_semver(v: &str) -> Option<(u32, u32, u32)> {
    let mut parts = v.splitn(3, '.');
    let maj = parts.next()?.parse().ok()?;
    let min = parts.next()?.parse().ok()?;
    let pat = parts.next()?.parse().ok()?;
    Some((maj, min, pat))
}

/// Simple ISO timestamp without chrono dependency
fn chrono_now() -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    format!("{}Z", now.as_secs())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::process::{with_game_running_override, GAME_RUNNING_ERROR};
    use std::io::Write;
    use zip::write::SimpleFileOptions;

    fn install_when_stopped(zip_path: &Path, root: &Path) -> Result<String, String> {
        with_game_running_override(false, || {
            install_pack(
                zip_path.to_string_lossy().to_string(),
                root.to_string_lossy().to_string(),
            )
        })
    }

    fn uninstall_when_stopped(root: &Path, folder_name: &str) -> Result<(), String> {
        with_game_running_override(false, || {
            uninstall_pack(root.to_string_lossy().to_string(), folder_name.to_string())
        })
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "mewvoice-install-test-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_test_zip(path: &Path, entries: &[(&str, &[u8])]) {
        let file = fs::File::create(path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        for (name, data) in entries {
            writer
                .start_file(*name, SimpleFileOptions::default())
                .unwrap();
            writer.write_all(data).unwrap();
        }
        writer.finish().unwrap();
    }

    fn assert_no_staging_leftovers(root: &Path) {
        let voices = root.join("MewVoice").join("audio").join("voices");
        if voices.exists() {
            let staging: Vec<_> = fs::read_dir(&voices)
                .unwrap()
                .flatten()
                .filter(|e| e.file_name().to_string_lossy().starts_with(".staging_"))
                .collect();
            assert!(staging.is_empty(), "leftover staging dirs: {staging:?}");
        }
    }

    #[test]
    fn install_pack_rejects_zip_slip_entry() {
        let root = temp_dir("zipslip");
        let zip_path = root.join("bad.zip");
        write_test_zip(
            &zip_path,
            &[
                ("audio/voices/good.gon", b"voice {}"),
                ("audio/voices/../../escape.txt", b"boom"),
            ],
        );

        let err = install_when_stopped(&zip_path, &root).unwrap_err();
        assert!(err.contains("Unsafe audio path"), "unexpected error: {err}");
        assert!(!root.join("MewVoice").join("escape.txt").exists());
        assert!(!root.join("escape.txt").exists());
        assert_no_staging_leftovers(&root);

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn install_pack_rejects_unscoped_pack_entries() {
        let root = temp_dir("unscoped");
        let zip_path = root.join("unscoped.zip");
        write_test_zip(
            &zip_path,
            &[
                ("audio/voices/good_cat.gon", b"voice {}"),
                ("audio/voices/other_cat/hijack.wav", b"RIFF"),
            ],
        );

        let err = install_when_stopped(&zip_path, &root).unwrap_err();
        assert!(err.contains("outside pack folder"), "unexpected error: {err}");
        assert!(!root.join("MewVoice/audio/voices/other_cat").exists());
        assert!(!root.join("MewVoice/audio/voices/good_cat.gon").exists());
        assert_no_staging_leftovers(&root);

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn install_pack_rejects_bad_extensions_subdirs_ads_and_reserved_names() {
        let cases: &[(&str, &str)] = &[
            ("badext", "audio/voices/good_cat/payload.exe"),
            ("subdir", "audio/voices/good_cat/nested/normal1.wav"),
            ("ads", "audio/voices/good_cat/normal1.wav:stream"),
            ("trailing_dot", "audio/voices/good_cat/normal1.wav."),
            ("trailing_space", "audio/voices/good_cat/normal1.wav "),
            ("reserved_con", "audio/voices/good_cat/CON.wav"),
            ("reserved_com1", "audio/voices/good_cat/com1.ogg"),
            ("backslash", "audio/voices/good_cat\\normal1.wav"),
        ];

        for (tag, bad_entry) in cases {
            let root = temp_dir(tag);
            let zip_path = root.join("bad.zip");
            write_test_zip(
                &zip_path,
                &[
                    ("audio/voices/good_cat.gon", b"voice {}"),
                    (bad_entry, b"RIFF"),
                ],
            );

            let err = install_when_stopped(&zip_path, &root).unwrap_err();
            assert!(
                err.contains("Unsafe audio path"),
                "case {tag}: unexpected error: {err}"
            );
            assert_no_staging_leftovers(&root);
            fs::remove_dir_all(&root).ok();
        }
    }

    #[test]
    fn install_pack_rejects_reserved_folder_name() {
        let root = temp_dir("reserved-folder");
        let zip_path = root.join("con.zip");
        write_test_zip(
            &zip_path,
            &[
                ("audio/voices/CON.gon", b"voice {}"),
                ("audio/voices/CON/normal1.wav", b"RIFF"),
            ],
        );

        let err = install_when_stopped(&zip_path, &root).unwrap_err();
        assert!(
            err.contains("Invalid pack folder name"),
            "unexpected error: {err}"
        );
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn install_pack_rejects_too_many_entries() {
        let root = temp_dir("too-many");
        let zip_path = root.join("many.zip");
        let file = fs::File::create(&zip_path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        for i in 0..=MAX_ZIP_ENTRIES {
            writer
                .start_file(
                    format!("audio/voices/cat/clip{i}.wav"),
                    SimpleFileOptions::default(),
                )
                .unwrap();
            writer.write_all(b"R").unwrap();
        }
        writer.finish().unwrap();

        let err = install_when_stopped(&zip_path, &root).unwrap_err();
        assert!(err.contains("too many entries"), "unexpected error: {err}");
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn install_pack_rejects_oversized_metadata_json() {
        let root = temp_dir("big-meta");
        let zip_path = root.join("bigmeta.zip");
        let big_meta = vec![b' '; (MAX_METADATA_BYTES as usize) + 1];
        write_test_zip(
            &zip_path,
            &[
                ("metadata_big.json", &big_meta),
                ("audio/voices/big.gon", b"voice {}"),
            ],
        );

        let err = install_when_stopped(&zip_path, &root).unwrap_err();
        assert!(
            err.contains("exceeds maximum allowed size"),
            "unexpected error: {err}"
        );
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn install_pack_rejects_oversized_single_entry() {
        let root = temp_dir("big-entry");
        let zip_path = root.join("bigentry.zip");
        let file = fs::File::create(&zip_path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let opts = SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated)
            .compression_level(Some(1));
        writer.start_file("audio/voices/bomb.gon", opts).unwrap();
        writer.write_all(b"voice {}").unwrap();
        writer
            .start_file("audio/voices/bomb/normal1.wav", opts)
            .unwrap();
        let zeros = vec![0u8; 1024 * 1024];
        for _ in 0..21 {
            writer.write_all(&zeros).unwrap();
        }
        writer.finish().unwrap();

        let err = install_when_stopped(&zip_path, &root).unwrap_err();
        assert!(
            err.contains("exceeds maximum allowed size"),
            "unexpected error: {err}"
        );
        assert_no_staging_leftovers(&root);
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn install_pack_rejects_oversized_cumulative_archive() {
        let root = temp_dir("big-total");
        let zip_path = root.join("bigtotal.zip");
        let file = fs::File::create(&zip_path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let opts = SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated)
            .compression_level(Some(1));
        writer.start_file("audio/voices/bomb.gon", opts).unwrap();
        writer.write_all(b"voice {}").unwrap();
        let chunk = vec![0u8; 1024 * 1024];
        for idx in 0..11 {
            writer
                .start_file(format!("audio/voices/bomb/normal{idx}.wav"), opts)
                .unwrap();
            for _ in 0..19 {
                writer.write_all(&chunk).unwrap();
            }
        }
        writer.finish().unwrap();

        let err = install_when_stopped(&zip_path, &root).unwrap_err();
        assert!(
            err.contains("exceeds maximum uncompressed size"),
            "unexpected error: {err}"
        );
        assert_no_staging_leftovers(&root);
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn install_pack_rejects_symlink_entry() {
        let root = temp_dir("symlink-zip");
        let zip_path = root.join("symlink.zip");
        let file = fs::File::create(&zip_path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        writer
            .start_file("audio/voices/cat.gon", SimpleFileOptions::default())
            .unwrap();
        writer.write_all(b"voice {}").unwrap();
        writer
            .add_symlink(
                "audio/voices/cat/normal1.wav",
                "/etc/passwd",
                SimpleFileOptions::default(),
            )
            .unwrap();
        writer.finish().unwrap();

        let err = install_when_stopped(&zip_path, &root).unwrap_err();
        assert!(err.contains("symlink"), "unexpected error: {err}");
        assert_no_staging_leftovers(&root);
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn uninstall_pack_rejects_traversal_folder_name() {
        let root = temp_dir("uninstall-traversal");
        let sibling = root.join("MewVoice").join("audio").join("other");
        fs::create_dir_all(&sibling).unwrap();

        let err = uninstall_when_stopped(&root, "../other").unwrap_err();
        assert!(
            err.contains("Invalid pack folder name"),
            "unexpected error: {err}"
        );
        assert!(sibling.exists());

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn install_and_uninstall_reject_when_mewgenics_is_running() {
        let root = temp_dir("game-running-guard");
        let zip_path = root.join("pack.zip");
        write_test_zip(
            &zip_path,
            &[
                ("audio/voices/live_cat.gon", b"voice {}"),
                ("audio/voices/live_cat/normal1.wav", b"RIFF"),
            ],
        );

        let install_err = with_game_running_override(true, || {
            install_pack(
                zip_path.to_string_lossy().to_string(),
                root.to_string_lossy().to_string(),
            )
        })
        .unwrap_err();
        assert_eq!(install_err, GAME_RUNNING_ERROR);
        assert!(!root.join("MewVoice/audio/voices/live_cat.gon").exists());

        // Install while game is stopped, then verify uninstall is blocked while game is running
        install_when_stopped(&zip_path, &root).unwrap();
        assert!(root.join("MewVoice/audio/voices/live_cat.gon").exists());

        let uninstall_err = with_game_running_override(true, || {
            uninstall_pack(root.to_string_lossy().to_string(), "live_cat".to_string())
        })
        .unwrap_err();
        assert_eq!(uninstall_err, GAME_RUNNING_ERROR);
        assert!(root.join("MewVoice/audio/voices/live_cat.gon").exists());
        assert!(root
            .join("MewVoice/audio/voices/live_cat/normal1.wav")
            .exists());

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn install_and_uninstall_pack_round_trip_and_reinstall() {
        let root = temp_dir("roundtrip");
        let zip_path = root.join("pack.zip");
        let metadata = serde_json::json!({
            "name": "Test Cat",
            "author": "Tester",
            "gender": "female",
            "description": "Round-trip pack",
            "pack_name": "custom_test_cat_12345678",
            "clip_counts": { "Normal": 2 },
            "tool_version": "0.4.0"
        })
        .to_string();

        write_test_zip(
            &zip_path,
            &[
                ("description.json", b"unused"),
                ("metadata_custom_test_cat_12345678.json", metadata.as_bytes()),
                ("audio/voices/custom_test_cat_12345678.gon", b"voice { v1 }"),
                ("audio/voices/custom_test_cat_12345678/normal1.wav", b"RIFF1"),
                ("audio/voices/custom_test_cat_12345678/NORMAL2.OGG", b"OGG1"),
            ],
        );

        let installed_json = install_when_stopped(&zip_path, &root).unwrap();
        let installed: serde_json::Value = serde_json::from_str(&installed_json).unwrap();
        assert_eq!(installed["id"], "custom_test_cat_12345678");
        assert!(root
            .join("MewVoice/audio/voices/custom_test_cat_12345678/normal1.wav")
            .exists());
        assert!(root
            .join("MewVoice/audio/voices/custom_test_cat_12345678/NORMAL2.OGG")
            .exists());
        assert!(root
            .join("MewVoice/audio/voices/custom_test_cat_12345678.gon")
            .exists());
        assert!(root.join("MewVoice/modinfo.gon").exists());
        assert!(root
            .join("MewVoice/metadata_custom_test_cat_12345678.json")
            .exists());
        assert_no_staging_leftovers(&root);

        // Rescan recovers display name, author, gender, and description from persisted metadata
        let scanned_json = crate::commands::scan::scan_installed_packs(
            root.to_string_lossy().to_string(),
        )
        .unwrap();
        let scanned: Vec<serde_json::Value> = serde_json::from_str(&scanned_json).unwrap();
        assert_eq!(scanned.len(), 1);
        assert_eq!(scanned[0]["name"], "Test Cat");
        assert_eq!(scanned[0]["author"], "Tester");
        assert_eq!(scanned[0]["gender"], "female");
        assert_eq!(scanned[0]["description"], "Round-trip pack");

        // Reinstall overwrites existing pack cleanly
        write_test_zip(
            &zip_path,
            &[
                ("metadata_custom_test_cat_12345678.json", metadata.as_bytes()),
                ("audio/voices/custom_test_cat_12345678.gon", b"voice { v2 }"),
                ("audio/voices/custom_test_cat_12345678/normal1.mp3", b"ID3"),
            ],
        );
        install_when_stopped(&zip_path, &root).unwrap();
        assert_eq!(
            fs::read_to_string(root.join("MewVoice/audio/voices/custom_test_cat_12345678.gon"))
                .unwrap(),
            "voice { v2 }"
        );
        assert!(root
            .join("MewVoice/audio/voices/custom_test_cat_12345678/normal1.mp3")
            .exists());
        assert!(!root
            .join("MewVoice/audio/voices/custom_test_cat_12345678/normal1.wav")
            .exists());
        assert_no_staging_leftovers(&root);

        uninstall_when_stopped(&root, "custom_test_cat_12345678").unwrap();
        assert!(!root
            .join("MewVoice/audio/voices/custom_test_cat_12345678")
            .exists());
        assert!(!root
            .join("MewVoice/audio/voices/custom_test_cat_12345678.gon")
            .exists());
        assert!(!root
            .join("MewVoice/metadata_custom_test_cat_12345678.json")
            .exists());

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn external_zip_without_lufs_metadata_runs_pack_doctor_and_persists_warnings() {
        let root = temp_dir("external-pack-doctor");
        let zip_path = root.join("external_hot.zip");

        // Build a hard-clipped, loud 16-bit mono 44.1 kHz WAV (0.5s)
        let num_samples = 22_050usize;
        let data_bytes = (num_samples * 2) as u32;
        let mut hot_wav = Vec::with_capacity(44 + data_bytes as usize);
        hot_wav.extend_from_slice(b"RIFF");
        hot_wav.extend_from_slice(&(36 + data_bytes).to_le_bytes());
        hot_wav.extend_from_slice(b"WAVE");
        hot_wav.extend_from_slice(b"fmt ");
        hot_wav.extend_from_slice(&16u32.to_le_bytes());
        hot_wav.extend_from_slice(&1u16.to_le_bytes());
        hot_wav.extend_from_slice(&1u16.to_le_bytes());
        hot_wav.extend_from_slice(&44_100u32.to_le_bytes());
        hot_wav.extend_from_slice(&88_200u32.to_le_bytes());
        hot_wav.extend_from_slice(&2u16.to_le_bytes());
        hot_wav.extend_from_slice(&16u16.to_le_bytes());
        hot_wav.extend_from_slice(b"data");
        hot_wav.extend_from_slice(&data_bytes.to_le_bytes());
        for i in 0..num_samples {
            let s = if (i / 22) % 2 == 0 { 32767i16 } else { -32767i16 };
            hot_wav.extend_from_slice(&s.to_le_bytes());
        }

        // External ZIP has NO metadata_*.json (no tool_version / LUFS metadata)
        write_test_zip(
            &zip_path,
            &[
                ("audio/voices/third_party_cat.gon", b"voice {}"),
                ("audio/voices/third_party_cat/normal1.wav", &hot_wav),
            ],
        );

        let installed_json = install_when_stopped(&zip_path, &root).unwrap();
        let installed: serde_json::Value = serde_json::from_str(&installed_json).unwrap();
        let warnings = installed["packDoctorWarnings"]
            .as_array()
            .expect("expected packDoctorWarnings on external hot ZIP");
        assert!(warnings
            .iter()
            .any(|w| w.as_str().unwrap_or("").contains("Peak clipping")));
        assert!(warnings
            .iter()
            .any(|w| w.as_str().unwrap_or("").contains("louder than MewVoice")));

        // Persisted warnings survive rescan
        let scanned_json = crate::commands::scan::scan_installed_packs(
            root.to_string_lossy().to_string(),
        )
        .unwrap();
        let scanned: Vec<serde_json::Value> = serde_json::from_str(&scanned_json).unwrap();
        assert_eq!(scanned.len(), 1);
        assert!(scanned[0]["packDoctorWarnings"].as_array().unwrap().len() >= 2);

        fs::remove_dir_all(&root).ok();
    }
}
