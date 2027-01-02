use crate::commands::process::{ensure_game_not_running, format_fs_error};
use crate::commands::security::{
    atomic_write_new_temp, ensure_real_dir, validate_mod_root, validate_safe_folder_name,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::io::ErrorKind;
use std::path::Path;

pub const EMOTE_MANIFEST_SCHEMA: &str = "mewvoice.emotes.v1";
pub const DEFAULT_EMOTE_COOLDOWN_MS: u32 = 1500;
const SUPPORTED_AUDIO_EXTS: &[&str] = &[".wav", ".ogg", ".mp3"];

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmotePackInput {
    pub id: String,
    pub name: String,
    pub gender: String,
    pub frequency: u32,
}

#[derive(Debug, Clone, Serialize)]
struct EmoteDefinition {
    action: &'static str,
    fallback: &'static str,
    label: &'static str,
    aliases: &'static [&'static str],
}

#[derive(Debug, Clone, Serialize)]
struct EmotePackEntry {
    id: String,
    name: String,
    gender: String,
    weight: u32,
    gon: String,
    audio_dir: String,
    clips: BTreeMap<String, Vec<String>>,
}

#[derive(Debug, Clone, Serialize)]
struct EmoteManifest {
    schema: &'static str,
    generated_by: &'static str,
    tool_version: &'static str,
    enabled: bool,
    cooldown_ms: u32,
    emotes: BTreeMap<&'static str, EmoteDefinition>,
    packs: Vec<EmotePackEntry>,
}

fn canonical_emote_definitions() -> BTreeMap<&'static str, EmoteDefinition> {
    let mut map = BTreeMap::new();
    map.insert(
        "meow",
        EmoteDefinition {
            action: "Normal",
            fallback: "Normal",
            label: "Meow",
            aliases: &[],
        },
    );
    map.insert(
        "purr",
        EmoteDefinition {
            action: "Purr",
            fallback: "Normal",
            label: "Purr",
            aliases: &[],
        },
    );
    map.insert(
        "hiss",
        EmoteDefinition {
            action: "Hiss",
            fallback: "Normal",
            label: "Hiss",
            aliases: &[],
        },
    );
    map.insert(
        "happy",
        EmoteDefinition {
            action: "Happy",
            fallback: "Normal",
            label: "Happy",
            aliases: &[],
        },
    );
    map.insert(
        "angry",
        EmoteDefinition {
            action: "Angry",
            fallback: "Normal",
            label: "Angry",
            aliases: &[],
        },
    );
    map.insert(
        "sad",
        EmoteDefinition {
            action: "Sad",
            fallback: "Normal",
            label: "Sad",
            aliases: &[],
        },
    );
    map.insert(
        "hit",
        EmoteDefinition {
            action: "Hit",
            fallback: "Normal",
            label: "Ouch",
            aliases: &["ouch"],
        },
    );
    map.insert(
        "sing",
        EmoteDefinition {
            action: "Sing",
            fallback: "Normal",
            label: "Sing",
            aliases: &[],
        },
    );
    map.insert(
        "rip",
        EmoteDefinition {
            action: "Death",
            fallback: "Normal",
            label: "RIP",
            aliases: &["death"],
        },
    );
    map
}

fn collect_pack_clips(audio_dir: &Path) -> BTreeMap<String, Vec<String>> {
    const ACTIONS: &[(&str, &str)] = &[
        ("normal", "Normal"),
        ("hit", "Hit"),
        ("angry", "Angry"),
        ("happy", "Happy"),
        ("death", "Death"),
        ("sad", "Sad"),
        ("hiss", "Hiss"),
        ("purr", "Purr"),
        ("sing", "Sing"),
    ];

    let mut grouped: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let Ok(entries) = fs::read_dir(audio_dir) else {
        return grouped;
    };

    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        let lower = name.to_ascii_lowercase();
        if !SUPPORTED_AUDIO_EXTS.iter().any(|ext| lower.ends_with(ext)) {
            continue;
        }
        for &(prefix, canonical) in ACTIONS {
            if lower.starts_with(prefix) {
                grouped
                    .entry(canonical.to_string())
                    .or_default()
                    .push(name);
                break;
            }
        }
    }

    for list in grouped.values_mut() {
        list.sort();
    }
    grouped
}

