use crate::commands::security::{read_bounded, validate_mod_root, validate_safe_folder_name};
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

const MAX_PREVIEW_CLIP_BYTES: u64 = 10 * 1024 * 1024;
const MAX_METADATA_BYTES: u64 = 256 * 1024;

/// Verify that `MewVoice`, `MewVoice/audio`, and `MewVoice/audio/voices` exist as real non-symlink
/// directories under `root`, returning `Ok(Some((mewvoice_dir, voices_dir, canonical_voices)))`
/// or `Ok(None)` if any segment does not exist yet.
fn resolve_existing_voices_dir(
    root: &Path,
) -> Result<Option<(PathBuf, PathBuf, PathBuf)>, String> {
    let canonical_root = fs::canonicalize(root)
        .map_err(|e| format!("Failed to resolve mod root directory: {e}"))?;

    let mewvoice_dir = root.join("MewVoice");
    let audio_root = mewvoice_dir.join("audio");
    let voices_dir = audio_root.join("voices");

    for dir in [&mewvoice_dir, &audio_root, &voices_dir] {
        match fs::symlink_metadata(dir) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return Err("Refusing to scan symlinked mod directory".to_string());
                }
                if !meta.is_dir() {
                    return Ok(None);
                }
            }
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(format!("Failed to inspect mod directory: {e}")),
        }
    }

    let canonical_voices = fs::canonicalize(&voices_dir)
        .map_err(|e| format!("Failed to resolve voices directory: {e}"))?;
    if !canonical_voices.starts_with(&canonical_root) {
        return Err("Voices directory escapes mod root".to_string());
    }

    Ok(Some((mewvoice_dir, voices_dir, canonical_voices)))
}

/// Scan the Mewtator mod folder for installed voice packs.
///
/// Looks for .gon files in `<mod_root>/MewVoice/audio/voices/` and treats
/// each as an installed voice pack. Tries to read metadata from nearby
/// `metadata_<name>.json` files.
///
/// Returns a JSON array of InstalledVoicePack objects.
#[tauri::command]
pub fn scan_installed_packs(mod_root: String) -> Result<String, String> {
    let root = validate_mod_root(&mod_root)?;

    let Some((mewvoice_dir, voices_dir, canonical_voices)) = resolve_existing_voices_dir(&root)?
    else {
        return Ok("[]".to_string());
    };

    let mut packs = Vec::new();

    // Backfill description.json / modinfo.gon for existing installs (Mewgenics 1.2+).
    crate::commands::catgen::ensure_mod_metadata(&mewvoice_dir)?;

    let canonical_mewvoice = fs::canonicalize(&mewvoice_dir)
        .map_err(|e| format!("Failed to resolve MewVoice directory: {e}"))?;

    let entries = fs::read_dir(&voices_dir)
        .map_err(|e| format!("Failed to read voices directory: {e}"))?;

    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.is_file() {
            continue;
        }

        if path.extension().map_or(false, |e| e == "gon") {
            let folder_name = path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_string();

            if validate_safe_folder_name(&folder_name).is_err() {
                continue;
            }

            let audio_dir = voices_dir.join(&folder_name);
            let Ok(audio_meta) = fs::symlink_metadata(&audio_dir) else {
                continue;
            };
            if audio_meta.file_type().is_symlink() || !audio_meta.is_dir() {
                continue;
            }
            let Ok(canonical_audio) = fs::canonicalize(&audio_dir) else {
                continue;
            };
            if !canonical_audio.starts_with(&canonical_voices) {
                continue;
            }

            let clip_counts = count_clips(&audio_dir);

            let (name, author, gender, description) =
                read_pack_metadata(&mewvoice_dir, &canonical_mewvoice, &folder_name);

            let pack = serde_json::json!({
                "id": folder_name,
                "name": if name.is_empty() { folder_name.clone() } else { name },
                "folderName": folder_name,
                "gonFileName": format!("{}.gon", folder_name),
                "author": author,
                "gender": gender,
                "description": description,
                "isEnabled": true,
                "frequency": 1,
                "isBasePack": false,
                "installedAt": "",
                "clipCounts": clip_counts,
            });

            packs.push(pack);
        }
    }

    serde_json::to_string(&packs).map_err(|e| format!("Failed to serialize packs: {e}"))
}

const SUPPORTED_AUDIO_EXTS: &[&str] = &[".wav", ".ogg", ".mp3"];
const ACTION_PREFIXES: &[&str] = &[
    "normal", "hit", "angry", "happy", "death", "sad", "hiss", "purr", "sing",
];
const MAX_PACK_CLIP_ENTRIES: usize = 500;

fn is_supported_audio(name_lower: &str) -> bool {
    SUPPORTED_AUDIO_EXTS.iter().any(|ext| name_lower.ends_with(ext))
}

