use crate::commands::security::{read_bounded, validate_mod_root, validate_safe_folder_name};
use serde::Serialize;
use std::f64::consts::PI;
use std::fs;
use std::io::ErrorKind;
use std::path::Path;

pub const TARGET_LUFS: f64 = -16.0;
pub const LOUD_THRESHOLD_LUFS: f64 = -11.0;
pub const QUIET_THRESHOLD_LUFS: f64 = -28.0;
pub const CLIP_PEAK_LINEAR: f64 = 0.99;
pub const MAX_RECOMMENDED_DURATION_SECS: f64 = 10.0;

const MAX_DIAGNOSE_CLIPS: usize = 200;
const MAX_DIAGNOSE_CLIP_BYTES: u64 = 20 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PackAudioReport {
    pub analyzed_wav_clips: usize,
    pub skipped_compressed_clips: usize,
    pub clipping_clips: Vec<String>,
    pub loud_clips: Vec<String>,
    pub quiet_clips: Vec<String>,
    pub avg_lufs: Option<f64>,
    pub max_peak_dbfs: Option<f64>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone)]
struct ClipAudioStats {
    lufs: Option<f64>,
    peak_dbfs: Option<f64>,
    is_clipping: bool,
    is_loud: bool,
    is_quiet: bool,
    format_issues: Vec<String>,
}

#[derive(Clone, Copy)]
struct BiquadCoeffs {
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
}

/// ITU-R BS.1770-4 K-weighting Stage 1 (high-shelf) and Stage 2 (RLB high-pass)
/// matching `client/src/lib/pcmProcessor.ts`.
fn k_weighting_coeffs(sample_rate: f64) -> (BiquadCoeffs, BiquadCoeffs) {
    let f0_shelf = 1681.974450955533_f64;
    let g_shelf = 3.999843853973347_f64;
    let q_shelf = 0.7071752369554196_f64;
    let k1 = (PI * f0_shelf / sample_rate).tan();
    let vh = 10.0_f64.powf(g_shelf / 20.0);
    let vb = vh.powf(0.4996667741545416);
    let a0_shelf = 1.0 + k1 / q_shelf + k1 * k1;
    let stage1 = BiquadCoeffs {
        b0: (vh + (vb * k1) / q_shelf + k1 * k1) / a0_shelf,
        b1: (2.0 * (k1 * k1 - vh)) / a0_shelf,
        b2: (vh - (vb * k1) / q_shelf + k1 * k1) / a0_shelf,
        a1: (2.0 * (k1 * k1 - 1.0)) / a0_shelf,
        a2: (1.0 - k1 / q_shelf + k1 * k1) / a0_shelf,
    };

    let f0_hp = 38.13547087602444_f64;
    let q_hp = 0.5003270373238773_f64;
    let k2 = (PI * f0_hp / sample_rate).tan();
    let a0_hp = 1.0 + k2 / q_hp + k2 * k2;
    let stage2 = BiquadCoeffs {
        b0: 1.0 / a0_hp,
        b1: -2.0 / a0_hp,
        b2: 1.0 / a0_hp,
        a1: (2.0 * (k2 * k2 - 1.0)) / a0_hp,
        a2: (1.0 - k2 / q_hp + k2 * k2) / a0_hp,
    };

    (stage1, stage2)
}

fn apply_biquad(input: &[f64], c: BiquadCoeffs) -> Vec<f64> {
    let mut out = Vec::with_capacity(input.len());
    let (mut x1, mut x2, mut y1, mut y2) = (0.0_f64, 0.0_f64, 0.0_f64, 0.0_f64);
    for &x0 in input {
        let y0 = c.b0 * x0 + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
        out.push(y0);
        x2 = x1;
        x1 = x0;
        y2 = y1;
        y1 = y0;
    }
    out
}

fn mean_square_to_lufs(ms: f64) -> Option<f64> {
    if !ms.is_finite() || ms <= 0.0 {
        return None;
    }
    Some(-0.691 + 10.0 * ms.log10())
}