/// Remove `<mod_root>/MewVoice/emotes.json` if present (with symlink/containment checks).
pub(crate) fn remove_emote_manifest_if_present(
    mewvoice_dir: &Path,
    canonical_mewvoice: &Path,
) -> Result<bool, String> {
    let manifest_path = mewvoice_dir.join("emotes.json");
    match fs::symlink_metadata(&manifest_path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.is_file() {
                return Err("Refusing to remove unsafe emote manifest file".to_string());
            }
            let canonical_manifest = fs::canonicalize(&manifest_path)
                .map_err(|e| format!("Failed to resolve emote manifest file: {e}"))?;
            if !canonical_manifest.starts_with(canonical_mewvoice) {
                return Err("Emote manifest escapes MewVoice directory".to_string());
            }
            fs::remove_file(&manifest_path)
                .map_err(|e| format_fs_error("Failed to remove emote manifest", &e))?;
            Ok(true)
        }
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(false),
        Err(e) => Err(format!("Failed to inspect emote manifest: {e}")),
    }
}

/// Atomically write or remove `<mod_root>/MewVoice/emotes.json` (`mewvoice.emotes.v1`)
/// so optional companion chat/emote mods (such as multiplayer Room Chat) can trigger
/// safe, pure-data MewVoice meow emotes without requiring any Lua/DLL inside packs.
///
/// Returns `"written"` or `"disabled"`.
#[tauri::command]
pub fn write_emote_manifest(
    mod_root: String,
    enabled: bool,
    packs: Vec<EmotePackInput>,
) -> Result<String, String> {
    ensure_game_not_running()?;
    let root = validate_mod_root(&mod_root)?;
    let canonical_root = fs::canonicalize(&root)
        .map_err(|e| format!("Failed to resolve mod root directory: {e}"))?;

    if !enabled {
        let mewvoice_dir = root.join("MewVoice");
        match fs::symlink_metadata(&mewvoice_dir) {
            Ok(meta) if !meta.file_type().is_symlink() && meta.is_dir() => {
                let canonical_mewvoice = fs::canonicalize(&mewvoice_dir)
                    .map_err(|e| format!("Failed to resolve MewVoice directory: {e}"))?;
                if !canonical_mewvoice.starts_with(&canonical_root) {
                    return Err("MewVoice directory escapes mod root".to_string());
                }
                remove_emote_manifest_if_present(&mewvoice_dir, &canonical_mewvoice)?;
            }
            Ok(meta) if meta.file_type().is_symlink() => {
                return Err("Refusing to traverse symlinked MewVoice directory".to_string());
            }
            _ => {}
        }
        return Ok("disabled".to_string());
    }

    let mewvoice_dir = ensure_real_dir(&root, "MewVoice")?;
    let canonical_mewvoice = fs::canonicalize(&mewvoice_dir)
        .map_err(|e| format!("Failed to resolve MewVoice directory: {e}"))?;
    if !canonical_mewvoice.starts_with(&canonical_root) {
        return Err("MewVoice directory escapes mod root".to_string());
    }

    let voices_dir = mewvoice_dir.join("audio").join("voices");
    let canonical_voices = fs::symlink_metadata(&voices_dir)
        .ok()
        .filter(|m| !m.file_type().is_symlink() && m.is_dir())
        .and_then(|_| fs::canonicalize(&voices_dir).ok())
        .filter(|c| c.starts_with(&canonical_mewvoice));

    let mut sorted_packs = packs;
    sorted_packs.sort_by(|a, b| a.id.cmp(&b.id));

    let mut entries = Vec::new();
    for pack in sorted_packs {
        if pack.frequency == 0 {
            continue;
        }
        validate_safe_folder_name(&pack.id)?;
        let clips = if let Some(ref c_voices) = canonical_voices {
            let audio_dir = voices_dir.join(&pack.id);
            match fs::symlink_metadata(&audio_dir) {
                Ok(m) if !m.file_type().is_symlink() && m.is_dir() => {
                    match fs::canonicalize(&audio_dir) {
                        Ok(c_audio) if c_audio.starts_with(c_voices) => {
                            collect_pack_clips(&c_audio)
                        }
                        _ => BTreeMap::new(),
                    }
                }
                _ => BTreeMap::new(),
            }
        } else {
            BTreeMap::new()
        };

        let gender = if pack.gender.eq_ignore_ascii_case("female") {
            "female".to_string()
        } else {
            "male".to_string()
        };
        let display_name = if pack.name.trim().is_empty() {
            pack.id.clone()
        } else {
            pack.name.trim().to_string()
        };

        entries.push(EmotePackEntry {
            gon: format!("audio/voices/{}.gon", pack.id),
            audio_dir: format!("audio/voices/{}", pack.id),
            id: pack.id,
            name: display_name,
            gender,
            weight: pack.frequency,
            clips,
        });
    }

    let manifest = EmoteManifest {
        schema: EMOTE_MANIFEST_SCHEMA,
        generated_by: "mewvoice-desktop",
        tool_version: env!("CARGO_PKG_VERSION"),
        enabled: true,
        cooldown_ms: DEFAULT_EMOTE_COOLDOWN_MS,
        emotes: canonical_emote_definitions(),
        packs: entries,
    };

    let json_bytes = serde_json::to_vec_pretty(&manifest)
        .map_err(|e| format!("Failed to serialize emote manifest: {e}"))?;
    let dest = mewvoice_dir.join("emotes.json");
    atomic_write_new_temp(&mewvoice_dir, &dest, &json_bytes)?;

    log::info!("Wrote emote manifest to {}", dest.display());
    Ok("written".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::process::{with_game_running_override, GAME_RUNNING_ERROR};
    use std::path::PathBuf;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "mewvoice-emotes-test-{tag}-{}-{}",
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
    fn write_emote_manifest_emits_schema_and_clips_and_removes_when_disabled() {
        with_game_running_override(false, || {
            let root = temp_dir("write");
            let pack_dir = root.join("MewVoice/audio/voices/custom_cat_1");
            fs::create_dir_all(&pack_dir).unwrap();
            fs::write(pack_dir.join("normal2.wav"), b"RIFF").unwrap();
            fs::write(pack_dir.join("normal1.wav"), b"RIFF").unwrap();
            fs::write(pack_dir.join("purr1.wav"), b"RIFF").unwrap();
            fs::write(pack_dir.join("ignore.txt"), b"txt").unwrap();

            let res = write_emote_manifest(
                root.to_string_lossy().to_string(),
                true,
                vec![
                    EmotePackInput {
                        id: "custom_cat_1".to_string(),
                        name: "Cool Cat".to_string(),
                        gender: "female".to_string(),
                        frequency: 3,
                    },
                    EmotePackInput {
                        id: "muted_cat".to_string(),
                        name: "Muted".to_string(),
                        gender: "male".to_string(),
                        frequency: 0,
                    },
                ],
            )
            .unwrap();
            assert_eq!(res, "written");

            let manifest_path = root.join("MewVoice/emotes.json");
            let parsed: serde_json::Value =
                serde_json::from_str(&fs::read_to_string(&manifest_path).unwrap()).unwrap();
            assert_eq!(parsed["schema"], EMOTE_MANIFEST_SCHEMA);
            assert_eq!(parsed["enabled"], true);
            assert_eq!(parsed["cooldown_ms"], DEFAULT_EMOTE_COOLDOWN_MS);
            assert_eq!(parsed["emotes"]["meow"]["action"], "Normal");
            assert_eq!(parsed["emotes"]["purr"]["action"], "Purr");
            assert_eq!(parsed["emotes"]["rip"]["action"], "Death");
            assert_eq!(parsed["packs"].as_array().unwrap().len(), 1);
            assert_eq!(parsed["packs"][0]["id"], "custom_cat_1");
            assert_eq!(parsed["packs"][0]["weight"], 3);
            assert_eq!(
                parsed["packs"][0]["clips"]["Normal"],
                serde_json::json!(["normal1.wav", "normal2.wav"])
            );
            assert_eq!(
                parsed["packs"][0]["clips"]["Purr"],
                serde_json::json!(["purr1.wav"])
            );

            // Disabling removes emotes.json cleanly
            let disabled =
                write_emote_manifest(root.to_string_lossy().to_string(), false, vec![]).unwrap();
            assert_eq!(disabled, "disabled");
            assert!(!manifest_path.exists());

            fs::remove_dir_all(&root).ok();
        });
    }

    #[test]
    fn write_emote_manifest_rejects_bad_pack_ids_and_running_game() {
        let root = temp_dir("guards");
        let err = with_game_running_override(true, || {
            write_emote_manifest(root.to_string_lossy().to_string(), true, vec![])
        })
        .unwrap_err();
        assert_eq!(err, GAME_RUNNING_ERROR);

        let bad_id = with_game_running_override(false, || {
            write_emote_manifest(
                root.to_string_lossy().to_string(),
                true,
                vec![EmotePackInput {
                    id: "../evil".to_string(),
                    name: "Evil".to_string(),
                    gender: "male".to_string(),
                    frequency: 1,
                }],
            )
        })
        .unwrap_err();
        assert!(bad_id.contains("Invalid pack folder name"));

        fs::remove_dir_all(&root).ok();
    }
}
