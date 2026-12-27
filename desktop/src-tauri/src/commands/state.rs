use crate::commands::security::{atomic_write_new_temp, read_bounded};
use std::fs;
use std::io::ErrorKind;
use std::path::Path;
use tauri::Manager;

const MAX_STATE_BYTES: u64 = 5 * 1024 * 1024;
const DEFAULT_EMPTY_STATE: &str =
    r#"{"packs":[],"mewtatorModRoot":null,"autoSync":false,"lastPatchHash":null}"#;

fn load_state_from_dir(app_data: &Path) -> Result<String, String> {
    let state_path = app_data.join("state.json");

    match fs::symlink_metadata(&state_path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.is_file() {
                return Err("Refusing to load unsafe state file".to_string());
            }
        }
        Err(e) if e.kind() == ErrorKind::NotFound => {
            return Ok(DEFAULT_EMPTY_STATE.to_string());
        }
        Err(e) => return Err(format!("Failed to inspect state: {e}")),
    }

    let file =
        fs::File::open(&state_path).map_err(|e| format!("Failed to open state file: {e}"))?;
    let bytes = read_bounded(file, MAX_STATE_BYTES, "state file")?;
    String::from_utf8(bytes).map_err(|e| format!("Invalid UTF-8 in state file: {e}"))
}

fn save_state_to_dir(app_data: &Path, state: &str) -> Result<(), String> {
    if (state.len() as u64) > MAX_STATE_BYTES {
        return Err("State exceeds maximum allowed size (5 MiB)".to_string());
    }
    serde_json::from_str::<serde_json::Value>(state)
        .map_err(|e| format!("Invalid state JSON: {e}"))?;

    match fs::symlink_metadata(app_data) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.is_dir() {
                return Err("App data directory must be a non-symlink directory".to_string());
            }
        }
        Err(e) if e.kind() == ErrorKind::NotFound => {
            fs::create_dir_all(app_data)
                .map_err(|e| format!("Failed to create app data dir: {e}"))?;
        }
        Err(e) => return Err(format!("Failed to inspect app data dir: {e}")),
    }

    let state_path = app_data.join("state.json");
    atomic_write_new_temp(app_data, &state_path, state.as_bytes())
}

/// Load app state JSON from the Tauri app data directory.
/// Returns default empty state if no saved state exists.
#[tauri::command]
pub fn load_state(app: tauri::AppHandle) -> Result<String, String> {
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data dir: {e}"))?;

    load_state_from_dir(&app_data)
}

/// Save app state JSON to the Tauri app data directory.
#[tauri::command]
pub fn save_state(app: tauri::AppHandle, state: String) -> Result<(), String> {
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data dir: {e}"))?;

    save_state_to_dir(&app_data, &state)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "mewvoice-state-test-{tag}-{}-{}",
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
    fn state_round_trip_and_validation() {
        let dir = temp_dir("roundtrip");
        assert_eq!(load_state_from_dir(&dir).unwrap(), DEFAULT_EMPTY_STATE);

        assert!(save_state_to_dir(&dir, "not valid json{").is_err());

        let too_big = format!("\"{}\"", "a".repeat(MAX_STATE_BYTES as usize));
        assert!(save_state_to_dir(&dir, &too_big).is_err());

        let valid = r#"{"schemaVersion":2,"packs":[]}"#;
        save_state_to_dir(&dir, valid).unwrap();
        assert_eq!(load_state_from_dir(&dir).unwrap(), valid);

        // Oversized file on disk is rejected on load
        fs::write(dir.join("state.json"), vec![b' '; (MAX_STATE_BYTES as usize) + 1]).unwrap();
        assert!(load_state_from_dir(&dir).is_err());

        fs::remove_dir_all(&dir).ok();
    }
}