/// Measure integrated K-weighted loudness (LUFS) for mono samples in `[-1.0, 1.0]`.
pub fn measure_integrated_lufs(samples: &[f64], sample_rate: u32) -> Option<f64> {
    if samples.is_empty() || sample_rate == 0 {
        return None;
    }
    let sr = sample_rate as f64;
    let (stage1, stage2) = k_weighting_coeffs(sr);
    let weighted = apply_biquad(&apply_biquad(samples, stage1), stage2);

    let block_size = ((sr * 0.4).round() as usize).max(1);
    if weighted.len() < block_size {
        let sum_sq: f64 = weighted.iter().map(|&s| s * s).sum();
        return mean_square_to_lufs(sum_sq / (weighted.len() as f64));
    }

    let hop_size = ((sr * 0.1).round() as usize).max(1);
    let mut block_ms = Vec::new();
    let mut start = 0usize;
    while start + block_size <= weighted.len() {
        let sum_sq: f64 = weighted[start..start + block_size]
            .iter()
            .map(|&s| s * s)
            .sum();
        block_ms.push(sum_sq / (block_size as f64));
        start += hop_size;
    }

    // Absolute gate at -70 LUFS
    let abs_gate = 10.0_f64.powf((-70.0 + 0.691) / 10.0);
    let above_abs: Vec<f64> = block_ms.into_iter().filter(|&ms| ms > abs_gate).collect();
    if above_abs.is_empty() {
        return None;
    }

    let ungated_mean = above_abs.iter().sum::<f64>() / (above_abs.len() as f64);
    let ungated_lufs = mean_square_to_lufs(ungated_mean)?;

    // Relative gate at ungated - 10 dB
    let rel_gate = 10.0_f64.powf((ungated_lufs - 10.0 + 0.691) / 10.0);
    let above_rel: Vec<f64> = above_abs.into_iter().filter(|&ms| ms > rel_gate).collect();
    if above_rel.is_empty() {
        return Some(ungated_lufs);
    }

    let gated_mean = above_rel.iter().sum::<f64>() / (above_rel.len() as f64);
    mean_square_to_lufs(gated_mean)
}

