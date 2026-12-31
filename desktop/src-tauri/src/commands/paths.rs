use crate::commands::security::validate_mod_root;
use std::path::PathBuf;

const MAX_VDF_BYTES: u64 = 512 * 1024;

/// Validate that a path looks like a Mewtator or Mewgenics v1.2+ mods directory.
#[tauri::command]
pub fn validate_mod_path(path: String) -> Result<bool, String> {
    let Ok(p) = validate_mod_root(&path) else {
        return Ok(false);
    };

    // Check if it looks like a mods directory:
    // Either the directory itself is named "mods" or it contains
    // subdirectories that look like mod folders (description.json or v1.2+ modinfo.gon)
    let dir_name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
    if dir_name.eq_ignore_ascii_case("mods") {
        return Ok(true);
    }

    if let Ok(entries) = std::fs::read_dir(&p) {
        for entry in entries.flatten() {
            if entry.path().is_dir() {
                if entry.path().join("description.json").exists()
                    || entry.path().join("modinfo.gon").exists()
                {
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
        if let Some(roaming) = std::env::var_os("APPDATA") {
            candidates.push(PathBuf::from(roaming).join("Mewtator").join("mods"));
        }
        if let Some(profile) = std::env::var_os("USERPROFILE") {
            let p = PathBuf::from(profile);
            candidates.push(p.join("Documents").join("Mewtator").join("mods"));
            candidates.push(p.join("Desktop").join("Mewtator").join("mods"));
        }
        candidates.push(PathBuf::from(
            r"C:\Program Files (x86)\Steam\steamapps\common\Mewgenics\mods",
        ));
        candidates.push(PathBuf::from(
            r"C:\Program Files\Steam\steamapps\common\Mewgenics\mods",
        ));
        for vdf in [
            PathBuf::from(r"C:\Program Files (x86)\Steam\steamapps\libraryfolders.vdf"),
            PathBuf::from(r"C:\Program Files\Steam\steamapps\libraryfolders.vdf"),
        ] {
            if let Some(text) = read_vdf_bounded(&vdf) {
                for lib in parse_steam_library_paths(&text) {
                    candidates.push(
                        lib.join("steamapps")
                            .join("common")
                            .join("Mewgenics")
                            .join("mods"),
                    );
                }
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        if let Some(home) = std::env::var_os("HOME") {
            let h = PathBuf::from(home);
            candidates.push(h.join(".local/share/Steam/steamapps/common/Mewgenics/mods"));
            candidates.push(h.join(".steam/steam/steamapps/common/Mewgenics/mods"));
            candidates.push(
                h.join(".var/app/com.valvesoftware.Steam/.local/share/Steam/steamapps/common/Mewgenics/mods"),
            );
            candidates.push(h.join("Mewtator/mods"));
            candidates.push(h.join("Documents/Mewtator/mods"));

            for vdf in [
                h.join(".local/share/Steam/steamapps/libraryfolders.vdf"),
                h.join(".steam/steam/steamapps/libraryfolders.vdf"),
                h.join(".var/app/com.valvesoftware.Steam/.local/share/Steam/steamapps/libraryfolders.vdf"),
            ] {
                if let Some(text) = read_vdf_bounded(&vdf) {
                    for lib in parse_posix_steam_library_paths(&text) {
                        candidates.push(
                            lib.join("steamapps")
                                .join("common")
                                .join("Mewgenics")
                                .join("mods"),
                        );
                    }
                }
            }
        }
    }

    let mut seen = std::collections::HashSet::new();
    let mut found = Vec::new();
    for dir in candidates {
        if let Ok(meta) = std::fs::symlink_metadata(&dir) {
            if !meta.file_type().is_symlink() && meta.is_dir() {
                let s = dir.to_string_lossy().to_string();
                if seen.insert(s.to_lowercase()) {
                    found.push(s);
                }
            }
        }
    }
    found
}

fn read_vdf_bounded(path: &std::path::Path) -> Option<String> {
    let meta = std::fs::symlink_metadata(path).ok()?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return None;
    }
    let file = std::fs::File::open(path).ok()?;
    let bytes = crate::commands::security::read_bounded(file, MAX_VDF_BYTES, "libraryfolders.vdf").ok()?;
    String::from_utf8(bytes).ok()
}

#[cfg(any(not(target_os = "windows"), test))]
fn is_safe_posix_library_path(val: &str) -> bool {
    if val.is_empty() || val.contains('\0') || !val.starts_with('/') || val.starts_with("//") {
        return false;
    }
    if val.contains('\\') {
        return false;
    }
    if val.split('/').any(|seg| seg == "..") {
        return false;
    }
    true
}

#[cfg(any(not(target_os = "windows"), test))]
fn parse_posix_steam_library_paths(vdf: &str) -> Vec<PathBuf> {
    let mut libs = Vec::new();
    for line in vdf.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("\"path\"") {
            let val = rest.trim().trim_matches('"');
            if is_safe_posix_library_path(val) {
                libs.push(PathBuf::from(val));
            }
        }
    }
    libs
}

#[cfg(any(target_os = "windows", test))]
fn is_safe_windows_drive_path(val: &str) -> bool {
    if val.is_empty() || val.contains('\0') {
        return false;
    }
    // Reject UNC paths (`\\server\share`, `//server/share`) and device paths (`\\?\`, `\\.\`)
    if val.starts_with(r"\\") || val.starts_with("//") {
        return false;
    }
    // Require an absolute local drive path: `<DriveLetter>:\...` or `<DriveLetter>:/...`
    let bytes = val.as_bytes();
    if bytes.len() < 3
        || !bytes[0].is_ascii_alphabetic()
        || bytes[1] != b':'
        || (bytes[2] != b'\\' && bytes[2] != b'/')
    {
        return false;
    }
    // Reject parent directory traversal segments (`..`)
    if val.split(['\\', '/']).any(|seg| seg == "..") {
        return false;
    }
    true
}

#[cfg(any(target_os = "windows", test))]
fn parse_steam_library_paths(vdf: &str) -> Vec<PathBuf> {
    let mut libs = Vec::new();
    for line in vdf.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("\"path\"") {
            let val = rest.trim().trim_matches('"').replace("\\\\", "\\");
            if is_safe_windows_drive_path(&val) {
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
        let missing =
            std::env::temp_dir().join(format!("mewvoice-nonexistent-{}", std::process::id()));
        assert!(!validate_mod_path(missing.to_string_lossy().to_string()).unwrap());

        let existing =
            std::env::temp_dir().join(format!("mewvoice-paths-test-{}", std::process::id()));
        std::fs::create_dir_all(&existing).unwrap();
        assert!(validate_mod_path(existing.to_string_lossy().to_string()).unwrap());
        std::fs::remove_dir_all(&existing).ok();
    }

    #[test]
    fn parse_steam_library_paths_rejects_unc_relative_and_traversal() {
        let vdf = r#"
"libraryfolders"
{
    "0"
    {
        "path"		"C:\\Program Files (x86)\\Steam"
    }
    "1"
    {
        "path"		"D:\\SteamLibrary"
    }
    "2"
    {
        "path"		"\\\\evil-host\\share"
    }
    "3"
    {
        "path"		"//evil-host/share"
    }
    "4"
    {
        "path"		"C:\\Steam\\..\\Windows"
    }
    "5"
    {
        "path"		"relative\\path"
    }
}
"#;
        let libs = parse_steam_library_paths(vdf);
        assert_eq!(
            libs,
            vec![
                PathBuf::from(r"C:\Program Files (x86)\Steam"),
                PathBuf::from(r"D:\SteamLibrary"),
            ]
        );
    }

    #[test]
    fn parse_posix_steam_library_paths_accepts_steam_deck_and_rejects_traversal() {
        let vdf = r#"
"libraryfolders"
{
    "0"
    {
        "path"		"/home/deck/.local/share/Steam"
    }
    "1"
    {
        "path"		"/run/media/mmcblk0p1"
    }
    "2"
    {
        "path"		"//network/share"
    }
    "3"
    {
        "path"		"/home/deck/../etc"
    }
    "4"
    {
        "path"		"relative/steam"
    }
}
"#;
        let libs = parse_posix_steam_library_paths(vdf);
        assert_eq!(
            libs,
            vec![
                PathBuf::from("/home/deck/.local/share/Steam"),
                PathBuf::from("/run/media/mmcblk0p1"),
            ]
        );
    }
}
