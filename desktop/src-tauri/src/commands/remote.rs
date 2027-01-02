use crate::commands::security::{validate_mod_root, validate_pack_id};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::time::Duration;
use tauri::Emitter;

const REMOTE_API_BASE: &str = "https://mewvoice.com/api";
const ALLOWED_REMOTE_HOST: &str = "mewvoice.com";
const PROGRESS_EMIT_BYTES: u64 = 64 * 1024;
const MAX_LIST_RESPONSE_BYTES: usize = 5 * 1024 * 1024;
const MAX_DOWNLOAD_BYTES: u64 = 100 * 1024 * 1024;
const CONNECT_TIMEOUT_SECS: u64 = 15;
const READ_TIMEOUT_SECS: u64 = 30;
const LIST_TOTAL_TIMEOUT_SECS: u64 = 30;
const DOWNLOAD_TOTAL_TIMEOUT_SECS: u64 = 120;
const MAX_REDIRECTS: usize = 3;

struct TempFileGuard {
    path: PathBuf,
    file: Option<fs::File>,
}

impl TempFileGuard {
    fn create_new(path: PathBuf) -> Result<Self, String> {
        let file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .map_err(|e| format!("Failed to create temporary ZIP: {e}"))?;
        Ok(Self {
            path,
            file: Some(file),
        })
    }

    fn write_all(&mut self, bytes: &[u8]) -> Result<(), String> {
        let file = self
            .file
            .as_mut()
            .ok_or_else(|| "Temporary ZIP file handle already closed".to_string())?;
        file.write_all(bytes)
            .map_err(|e| format!("Failed to write temporary ZIP: {e}"))
    }

    fn flush_and_close(&mut self) -> Result<(), String> {
        if let Some(mut file) = self.file.take() {
            file.flush()
                .map_err(|e| format!("Failed to flush temporary ZIP: {e}"))?;
        }
        Ok(())
    }

    fn path(&self) -> &PathBuf {
        &self.path
    }
}

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        // Ensure file handle is closed before deleting (required on Windows).
        drop(self.file.take());
        let _ = fs::remove_file(&self.path);
    }
}

fn build_http_client(total_timeout: Duration) -> Result<reqwest::Client, String> {
    let redirect_policy = reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= MAX_REDIRECTS {
            return attempt.error("Too many redirects");
        }
        let url = attempt.url();
        let allowed_host = url
            .host_str()
            .map(|h| h.eq_ignore_ascii_case(ALLOWED_REMOTE_HOST))
            .unwrap_or(false);
        if url.scheme() != "https" || !allowed_host || url.port().is_some() {
            return attempt.error("Blocked redirect to untrusted origin");
        }
        attempt.follow()
    });

    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(CONNECT_TIMEOUT_SECS))
        .read_timeout(Duration::from_secs(READ_TIMEOUT_SECS))
        .timeout(total_timeout)
        .https_only(true)
        .redirect(redirect_policy)
        .build()
        .map_err(|e| format!("Failed to initialize HTTP client: {e}"))
}

fn build_download_url(pack_id: &str) -> Result<reqwest::Url, String> {
    let valid_pack_id = validate_pack_id(pack_id)?;
    let mut url = reqwest::Url::parse(REMOTE_API_BASE)
        .map_err(|e| format!("Invalid remote URL: {e}"))?;
    {
        let mut segments = url
            .path_segments_mut()
            .map_err(|_| "Invalid remote API base URL".to_string())?;
        segments.push("voicepacks");
        segments.push(valid_pack_id);
        segments.push("download-published");
    }
    Ok(url)
}

fn parse_sha256_header(value: Option<&str>) -> Result<String, String> {
    let raw = value
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Server response missing required SHA-256 integrity header".to_string())?;
    let normalized = raw.to_ascii_lowercase();
    if normalized.len() != 64
        || !normalized
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
    {
        return Err("Server response contained an invalid SHA-256 integrity header".to_string());
    }
    Ok(normalized)
}

fn normalize_remote_sort(sort: &str) -> &'static str {
    match sort {
        "top" => "top",
        "downloads" => "downloads",
        _ => "newest",
    }
}