fn mime_for_audio(name_lower: &str) -> &'static str {
    if name_lower.ends_with(".ogg") {
        "audio/ogg"
    } else if name_lower.ends_with(".mp3") {
        "audio/mpeg"
    } else {
        "audio/wav"
    }
}

fn validate_safe_audio_filename(file_name: &str) -> Result<(), String> {
    if file_name.is_empty() || file_name.len() > 128 {
        return Err("Invalid audio clip filename".to_string());
    }
    if file_name.contains('/')
        || file_name.contains('\\')
        || file_name.contains(':')
        || file_name.contains("..")
        || file_name.starts_with('.')
        || file_name.ends_with('.')
        || file_name.ends_with(' ')
        || file_name.chars().any(|c| c.is_control())
    {
        return Err("Invalid audio clip filename".to_string());
    }
    let stem = Path::new(file_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    validate_safe_folder_name(stem)?;
    if !is_supported_audio(&file_name.to_lowercase()) {
        return Err("Unsupported audio clip file extension".to_string());
    }
    Ok(())
}

fn resolve_pack_audio_dir(
    mod_root: &str,
    folder_name: &str,
) -> Result<(PathBuf, PathBuf, PathBuf), String> {
    let root = validate_mod_root(mod_root)?;
    validate_safe_folder_name(folder_name)?;

    let Some((_, voices_dir, canonical_voices)) = resolve_existing_voices_dir(&root)? else {
        return Err("Voice pack audio directory not found".to_string());
    };

    let audio_dir = voices_dir.join(folder_name);
    let audio_meta = fs::symlink_metadata(&audio_dir)
        .map_err(|_| "Voice pack audio directory not found".to_string())?;
    if audio_meta.file_type().is_symlink() || !audio_meta.is_dir() {
        return Err("Voice pack audio directory not found".to_string());
    }

    let canonical_audio = fs::canonicalize(&audio_dir)
        .map_err(|_| "Voice pack audio directory not found".to_string())?;
    if !canonical_audio.starts_with(&canonical_voices) {
        return Err("Voice pack audio directory escapes voices directory".to_string());
    }

    Ok((audio_dir, canonical_audio, canonical_voices))
}

fn read_audio_clip_payload(
    clip_path: &Path,
    file_name: &str,
    canonical_audio: &Path,
    canonical_voices: &Path,
) -> Result<String, String> {
    let clip_meta = fs::symlink_metadata(clip_path)
        .map_err(|e| format!("Failed to inspect clip: {e}"))?;
    if clip_meta.file_type().is_symlink() || !clip_meta.is_file() {
        return Err("Refusing to read symlinked audio clip".to_string());
    }

    let canonical_clip = fs::canonicalize(clip_path)
        .map_err(|e| format!("Failed to resolve clip path: {e}"))?;
    if !canonical_clip.starts_with(canonical_voices)
        || !canonical_clip.starts_with(canonical_audio)
    {
        return Err("Audio clip path escapes voices directory".to_string());
    }

    let file =
        fs::File::open(&canonical_clip).map_err(|e| format!("Failed to open clip: {e}"))?;
    let bytes = read_bounded(file, MAX_PREVIEW_CLIP_BYTES, "preview clip")?;
    use base64::Engine;
    let data_base64 = base64::engine::general_purpose::STANDARD.encode(bytes);

    Ok(serde_json::json!({
        "fileName": file_name,
        "mimeType": mime_for_audio(&file_name.to_lowercase()),
        "dataBase64": data_base64,
    })
    .to_string())
}

/// Read one preview clip (preferring normal*) from an installed pack as base64 JSON.
#[tauri::command]
pub fn read_pack_preview_clip(mod_root: String, folder_name: String) -> Result<String, String> {
    let (audio_dir, canonical_audio, canonical_voices) =
        resolve_pack_audio_dir(&mod_root, &folder_name)?;

    let mut files: Vec<(String, PathBuf)> = fs::read_dir(&audio_dir)
        .map_err(|e| format!("Failed to read audio directory: {e}"))?
        .flatten()
        .take(MAX_PACK_CLIP_ENTRIES)
        .filter_map(|e| {
            let p = e.path();
            let meta = fs::symlink_metadata(&p).ok()?;
            if meta.file_type().is_symlink() || !meta.is_file() {
                return None;
            }
            let name = e.file_name().to_string_lossy().to_string();
            if is_supported_audio(&name.to_lowercase()) {
                Some((name, p))
            } else {
                None
            }
        })
        .collect();

    if files.is_empty() {
        return Err("No audio clips found in pack".to_string());
    }

    files.sort_by(|a, b| {
        let a_normal = a.0.to_lowercase().starts_with("normal");
        let b_normal = b.0.to_lowercase().starts_with("normal");
        b_normal.cmp(&a_normal).then_with(|| a.0.cmp(&b.0))
    });

    let (file_name, clip_path) = &files[0];
    read_audio_clip_payload(clip_path, file_name, &canonical_audio, &canonical_voices)
}

/// List all safe audio clip filenames in an installed pack, grouped by canonical action name.
#[tauri::command]
pub fn list_pack_clips(mod_root: String, folder_name: String) -> Result<String, String> {
    let (audio_dir, _, _) = resolve_pack_audio_dir(&mod_root, &folder_name)?;

    let mut grouped: std::collections::BTreeMap<String, Vec<String>> =
        std::collections::BTreeMap::new();
    for action in ACTION_PREFIXES {
        grouped.insert(capitalize(action), Vec::new());
    }

    let entries = fs::read_dir(&audio_dir)
        .map_err(|e| format!("Failed to read audio directory: {e}"))?;

    for entry in entries.flatten().take(MAX_PACK_CLIP_ENTRIES) {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if validate_safe_audio_filename(&name).is_err() {
            continue;
        }
        let lower = name.to_lowercase();
        for action in ACTION_PREFIXES {
            if lower.starts_with(action) {
                if let Some(bucket) = grouped.get_mut(&capitalize(action)) {
                    bucket.push(name);
                }
                break;
            }
        }
    }

    for list in grouped.values_mut() {
        list.sort();
    }

    serde_json::to_string(&grouped).map_err(|e| format!("Failed to serialize clip list: {e}"))
}

/// Read a specific named audio clip from an installed pack as base64 JSON.
#[tauri::command]
pub fn read_pack_clip(
    mod_root: String,
    folder_name: String,
    file_name: String,
) -> Result<String, String> {
    validate_safe_audio_filename(&file_name)?;
    let (audio_dir, canonical_audio, canonical_voices) =
        resolve_pack_audio_dir(&mod_root, &folder_name)?;
    let clip_path = audio_dir.join(&file_name);
    read_audio_clip_payload(&clip_path, &file_name, &canonical_audio, &canonical_voices)
}

/// Count audio clips (.wav, .ogg, .mp3) in a voice pack directory, grouped by action prefix.
fn count_clips(audio_dir: &Path) -> serde_json::Map<String, serde_json::Value> {
    let mut counts: serde_json::Map<String, serde_json::Value> = serde_json::Map::new();
    let actions = [
        "normal", "hit", "angry", "happy", "death", "sad", "hiss", "purr", "sing",
    ];

    if let Ok(entries) = fs::read_dir(audio_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            if meta.file_type().is_symlink() || !meta.is_file() {
                continue;
            }

            let name = entry.file_name().to_string_lossy().to_lowercase();
            if !is_supported_audio(&name) {
                continue;
            }

            for action in &actions {
                if name.starts_with(action) {
                    let key = capitalize(action);
                    let current = counts.get(&key).and_then(|v| v.as_u64()).unwrap_or(0);
                    counts.insert(key, serde_json::json!(current + 1));
                    break;
                }
            }
        }
    }

    counts
}