fn analyze_wav_bytes(file_name: &str, bytes: &[u8]) -> ClipAudioStats {
    let mut format_issues = Vec::new();
    if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        format_issues.push(format!("{file_name}: invalid or truncated WAV header"));
        return ClipAudioStats {
            lufs: None,
            peak_dbfs: None,
            is_clipping: false,
            is_loud: false,
            is_quiet: false,
            format_issues,
        };
    }

    let mut fmt_audio_format: Option<u16> = None;
    let mut fmt_channels: Option<u16> = None;
    let mut fmt_sample_rate: Option<u32> = None;
    let mut fmt_bits_per_sample: Option<u16> = None;
    let mut pcm_data: Option<&[u8]> = None;

    let mut offset = 12usize;
    while offset + 8 <= bytes.len() {
        let chunk_id = &bytes[offset..offset + 4];
        let chunk_size = u32::from_le_bytes([
            bytes[offset + 4],
            bytes[offset + 5],
            bytes[offset + 6],
            bytes[offset + 7],
        ]) as usize;
        let data_start = offset + 8;
        let data_end = data_start.saturating_add(chunk_size).min(bytes.len());

        if chunk_id == b"fmt " && data_end.saturating_sub(data_start) >= 16 {
            let chunk = &bytes[data_start..data_end];
            fmt_audio_format = Some(u16::from_le_bytes([chunk[0], chunk[1]]));
            fmt_channels = Some(u16::from_le_bytes([chunk[2], chunk[3]]));
            fmt_sample_rate = Some(u32::from_le_bytes([chunk[4], chunk[5], chunk[6], chunk[7]]));
            fmt_bits_per_sample = Some(u16::from_le_bytes([chunk[14], chunk[15]]));
        } else if chunk_id == b"data" && pcm_data.is_none() {
            pcm_data = Some(&bytes[data_start..data_end]);
        }

        let padded = chunk_size.saturating_add(chunk_size & 1);
        offset = data_start.saturating_add(padded);
    }

    let (Some(audio_format), Some(channels), Some(sample_rate), Some(bits_per_sample), Some(data)) = (
        fmt_audio_format,
        fmt_channels,
        fmt_sample_rate,
        fmt_bits_per_sample,
        pcm_data,
    ) else {
        format_issues.push(format!("{file_name}: missing WAV fmt/data chunk"));
        return ClipAudioStats {
            lufs: None,
            peak_dbfs: None,
            is_clipping: false,
            is_loud: false,
            is_quiet: false,
            format_issues,
        };
    };

    if audio_format != 1 {
        format_issues.push(format!(
            "{file_name}: non-PCM WAV format (code {audio_format}); Mewgenics expects uncompressed PCM"
        ));
        return ClipAudioStats {
            lufs: None,
            peak_dbfs: None,
            is_clipping: false,
            is_loud: false,
            is_quiet: false,
            format_issues,
        };
    }

    if channels == 0 || sample_rate == 0 || !matches!(bits_per_sample, 8 | 16 | 24 | 32) {
        format_issues.push(format!(
            "{file_name}: unsupported PCM parameters ({channels}ch, {sample_rate}Hz, {bits_per_sample}-bit)"
        ));
        return ClipAudioStats {
            lufs: None,
            peak_dbfs: None,
            is_clipping: false,
            is_loud: false,
            is_quiet: false,
            format_issues,
        };
    }

    if channels != 1 {
        format_issues.push(format!("{file_name}: stereo/multi-channel ({channels}ch); mono recommended"));
    }
    if sample_rate != 44_100 {
        format_issues.push(format!("{file_name}: {sample_rate} Hz (44100 Hz recommended)"));
    }

    let bytes_per_sample = (bits_per_sample / 8) as usize;
    let frame_bytes = bytes_per_sample * (channels as usize);
    let num_frames = data.len() / frame_bytes;
    if num_frames == 0 {
        format_issues.push(format!("{file_name}: empty audio data"));
        return ClipAudioStats {
            lufs: None,
            peak_dbfs: None,
            is_clipping: false,
            is_loud: false,
            is_quiet: true,
            format_issues,
        };
    }

    let duration_secs = (num_frames as f64) / (sample_rate as f64);
    if duration_secs > MAX_RECOMMENDED_DURATION_SECS {
        format_issues.push(format!(
            "{file_name}: {:.1}s long (clips over {:.0}s may overlap in-game)",
            duration_secs, MAX_RECOMMENDED_DURATION_SECS
        ));
    }

    let mut mono = Vec::with_capacity(num_frames);
    let mut peak_linear = 0.0_f64;
    let mut clipped_samples = 0usize;

    for frame_idx in 0..num_frames {
        let frame_base = frame_idx * frame_bytes;
        let mut sum = 0.0_f64;
        for ch in 0..(channels as usize) {
            let s_off = frame_base + ch * bytes_per_sample;
            let sample = match bits_per_sample {
                8 => ((data[s_off] as f64) - 128.0) / 128.0,
                16 => {
                    let v = i16::from_le_bytes([data[s_off], data[s_off + 1]]);
                    (v as f64) / 32768.0
                }
                24 => {
                    let raw = (data[s_off] as i32)
                        | ((data[s_off + 1] as i32) << 8)
                        | ((data[s_off + 2] as i32) << 16);
                    let signed = if (raw & 0x0080_0000) != 0 {
                        raw | !0x00FF_FFFF
                    } else {
                        raw
                    };
                    (signed as f64) / 8_388_608.0
                }
                32 => {
                    let v = i32::from_le_bytes([
                        data[s_off],
                        data[s_off + 1],
                        data[s_off + 2],
                        data[s_off + 3],
                    ]);
                    (v as f64) / 2_147_483_648.0
                }
                _ => 0.0,
            };
            let abs = sample.abs();
            if abs > peak_linear {
                peak_linear = abs;
            }
            if abs >= CLIP_PEAK_LINEAR {
                clipped_samples += 1;
            }
            sum += sample;
        }
        mono.push(sum / (channels as f64));
    }

    let peak_dbfs = if peak_linear > 0.0 {
        Some(20.0 * peak_linear.log10())
    } else {
        None
    };

    let lufs = measure_integrated_lufs(&mono, sample_rate);
    let is_clipping = peak_linear >= 0.999 || (peak_linear >= CLIP_PEAK_LINEAR && clipped_samples >= 3);
    let is_loud = lufs.map_or(false, |v| v > LOUD_THRESHOLD_LUFS);
    let is_quiet = lufs.map_or(true, |v| v < QUIET_THRESHOLD_LUFS);

    ClipAudioStats {
        lufs,
        peak_dbfs,
        is_clipping,
        is_loud,
        is_quiet,
        format_issues,
    }
}