fn normalize_remote_order(order: Option<&str>) -> &'static str {
    match order {
        Some("asc") => "asc",
        _ => "desc",
    }
}

#[tauri::command]
pub async fn list_remote_packs(
    sort: String,
    order: Option<String>,
    q: String,
    gender: String,
    offset: u32,
    limit: u32,
    cursor: Option<String>,
) -> Result<String, String> {
    let normalized_sort = normalize_remote_sort(&sort);
    let normalized_order = normalize_remote_order(order.as_deref());
    let normalized_gender = match gender.as_str() {
        "male" => "male",
        "female" => "female",
        _ => "all",
    };
    let clamped_limit = limit.clamp(1, 100);
    let clamped_q = q.trim().chars().take(100).collect::<String>();

    let mut url = reqwest::Url::parse(REMOTE_API_BASE)
        .map_err(|e| format!("Invalid remote URL: {e}"))?;
    {
        let mut segments = url
            .path_segments_mut()
            .map_err(|_| "Invalid remote API base URL".to_string())?;
        segments.push("voicepacks");
    }
    {
        let mut query = url.query_pairs_mut();
        if let Some(c) = cursor.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            query.append_pair("cursor", c);
        } else {
            query.append_pair("offset", &offset.to_string());
        }
        query.append_pair("limit", &clamped_limit.to_string());
        query.append_pair("sort", normalized_sort);
        if normalized_order == "asc" {
            query.append_pair("order", "asc");
        }
        if !clamped_q.is_empty() {
            query.append_pair("q", &clamped_q);
        }
        if normalized_gender != "all" {
            query.append_pair("gender", normalized_gender);
        }
    }

    let client = build_http_client(Duration::from_secs(LIST_TOTAL_TIMEOUT_SECS))?;
    let mut response = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("Failed to load community library: {e}"))?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("Failed to load community library (HTTP {status})"));
    }

    if let Some(len) = response.content_length() {
        if len > MAX_LIST_RESPONSE_BYTES as u64 {
            return Err("Community library response exceeds maximum allowed size".to_string());
        }
    }

    let mut body_bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| format!("Failed to read community library response: {e}"))?
    {
        if body_bytes.len().saturating_add(chunk.len()) > MAX_LIST_RESPONSE_BYTES {
            return Err("Community library response exceeds maximum allowed size".to_string());
        }
        body_bytes.extend_from_slice(&chunk);
    }

    String::from_utf8(body_bytes)
        .map_err(|e| format!("Invalid UTF-8 in community library response: {e}"))
}