/// Try to read bounded pack metadata from `metadata_<name>.json` (skipping symlinks or oversized files).
fn read_pack_metadata(
    mewvoice_dir: &Path,
    canonical_mewvoice: &Path,
    folder_name: &str,
) -> (String, String, String, String) {
    let default_meta = (
        String::new(),
        String::new(),
        "male".to_string(),
        String::new(),
    );
    let meta_path = mewvoice_dir.join(format!("metadata_{}.json", folder_name));

    let Ok(meta) = fs::symlink_metadata(&meta_path) else {
        return default_meta;
    };
    if meta.file_type().is_symlink() || !meta.is_file() {
        return default_meta;
    }

    let Ok(canonical_meta) = fs::canonicalize(&meta_path) else {
        return default_meta;
    };
    if !canonical_meta.starts_with(canonical_mewvoice) {
        return default_meta;
    }

    let Ok(file) = fs::File::open(&canonical_meta) else {
        return default_meta;
    };
    let Ok(bytes) = read_bounded(file, MAX_METADATA_BYTES, "pack metadata JSON") else {
        return default_meta;
    };
    let Ok(content) = String::from_utf8(bytes) else {
        return default_meta;
    };

    if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&content) {
        let name = parsed
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let author = parsed
            .get("author")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let gender = parsed
            .get("gender")
            .and_then(|v| v.as_str())
            .unwrap_or("male")
            .to_string();
        let description = parsed
            .get("description")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        return (name, author, gender, description);
    }

    default_meta
}