/// Run Pack Doctor audio loudness, peak-clipping, and WAV format checks over all
/// audio clips in a voice pack directory (`<mod_root>/MewVoice/audio/voices/<folder>`).
pub(crate) fn analyze_pack_audio_dir(audio_dir: &Path) -> PackAudioReport {
    let mut entries: Vec<(String, std::path::PathBuf)> = fs::read_dir(audio_dir)
        .ok()
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let path = e.path();
            let meta = fs::symlink_metadata(&path).ok()?;
            if meta.file_type().is_symlink() || !meta.is_file() {
                return None;
            }
            let name = e.file_name().to_string_lossy().to_string();
            let lower = name.to_ascii_lowercase();
            if lower.ends_with(".wav") || lower.ends_with(".ogg") || lower.ends_with(".mp3") {
                Some((name, path))
            } else {
                None
            }
        })
        .collect();

    entries.sort_by(|a, b| a.0.cmp(&b.0));

    let mut analyzed_wav_clips = 0usize;
    let mut skipped_compressed_clips = 0usize;
    let mut clipping_clips = Vec::new();
    let mut loud_clips = Vec::new();
    let mut quiet_clips = Vec::new();
    let mut lufs_values = Vec::new();
    let mut max_peak_dbfs: Option<f64> = None;
    let mut format_issues = Vec::new();

    for (file_name, path) in entries.into_iter().take(MAX_DIAGNOSE_CLIPS) {
        let lower = file_name.to_ascii_lowercase();
        if !lower.ends_with(".wav") {
            skipped_compressed_clips += 1;
            continue;
        }

        let Ok(file) = fs::File::open(&path) else {
            continue;
        };
        let Ok(bytes) = read_bounded(file, MAX_DIAGNOSE_CLIP_BYTES, &file_name) else {
            format_issues.push(format!("{file_name}: exceeds 20 MiB audio check limit"));
            continue;
        };

        analyzed_wav_clips += 1;
        let stats = analyze_wav_bytes(&file_name, &bytes);
        if stats.is_clipping {
            clipping_clips.push(file_name.clone());
        }
        if stats.is_loud {
            loud_clips.push(file_name.clone());
        }
        if stats.is_quiet {
            quiet_clips.push(file_name.clone());
        }
        if let Some(lufs) = stats.lufs {
            lufs_values.push(lufs);
        }
        if let Some(peak) = stats.peak_dbfs {
            max_peak_dbfs = Some(max_peak_dbfs.map_or(peak, |cur| cur.max(peak)));
        }
        format_issues.extend(stats.format_issues);
    }

    let avg_lufs = if lufs_values.is_empty() {
        None
    } else {
        let mean = lufs_values.iter().sum::<f64>() / (lufs_values.len() as f64);
        Some((mean * 10.0).round() / 10.0)
    };
    let rounded_peak = max_peak_dbfs.map(|p| (p * 10.0).round() / 10.0);

    let mut warnings = Vec::new();

    if !clipping_clips.is_empty() {
        let count = clipping_clips.len();
        let peak_note = rounded_peak
            .map(|p| format!(" (max peak {p:.1} dBFS)"))
            .unwrap_or_default();
        warnings.push(format!(
            "Peak clipping detected in {count} clip{}{peak_note}; audio may distort in-game.",
            if count == 1 { "" } else { "s" }
        ));
    }

    if let Some(avg) = avg_lufs {
        if avg > LOUD_THRESHOLD_LUFS {
            warnings.push(format!(
                "Pack is louder than MewVoice standard (avg {avg:.1} LUFS vs {TARGET_LUFS:.0} LUFS target); voices may overpower vanilla cats."
            ));
        } else if avg < QUIET_THRESHOLD_LUFS {
            warnings.push(format!(
                "Pack is quieter than MewVoice standard (avg {avg:.1} LUFS vs {TARGET_LUFS:.0} LUFS target); voices may be hard to hear in-game."
            ));
        } else if !loud_clips.is_empty() {
            let count = loud_clips.len();
            warnings.push(format!(
                "{count} clip{} exceed {LOUD_THRESHOLD_LUFS:.0} LUFS (target {TARGET_LUFS:.0} LUFS); volume may jump inconsistently.",
                if count == 1 { "" } else { "s" }
            ));
        }
    } else if analyzed_wav_clips > 0 && quiet_clips.len() == analyzed_wav_clips {
        warnings.push("All WAV clips appear silent or below -70 LUFS.".to_string());
    }

    if !format_issues.is_empty() {
        let shown: Vec<String> = format_issues.iter().take(3).cloned().collect();
        let extra = format_issues.len().saturating_sub(shown.len());
        let suffix = if extra > 0 {
            format!(" (+{extra} more)")
        } else {
            String::new()
        };
        warnings.push(format!("WAV format notice: {}{suffix}.", shown.join("; ")));
    }

    PackAudioReport {
        analyzed_wav_clips,
        skipped_compressed_clips,
        clipping_clips,
        loud_clips,
        quiet_clips,
        avg_lufs,
        max_peak_dbfs: rounded_peak,
        warnings,
    }
}

