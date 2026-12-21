use std::fs;
use std::path::PathBuf;

/// Scan the Mewtator mod folder for installed voice packs.
///
/// Looks for .gon files in <mod_root>/MewVoice/audio/voices/ and treats
/// each as an installed voice pack. Tries to read metadata from nearby
/// metadata_<name>.json files.
///
/// Returns a JSON array of InstalledVoicePack objects.
#[tauri::command]
pub fn scan_installed_packs(mod_root: String) -> Result<String, String> {
    let voices_dir = PathBuf::from(&mod_root)
        .join("MewVoice")
        .join("audio")
        .join("voices");

    if !voices_dir.exists() {
        return Ok("[]".to_string());
    }

    let mut packs = Vec::new();

    // Backfill description.json / modinfo.gon for existing installs (Mewgenics 1.2+).
    crate::commands::catgen::ensure_mod_metadata(&PathBuf::from(&mod_root).join("MewVoice"))?;

    let entries = fs::read_dir(&voices_dir)
        .map_err(|e| format!("Failed to read voices directory: {e}"))?;

    for entry in entries.flatten() {
        let path = entry.path();

        // Look for .gon files (not directories)
        if path.is_file() && path.extension().map_or(false, |e| e == "gon") {
            let folder_name = path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_string();

            if folder_name.is_empty() {
                continue;
            }

            // Check if corresponding audio folder exists
            let audio_dir = voices_dir.join(&folder_name);
            if !audio_dir.exists() || !audio_dir.is_dir() {
                continue;
            }

            // Count WAV files per action
            let clip_counts = count_clips(&audio_dir);

            // Try to read metadata
            let mewvoice_dir = PathBuf::from(&mod_root).join("MewVoice");
            let (name, author, gender, description) =
                read_pack_metadata(&mewvoice_dir, &folder_name);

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

/// Read one preview clip (preferring normal*) from an installed pack as base64 JSON.
#[tauri::command]
pub fn read_pack_preview_clip(mod_root: String, folder_name: String) -> Result<String, String> {
    if folder_name.is_empty()
        || folder_name.contains("..")
        || folder_name.contains('/')
        || folder_name.contains('\\')
    {
        return Err("Invalid pack folder name".to_string());
    }

    let audio_dir = PathBuf::from(&mod_root)
        .join("MewVoice")
        .join("audio")
        .join("voices")
        .join(&folder_name);

    if !audio_dir.exists() || !audio_dir.is_dir() {
        return Err("Voice pack audio directory not found".to_string());
    }

    let mut files: Vec<(String, PathBuf)> = fs::read_dir(&audio_dir)
        .map_err(|e| format!("Failed to read audio directory: {e}"))?
        .flatten()
        .filter_map(|e| {
            let p = e.path();
            if !p.is_file() {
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
    let bytes = fs::read(clip_path).map_err(|e| format!("Failed to read clip: {e}"))?;
    use base64::Engine;
    let data_base64 = base64::engine::general_purpose::STANDARD.encode(bytes);

    Ok(serde_json::json!({
        "fileName": file_name,
        "mimeType": mime_for_audio(&file_name.to_lowercase()),
        "dataBase64": data_base64,
    })
    .to_string())
}

/// Count audio clips (.wav, .ogg, .mp3) in a voice pack directory, grouped by action prefix.
fn count_clips(audio_dir: &PathBuf) -> serde_json::Map<String, serde_json::Value> {
    let mut counts: serde_json::Map<String, serde_json::Value> = serde_json::Map::new();
    let actions = [
        "normal", "hit", "angry", "happy", "death", "sad", "hiss", "purr", "sing",
    ];

    if let Ok(entries) = fs::read_dir(audio_dir) {
        for entry in entries.flatten() {
            let name = entry
                .file_name()
                .to_string_lossy()
                .to_lowercase();

            if !is_supported_audio(&name) {
                continue;
            }

            for action in &actions {
                if name.starts_with(action) {
                    let key = capitalize(action);
                    let current = counts
                        .get(&key)
                        .and_then(|v| v.as_u64())
                        .unwrap_or(0);
                    counts.insert(key, serde_json::json!(current + 1));
                    break;
                }
            }
        }
    }

    counts
}

/// Try to read pack metadata from metadata_<name>.json
fn read_pack_metadata(
    mewvoice_dir: &PathBuf,
    folder_name: &str,
) -> (String, String, String, String) {
    let meta_path = mewvoice_dir.join(format!("metadata_{}.json", folder_name));

    if let Ok(content) = fs::read_to_string(&meta_path) {
        if let Ok(meta) = serde_json::from_str::<serde_json::Value>(&content) {
            let name = meta
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let author = meta
                .get("author")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let gender = meta
                .get("gender")
                .and_then(|v| v.as_str())
                .unwrap_or("male")
                .to_string();
            let description = meta
                .get("description")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            return (name, author, gender, description);
        }
    }

    (String::new(), String::new(), "male".to_string(), String::new())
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

    #[test]
    fn count_clips_supports_wav_ogg_and_mp3() {
        let dir = std::env::temp_dir().join(format!(
            "mewvoice-scan-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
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
}
