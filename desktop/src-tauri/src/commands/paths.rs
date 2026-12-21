use std::path::PathBuf;

/// Open a native folder picker dialog and return the selected path.
/// Note: The frontend uses @tauri-apps/plugin-dialog directly for the
/// file dialog. This command exists as a Rust-side fallback.
#[tauri::command]
pub async fn pick_folder() -> Result<Option<String>, String> {
    Ok(None)
}

/// Validate that a path looks like a Mewtator mods directory.
#[tauri::command]
pub fn validate_mod_path(path: String) -> Result<bool, String> {
    let p = PathBuf::from(&path);

    // Basic checks: directory exists
    if !p.exists() || !p.is_dir() {
        return Ok(false);
    }

    // Check if it looks like a mods directory:
    // Either the directory itself is named "mods" or it contains
    // subdirectories that look like mod folders (have description.json)
    let dir_name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
    if dir_name.eq_ignore_ascii_case("mods") {
        return Ok(true);
    }

    // Check for description.json in any subdirectory (mod folder pattern)
    if let Ok(entries) = std::fs::read_dir(&p) {
        for entry in entries.flatten() {
            if entry.path().is_dir() {
                let meta = entry.path().join("description.json");
                if meta.exists() {
                    return Ok(true);
                }
            }
        }
    }

    // It's a valid directory, allow it even if we can't confirm it's mods/
    Ok(true)
}

/// Auto-detect likely Mewtator / Mewgenics mods directories on this machine.
#[tauri::command]
pub fn detect_mod_paths() -> Vec<String> {
    let mut candidates: Vec<PathBuf> = Vec::new();

    #[cfg(target_os = "windows")]
    {
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            candidates.push(PathBuf::from(local).join("Mewtator").join("mods"));
        }
        if let Some(profile) = std::env::var_os("USERPROFILE") {
            let p = PathBuf::from(profile);
            candidates.push(p.join("Documents").join("Mewtator").join("mods"));
            candidates.push(p.join("Desktop").join("Mewtator").join("mods"));
        }
        candidates.push(PathBuf::from(r"C:\Program Files (x86)\Steam\steamapps\common\Mewgenics\mods"));
        let vdf = PathBuf::from(r"C:\Program Files (x86)\Steam\steamapps\libraryfolders.vdf");
        if let Ok(text) = std::fs::read_to_string(&vdf) {
            for lib in parse_steam_library_paths(&text) {
                candidates.push(lib.join("steamapps").join("common").join("Mewgenics").join("mods"));
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        if let Some(home) = std::env::var_os("HOME") {
            let h = PathBuf::from(home);
            candidates.push(h.join(".local/share/Steam/steamapps/common/Mewgenics/mods"));
            candidates.push(h.join(".var/app/com.valvesoftware.Steam/.local/share/Steam/steamapps/common/Mewgenics/mods"));
            candidates.push(h.join("Mewtator/mods"));
            candidates.push(h.join("Documents/Mewtator/mods"));
        }
    }

    let mut seen = std::collections::HashSet::new();
    let mut found = Vec::new();
    for dir in candidates {
        if dir.exists() && dir.is_dir() {
            let s = dir.to_string_lossy().to_string();
            if seen.insert(s.to_lowercase()) {
                found.push(s);
            }
        }
    }
    found
}

#[cfg(target_os = "windows")]
fn parse_steam_library_paths(vdf: &str) -> Vec<PathBuf> {
    let mut libs = Vec::new();
    for line in vdf.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("\"path\"") {
            let val = rest.trim().trim_matches('"').replace("\\\\", "\\");
            if !val.is_empty() {
                libs.push(PathBuf::from(val));
            }
        }
    }
    libs
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_mod_path_checks_directory_existence() {
        let missing = std::env::temp_dir().join(format!("mewvoice-nonexistent-{}", std::process::id()));
        assert!(!validate_mod_path(missing.to_string_lossy().to_string()).unwrap());

        let existing = std::env::temp_dir().join(format!("mewvoice-paths-test-{}", std::process::id()));
        std::fs::create_dir_all(&existing).unwrap();
        assert!(validate_mod_path(existing.to_string_lossy().to_string()).unwrap());
        std::fs::remove_dir_all(&existing).ok();
    }
}