fn capitalize(s: &str) -> String {
    let mut c = s.chars();
    match c.next() {
        None => String::new(),
        Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "mewvoice-scan-test-{tag}-{}-{}",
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
    fn count_clips_supports_wav_ogg_and_mp3() {
        let dir = temp_dir("clips");
        fs::write(dir.join("normal1.wav"), b"wav").unwrap();
        fs::write(dir.join("normal2.ogg"), b"ogg").unwrap();
        fs::write(dir.join("hit1.mp3"), b"mp3").unwrap();
        fs::write(dir.join("notes.txt"), b"ignore").unwrap();

        let counts = count_clips(&dir);
        assert_eq!(counts.get("Normal").and_then(|v| v.as_u64()), Some(2));
        assert_eq!(counts.get("Hit").and_then(|v| v.as_u64()), Some(1));
        assert_eq!(counts.len(), 2);

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn read_pack_preview_clip_validates_inputs_and_caps_size() {
        let root = temp_dir("preview");
        let voices = root.join("MewVoice/audio/voices");
        let pack_dir = voices.join("test_cat");
        fs::create_dir_all(&pack_dir).unwrap();
        fs::write(pack_dir.join("normal1.wav"), b"RIFFtest").unwrap();

        let ok = read_pack_preview_clip(
            root.to_string_lossy().to_string(),
            "test_cat".to_string(),
        )
        .unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&ok).unwrap();
        assert_eq!(parsed["fileName"], "normal1.wav");
        assert_eq!(parsed["mimeType"], "audio/wav");

        assert!(read_pack_preview_clip(
            root.to_string_lossy().to_string(),
            "../evil".to_string()
        )
        .is_err());
        assert!(read_pack_preview_clip(
            root.to_string_lossy().to_string(),
            "CON".to_string()
        )
        .is_err());

        // Oversized preview clip (> 10 MiB) must be rejected
        let big = vec![0u8; (MAX_PREVIEW_CLIP_BYTES as usize) + 1];
        fs::write(pack_dir.join("normal0.wav"), big).unwrap();
        assert!(read_pack_preview_clip(
            root.to_string_lossy().to_string(),
            "test_cat".to_string()
        )
        .is_err());

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn read_pack_metadata_skips_oversized_json() {
        let root = temp_dir("meta-cap");
        let mew = root.join("MewVoice");
        fs::create_dir_all(&mew).unwrap();
        let canon = fs::canonicalize(&mew).unwrap();

        let big = format!("{{\"name\":\"{}\"}}", "x".repeat(MAX_METADATA_BYTES as usize));
        fs::write(mew.join("metadata_big.json"), big).unwrap();
        let (name, _, _, _) = read_pack_metadata(&mew, &canon, "big");
        assert!(name.is_empty());

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn list_and_read_pack_clips_validates_filenames_and_groups_actions() {
        let root = temp_dir("list-read-clips");
        let pack_dir = root.join("MewVoice/audio/voices/singer_cat");
        fs::create_dir_all(&pack_dir).unwrap();
        fs::write(pack_dir.join("normal2.wav"), b"RIFFn2").unwrap();
        fs::write(pack_dir.join("normal1.wav"), b"RIFFn1").unwrap();
        fs::write(pack_dir.join("sing1.ogg"), b"OggSs1").unwrap();
        fs::write(pack_dir.join("notes.txt"), b"ignore").unwrap();

        let listed_json = list_pack_clips(
            root.to_string_lossy().to_string(),
            "singer_cat".to_string(),
        )
        .unwrap();
        let listed: serde_json::Value = serde_json::from_str(&listed_json).unwrap();
        assert_eq!(
            listed["Normal"],
            serde_json::json!(["normal1.wav", "normal2.wav"])
        );
        assert_eq!(listed["Sing"], serde_json::json!(["sing1.ogg"]));
        assert_eq!(listed["Hit"], serde_json::json!([]));

        let clip_json = read_pack_clip(
            root.to_string_lossy().to_string(),
            "singer_cat".to_string(),
            "sing1.ogg".to_string(),
        )
        .unwrap();
        let clip: serde_json::Value = serde_json::from_str(&clip_json).unwrap();
        assert_eq!(clip["fileName"], "sing1.ogg");
        assert_eq!(clip["mimeType"], "audio/ogg");

        // Reject traversal, alternate data streams, reserved names, and non-audio files
        for bad in [
            "../evil.wav",
            "sub/normal1.wav",
            "normal1.wav:ads",
            "CON.wav",
            "notes.txt",
            "",
        ] {
            assert!(
                read_pack_clip(
                    root.to_string_lossy().to_string(),
                    "singer_cat".to_string(),
                    bad.to_string()
                )
                .is_err(),
                "expected error for bad clip name '{bad}'"
            );
        }

        fs::remove_dir_all(&root).ok();
    }
}