#[tauri::command]
pub async fn download_and_install_pack(
    app: tauri::AppHandle,
    pack_id: String,
    mod_root: String,
) -> Result<String, String> {
    crate::commands::process::ensure_game_not_running()?;
    let valid_pack_id = validate_pack_id(&pack_id)?;
    let _ = validate_mod_root(&mod_root)?;

    let url = build_download_url(valid_pack_id)?;
    let client = build_http_client(Duration::from_secs(DOWNLOAD_TOTAL_TIMEOUT_SECS))?;
    let mut response = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("Failed to download voice pack: {e}"))?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("Failed to download voice pack (HTTP {status})"));
    }

    // Fail closed: require a valid 64-hex SHA-256 header before writing any data.
    let expected_sha256 = parse_sha256_header(
        response
            .headers()
            .get("x-mewvoice-sha256")
            .and_then(|v| v.to_str().ok()),
    )?;

    let total = response.content_length();
    if let Some(len) = total {
        if len > MAX_DOWNLOAD_BYTES {
            return Err("Voice pack download exceeds maximum allowed size (100 MiB)".to_string());
        }
    }

    let temp_zip_path = std::env::temp_dir().join(format!("mewvoice_{}.zip", uuid::Uuid::new_v4()));
    let mut temp_guard = TempFileGuard::create_new(temp_zip_path)?;

    let mut hasher = Sha256::new();
    let mut downloaded: u64 = 0;
    let mut last_emitted: u64 = 0;

    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| format!("Failed to read downloaded pack data: {e}"))?
    {
        downloaded = downloaded
            .checked_add(chunk.len() as u64)
            .ok_or_else(|| "Voice pack download size overflow".to_string())?;
        if downloaded > MAX_DOWNLOAD_BYTES {
            return Err("Voice pack download exceeds maximum allowed size (100 MiB)".to_string());
        }

        temp_guard.write_all(&chunk)?;
        hasher.update(&chunk);

        if downloaded - last_emitted >= PROGRESS_EMIT_BYTES {
            last_emitted = downloaded;
            let percent = total
                .filter(|&t| t > 0)
                .map(|t| ((downloaded * 100) / t).min(100));
            let _ = app.emit(
                "pack-download-progress",
                serde_json::json!({
                    "packId": valid_pack_id,
                    "downloaded": downloaded,
                    "total": total,
                    "percent": percent,
                }),
            );
        }
    }

    let _ = app.emit(
        "pack-download-progress",
        serde_json::json!({
            "packId": valid_pack_id,
            "downloaded": downloaded,
            "total": total,
            "percent": 100,
        }),
    );

    temp_guard.flush_and_close()?;

    let computed_sha256 = hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();

    if computed_sha256 != expected_sha256 {
        return Err("Downloaded pack failed SHA-256 integrity check".to_string());
    }

    super::install::install_pack(temp_guard.path().to_string_lossy().to_string(), mod_root)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn build_download_url_builds_expected_path_and_rejects_bad_ids() {
        let url = build_download_url("pack_123-abc").unwrap();
        assert_eq!(
            url.as_str(),
            "https://mewvoice.com/api/voicepacks/pack_123-abc/download-published"
        );

        assert!(build_download_url("").is_err());
        assert!(build_download_url("../evil").is_err());
        assert!(build_download_url("pack/sub").is_err());
        assert!(build_download_url("pack?foo=bar").is_err());
        assert!(build_download_url(&"a".repeat(129)).is_err());
    }

    #[test]
    fn parse_sha256_header_fails_closed() {
        let valid_upper = "A".repeat(64);
        assert_eq!(parse_sha256_header(Some(&valid_upper)).unwrap(), "a".repeat(64));
        assert_eq!(
            parse_sha256_header(Some(&format!("  {}  ", "0123456789abcdef".repeat(4)))).unwrap(),
            "0123456789abcdef".repeat(4)
        );

        assert!(parse_sha256_header(None).is_err());
        assert!(parse_sha256_header(Some("")).is_err());
        assert!(parse_sha256_header(Some("   ")).is_err());
        assert!(parse_sha256_header(Some(&"a".repeat(63))).is_err());
        assert!(parse_sha256_header(Some(&"a".repeat(65))).is_err());
        assert!(parse_sha256_header(Some(&"g".repeat(64))).is_err());
    }

    #[test]
    fn temp_file_guard_creates_exclusively_and_cleans_up_on_drop() {
        let path = std::env::temp_dir().join(format!(
            "mewvoice-remote-guard-test-{}.zip",
            uuid::Uuid::new_v4()
        ));
        {
            let mut guard = TempFileGuard::create_new(path.clone()).unwrap();
            assert!(path.exists());
            // Second create_new on same path must fail
            assert!(TempFileGuard::create_new(path.clone()).is_err());
            guard.write_all(b"zip-bytes").unwrap();
            // Intentionally drop without calling flush_and_close to verify Windows-safe cleanup
        }
        assert!(!path.exists());
    }

    #[test]
    fn normalize_remote_sort_allows_known_values_and_defaults_to_newest() {
        assert_eq!(normalize_remote_sort("newest"), "newest");
        assert_eq!(normalize_remote_sort("top"), "top");
        assert_eq!(normalize_remote_sort("downloads"), "downloads");
        assert_eq!(normalize_remote_sort("popular"), "newest");
        assert_eq!(normalize_remote_sort(""), "newest");
    }

    #[test]
    fn normalize_remote_order_allows_asc_and_defaults_to_desc() {
        assert_eq!(normalize_remote_order(Some("asc")), "asc");
        assert_eq!(normalize_remote_order(Some("desc")), "desc");
        assert_eq!(normalize_remote_order(None), "desc");
        assert_eq!(normalize_remote_order(Some("random")), "desc");
    }

    #[test]
    fn build_http_client_succeeds() {
        assert!(build_http_client(Duration::from_secs(30)).is_ok());
    }
}