/// On-demand Pack Doctor audio check for any installed voice pack.
#[tauri::command]
pub fn diagnose_pack_audio(mod_root: String, folder_name: String) -> Result<String, String> {
    let root = validate_mod_root(&mod_root)?;
    validate_safe_folder_name(&folder_name)?;

    let canonical_root = fs::canonicalize(&root)
        .map_err(|e| format!("Failed to resolve mod root directory: {e}"))?;

    let mewvoice_dir = root.join("MewVoice");
    let audio_root = mewvoice_dir.join("audio");
    let voices_dir = audio_root.join("voices");

    for dir in [&mewvoice_dir, &audio_root, &voices_dir] {
        match fs::symlink_metadata(dir) {
            Ok(meta) => {
                if meta.file_type().is_symlink() || !meta.is_dir() {
                    return Err("Refusing to inspect unsafe mod directory".to_string());
                }
            }
            Err(e) if e.kind() == ErrorKind::NotFound => {
                return Err("Voice pack audio directory not found".to_string());
            }
            Err(e) => return Err(format!("Failed to inspect mod directory: {e}")),
        }
    }

    let canonical_voices = fs::canonicalize(&voices_dir)
        .map_err(|e| format!("Failed to resolve voices directory: {e}"))?;
    if !canonical_voices.starts_with(&canonical_root) {
        return Err("Voices directory escapes mod root".to_string());
    }

    let audio_dir = voices_dir.join(&folder_name);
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

    let report = analyze_pack_audio_dir(&canonical_audio);
    serde_json::to_string(&report).map_err(|e| format!("Failed to serialize audio report: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "mewvoice-audio-check-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn make_pcm16_wav(samples: &[f64], sample_rate: u32, channels: u16) -> Vec<u8> {
        let data_bytes = (samples.len() * 2) as u32;
        let mut buf = Vec::with_capacity(44 + data_bytes as usize);
        buf.extend_from_slice(b"RIFF");
        buf.extend_from_slice(&(36 + data_bytes).to_le_bytes());
        buf.extend_from_slice(b"WAVE");
        buf.extend_from_slice(b"fmt ");
        buf.extend_from_slice(&16u32.to_le_bytes());
        buf.extend_from_slice(&1u16.to_le_bytes()); // PCM
        buf.extend_from_slice(&channels.to_le_bytes());
        buf.extend_from_slice(&sample_rate.to_le_bytes());
        let byte_rate = sample_rate * (channels as u32) * 2;
        buf.extend_from_slice(&byte_rate.to_le_bytes());
        let block_align = channels * 2;
        buf.extend_from_slice(&block_align.to_le_bytes());
        buf.extend_from_slice(&16u16.to_le_bytes());
        buf.extend_from_slice(b"data");
        buf.extend_from_slice(&data_bytes.to_le_bytes());
        for &s in samples {
            let clamped = s.clamp(-1.0, 1.0);
            let raw = (clamped * 32767.0).round() as i16;
            buf.extend_from_slice(&raw.to_le_bytes());
        }
        buf
    }

    fn sine_samples(freq: f64, duration_secs: f64, amplitude: f64, sample_rate: u32) -> Vec<f64> {
        let count = (duration_secs * (sample_rate as f64)).round() as usize;
        (0..count)
            .map(|i| amplitude * (2.0 * PI * freq * (i as f64) / (sample_rate as f64)).sin())
            .collect()
    }

    #[test]
    fn clean_normalized_wav_produces_zero_warnings() {
        let dir = temp_dir("clean");
        // Amplitude ~0.22 at 1 kHz yields ~ -16 LUFS with K-weighting and peak ~ -13 dBFS
        let wav = make_pcm16_wav(&sine_samples(1000.0, 0.8, 0.22, 44_100), 44_100, 1);
        fs::write(dir.join("normal1.wav"), &wav).unwrap();

        let report = analyze_pack_audio_dir(&dir);
        assert_eq!(report.analyzed_wav_clips, 1);
        assert!(report.clipping_clips.is_empty());
        assert!(report.loud_clips.is_empty());
        assert!(report.quiet_clips.is_empty());
        assert!(
            report.warnings.is_empty(),
            "unexpected warnings: {:?}",
            report.warnings
        );
        let avg = report.avg_lufs.unwrap();
        assert!(avg > -18.5 && avg < -13.5, "unexpected LUFS: {avg}");

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn clipped_and_hot_wav_triggers_peak_and_loudness_warnings() {
        let dir = temp_dir("clipped");
        let hot: Vec<f64> = sine_samples(1000.0, 0.8, 2.0, 44_100)
            .into_iter()
            .map(|s| s.clamp(-1.0, 1.0))
            .collect();
        let wav = make_pcm16_wav(&hot, 44_100, 1);
        fs::write(dir.join("angry1.wav"), &wav).unwrap();

        let report = analyze_pack_audio_dir(&dir);
        assert_eq!(report.clipping_clips, vec!["angry1.wav"]);
        assert_eq!(report.loud_clips, vec!["angry1.wav"]);
        assert!(report.warnings.iter().any(|w| w.contains("Peak clipping")));
        assert!(report.warnings.iter().any(|w| w.contains("louder than MewVoice")));

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn very_quiet_wav_triggers_quiet_warning() {
        let dir = temp_dir("quiet");
        let wav = make_pcm16_wav(&sine_samples(1000.0, 0.8, 0.01, 44_100), 44_100, 1);
        fs::write(dir.join("purr1.wav"), &wav).unwrap();

        let report = analyze_pack_audio_dir(&dir);
        assert_eq!(report.quiet_clips, vec!["purr1.wav"]);
        assert!(report.warnings.iter().any(|w| w.contains("quieter than MewVoice")));

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn non_pcm_and_stereo_wavs_report_format_warnings() {
        let dir = temp_dir("format");
        let mut ieee_float_wav = make_pcm16_wav(&sine_samples(1000.0, 0.5, 0.2, 44_100), 44_100, 1);
        // Set audioFormat = 3 (IEEE float)
        ieee_float_wav[20] = 3;
        ieee_float_wav[21] = 0;
        fs::write(dir.join("bad_float.wav"), &ieee_float_wav).unwrap();

        let stereo = make_pcm16_wav(&sine_samples(1000.0, 0.5, 0.22, 48_000), 48_000, 2);
        fs::write(dir.join("stereo.wav"), &stereo).unwrap();

        let report = analyze_pack_audio_dir(&dir);
        assert_eq!(report.analyzed_wav_clips, 2);
        assert!(report.warnings.iter().any(|w| w.contains("non-PCM")));
        assert!(report.warnings.iter().any(|w| w.contains("stereo/multi-channel")));

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn diagnose_pack_audio_validates_inputs_and_returns_json() {
        let root = temp_dir("cmd");
        let pack_dir = root.join("MewVoice/audio/voices/custom_cat");
        fs::create_dir_all(&pack_dir).unwrap();
        let wav = make_pcm16_wav(&sine_samples(1000.0, 0.6, 0.22, 44_100), 44_100, 1);
        fs::write(pack_dir.join("normal1.wav"), &wav).unwrap();

        let json = diagnose_pack_audio(
            root.to_string_lossy().to_string(),
            "custom_cat".to_string(),
        )
        .unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(parsed["analyzedWavClips"], 1);
        assert_eq!(parsed["warnings"].as_array().unwrap().len(), 0);

        assert!(diagnose_pack_audio(root.to_string_lossy().to_string(), "../evil".to_string()).is_err());

        fs::remove_dir_all(&root).ok();
    }
}
