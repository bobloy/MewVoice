use sha2::{Digest, Sha256};
use std::fs;
use std::io::Write;
use tauri::Emitter;

const REMOTE_API_BASE: &str = "https://mewvoice.com/api";
const PROGRESS_EMIT_BYTES: u64 = 64 * 1024;

#[tauri::command]
pub async fn list_remote_packs(
    sort: String,
    q: String,
    gender: String,
    offset: u32,
    limit: u32,
    cursor: Option<String>,
) -> Result<String, String> {
    let normalized_sort = if sort == "top" { "top" } else { "newest" };
    let normalized_gender = match gender.as_str() {
        "male" => "male",
        "female" => "female",
        _ => "all",
    };
    let clamped_limit = limit.clamp(1, 100);
    let clamped_q = q.trim().chars().take(100).collect::<String>();

    let mut url = reqwest::Url::parse(&format!("{REMOTE_API_BASE}/voicepacks"))
        .map_err(|e| format!("Invalid remote URL: {e}"))?;
    {
        let mut query = url.query_pairs_mut();
        if let Some(c) = cursor.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            query.append_pair("cursor", c);
        } else {
            query.append_pair("offset", &offset.to_string());
        }
        query.append_pair("limit", &clamped_limit.to_string());
        query.append_pair("sort", normalized_sort);
        if !clamped_q.is_empty() {
            query.append_pair("q", &clamped_q);
        }
        if normalized_gender != "all" {
            query.append_pair("gender", normalized_gender);
        }
    }

    let response = reqwest::get(url)
        .await
        .map_err(|e| format!("Failed to load community library: {e}"))?;
    let status = response.status();
    let body = response
        .text()
        .await
        .map_err(|e| format!("Failed to read community library response: {e}"))?;
    if !status.is_success() {
        return Err(format!("Failed to load community library (HTTP {status})"));
    }

    Ok(body)
}

#[tauri::command]
pub async fn download_and_install_pack(
    app: tauri::AppHandle,
    pack_id: String,
    mod_root: String,
) -> Result<String, String> {
    let trimmed_pack_id = pack_id.trim();
    if trimmed_pack_id.is_empty() {
        return Err("Pack ID is required".to_string());
    }

    let url = format!("{REMOTE_API_BASE}/voicepacks/{trimmed_pack_id}/download-published");
    let mut response = reqwest::get(&url)
        .await
        .map_err(|e| format!("Failed to download voice pack: {e}"))?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("Failed to download voice pack (HTTP {status})"));
    }

    let expected_sha256 = response
        .headers()
        .get("x-mewvoice-sha256")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());
    let total = response.content_length();

    let temp_zip_path = std::env::temp_dir().join(format!(
        "mewvoice_{trimmed_pack_id}_{}.zip",
        uuid::Uuid::new_v4()
    ));
    let mut file = fs::File::create(&temp_zip_path)
        .map_err(|e| format!("Failed to create temporary ZIP: {e}"))?;

    let mut hasher = Sha256::new();
    let mut downloaded: u64 = 0;
    let mut last_emitted: u64 = 0;

    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| format!("Failed to read downloaded pack data: {e}"))?
    {
        if let Err(e) = file.write_all(&chunk) {
            let _ = fs::remove_file(&temp_zip_path);
            return Err(format!("Failed to write temporary ZIP: {e}"));
        }
        hasher.update(&chunk);
        downloaded += chunk.len() as u64;

        if downloaded - last_emitted >= PROGRESS_EMIT_BYTES {
            last_emitted = downloaded;
            let percent = total.filter(|&t| t > 0).map(|t| ((downloaded * 100) / t).min(100));
            let _ = app.emit(
                "pack-download-progress",
                serde_json::json!({
                    "packId": trimmed_pack_id,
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
            "packId": trimmed_pack_id,
            "downloaded": downloaded,
            "total": total,
            "percent": 100,
        }),
    );

    drop(file);

    let computed_sha256 = hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();

    if let Some(expected) = expected_sha256 {
        if computed_sha256 != expected {
            let _ = fs::remove_file(&temp_zip_path);
            return Err("Downloaded pack failed SHA-256 integrity check".to_string());
        }
    }

    let install_result = super::install::install_pack(
        temp_zip_path.to_string_lossy().to_string(),
        mod_root,
    );
    let _ = fs::remove_file(&temp_zip_path);
    install_result
}
