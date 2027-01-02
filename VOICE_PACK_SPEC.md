# MewVoice Voice Pack Specification

**Spec Version:** 1.0  
**MewVoice Release:** v0.4.1  
**Compatible Game Versions:** Mewgenics 1.0, 1.1, and 1.2+ (via Mewtator or native `-modpaths`)

This document covers the voice pack folder layout, audio requirements, metadata files,
patch merging, and download checksums.

---

## 1. Installed Mod Folder Layout

MewVoice Desktop manages a single Mewtator mod subfolder at `<mod_root>/MewVoice/`:

```text
<mod_root>/MewVoice/
├── description.json              # Mewtator mod metadata
├── modinfo.gon                   # Required by Mewgenics 1.2+
├── emotes.json                   # Optional chat/emote manifest (mewvoice.emotes.v1)
├── metadata_<pack_id>.json       # Persisted per-pack metadata for rescans
├── data/
│   └── catgen.gon.patch          # Merged voice registrations (marker-managed)
└── audio/
    └── voices/
        ├── <pack_id>.gon         # Voice set definition
        └── <pack_id>/
            ├── normal1.wav
            ├── hit1.wav
            └── ...
```

- `description.json` and `modinfo.gon` are created automatically on install,
  patch write, and folder scan if missing. **Existing files are never overwritten**,
  so custom user overrides are preserved.

### `modinfo.gon` (Mewgenics 1.2+)

Starting with Mewgenics 1.2, the game refuses to load mod folders without a
`modinfo.gon` file declaring compatible game versions. MewVoice emits:

```gon
requires_version [1.0 1.1 1.2]
```

This list form matches Mewtator's official example mod and covers both stable
(1.0 / 1.1) and 1.2+ game versions.

---

## 2. Downloadable Voice Pack ZIP Format

Packs built by the MewVoice Worker (`POST /api/voicepacks/build`) contain:

```text
<zip root>/
├── description.json              # Master mod metadata
├── modinfo.gon                   # requires_version [1.0 1.1 1.2]
├── metadata_<pack_id>.json       # Pack-specific metadata & tool_version
└── audio/
    └── voices/
        ├── <pack_id>.gon         # Generated GON definition
        └── <pack_id>/
            └── <action><N>.wav   # Mono 16-bit 44100 Hz PCM WAV clips
```

### `metadata_<pack_id>.json`

| Field | Type | Description |
| --- | --- | --- |
| `name` | string | Display name (max 50 chars) |
| `author` | string | Author name (max 50 chars) |
| `gender` | `"male" \| "female"` | Sets `distinctly_female true` when `"female"` |
| `description` | string | Summary (max 200 chars) |
| `pack_name` | string | Filesystem folder & voice set ID (`custom_<slug>_<buildId>`) |
| `build_id` | string | 8-char unique build ID |
| `clip_counts` | object | Map of action name to clip count |
| `created_at` | string | ISO-8601 build timestamp |
| `tool_version` | string | MewVoice version that built the pack (semver compatibility check) |

---

## 3. Actions & Fallback Rules

Supported voice actions (9 total):

| Action | Core? | Recommended Clips | Notes |
| --- | --- | --- | --- |
| `Normal` | Yes | 4 | Also used as fallback for missing actions |
| `Hit` | Yes | 5 | Damage reactions |
| `Angry` | Yes | 4 | Hostile / combat |
| `Happy` | Yes | 4 | Positive reactions |
| `Death` | Yes | 4 | Death sounds |
| `Sad` | Yes | 4 | Sad / whimper sounds |
| `Hiss` | No | 4 | Falls back to `Normal[0]` if omitted |
| `Purr` | No | 4 | Falls back to `Normal[0]` if omitted |
| `Sing` | No | 1 | Falls back to `Normal[0]`; shorter clips (<= 1.0s) sound best |

Pack IDs used in `catgen.gon.patch` must not contain whitespace, quotes, or brackets (`\s"'{}[]`).

---

## 4. Audio Requirements

- **Encoding:** Uncompressed PCM (`audioFormat = 1`). IEEE float, A-law, and u-law are rejected.
- **Channels:** Mono (`1` channel).
- **Sample Rate:** `44100` Hz.
- **Bit Depth:** `16`-bit integer with TPDF dithering on client export.
- **Loudness Normalization (client):** ITU-R BS.1770 K-weighted integrated LUFS targeting `-16.0 LUFS` with a `-1.0 dBFS` peak ceiling (`-0.5 dBFS` cap when user boosts volume).
- **Duration:** `0.05s – 8.0s` in the browser builder; `0.05s – 10.0s` enforced by the Worker API.
- **Upload Cap:** `50 MB` per pack build.
- **Local Desktop Scanner:** Counts `.wav`, `.ogg`, and `.mp3` clips by action filename prefix.

---

## 5. `catgen.gon.patch` Merge Semantics

MewVoice writes its registrations inside a marker-delimited managed block:

```gon
// BEGIN MEWVOICE MANAGED
voice_sets.append {
    male1 0
    custom_cool_cat_abcd1234 2
}
// END MEWVOICE MANAGED
```

- **Non-destructive merging:** Any content outside the `BEGIN` / `END` markers is preserved verbatim when regenerating the patch.
- **Legacy upgrade:** An unmarked patch containing only a single `voice_sets.append { ... }` block is upgraded automatically to the marked format.
- **Deterministic resolution:** Entries are sorted alphabetically by voice set ID. Muted base game voices emit weight `0`. If an enabled custom pack shares an ID with a muted base pack, the custom pack wins and the resolver surfaces an explicit conflict explanation.

---

## 6. Compatibility & Integrity

- **Download integrity:** The Worker computes a SHA-256 hex digest when building each ZIP, stores it in R2 custom metadata, and returns it via the `X-MewVoice-SHA256` response header (exposed in CORS). MewVoice Desktop streams downloads and verifies the digest before installing.
- **Download counting:** `GET /api/voicepacks/:packId/download-published` counts only successful `GET` responses (`HEAD` and non-2xx responses are ignored), sets `Cache-Control: private, no-store`, and deduplicates downloads per hashed client IP and pack over a 24-hour window in D1 (`download_events`).
- **Preview clips:** `GET /api/voicepacks/:packId/preview` returns a WAV preview clip and accepts optional `?action=<Action>` and bounded `?index=<N>` parameters so clients can play random or category-specific clips with cacheable per-clip keys.
- **Version compatibility:** Desktop compares `metadata_<pack_id>.json`'s `tool_version` against its own version: newer major versions are refused; newer minor versions warn and allow install.
- **Sorting & pagination:** `GET /api/voicepacks` supports `sort=newest|top|downloads`, `order=desc|asc`, `hasRecommended=true` (SQL-pushed for accurate totals and page sizes), and opaque keyset cursors (`?cursor=<token>` with `nextCursor`) while retaining `?offset=` backward compatibility.
- **Local Pack Doctor audio check:** When MewVoice Desktop imports an external third-party ZIP that lacks `mewvoice.com` LUFS normalization metadata (`tool_version`, `lufs_target`, or `normalized_lufs`), it runs a local ITU-R BS.1770 K-weighted LUFS loudness, peak-clipping, and PCM WAV format check and surfaces non-blocking warnings on the installed pack card.
- **Expired build cleanup:** Unpublished builds are served for 7 days and purged daily from both R2 and D1 via Worker cron (`0 4 * * *`), alongside expired OpenID replay nonces and expired download deduplication rows.

---

## 7. Optional In-Game Emote & Chat Hook Contract (`mewvoice.emotes.v1`)

MewVoice packs remain **100% pure data** (no `.lua` files, no DLLs, no scripts in ZIPs). To let optional companion mods (such as in-game multiplayer Room Chat) play cat voice emotes cleanly without coupling to MewVoice internals, MewVoice Desktop can optionally write a declarative JSON manifest at `<mod_root>/MewVoice/emotes.json`.

### Canonical Emote Tokens

| Command | Alias(es) | Voice Action | Fallback Action | Label |
| --- | --- | --- | --- | --- |
| `/meow` | — | `Normal` | `Normal` | `Meow` |
| `/purr` | — | `Purr` | `Normal` | `Purr` |
| `/hiss` | — | `Hiss` | `Normal` | `Hiss` |
| `/happy` | — | `Happy` | `Normal` | `Happy` |
| `/angry` | — | `Angry` | `Normal` | `Angry` |
| `/sad` | — | `Sad` | `Normal` | `Sad` |
| `/hit` | `/ouch` | `Hit` | `Normal` | `Ouch` |
| `/sing` | — | `Sing` | `Normal` | `Sing` |
| `/rip` | `/death` | `Death` | `Normal` | `RIP` |

### Manifest Format (`<mod_root>/MewVoice/emotes.json`)

```json
{
  "schema": "mewvoice.emotes.v1",
  "generated_by": "mewvoice-desktop",
  "tool_version": "0.4.1",
  "enabled": true,
  "cooldown_ms": 1500,
  "emotes": {
    "meow": { "action": "Normal", "fallback": "Normal", "label": "Meow", "aliases": [] },
    "purr": { "action": "Purr", "fallback": "Normal", "label": "Purr", "aliases": [] }
  },
  "packs": [
    {
      "id": "custom_cool_cat_abcd1234",
      "name": "Cool Cat",
      "gender": "male",
      "weight": 2,
      "gon": "audio/voices/custom_cool_cat_abcd1234.gon",
      "audio_dir": "audio/voices/custom_cool_cat_abcd1234",
      "clips": {
        "Normal": ["normal1.wav", "normal2.wav"],
        "Purr": ["purr1.wav"]
      }
    }
  ]
}
```

### Companion Mod Integration & Safety Rules

1. **Pure-data discovery:** Check for `<mod_root>/MewVoice/emotes.json`, verify `schema === "mewvoice.emotes.v1"` and `enabled === true`, and ignore or fall back to vanilla audio if absent. Clicking **Restore Vanilla Voices** removes `emotes.json` automatically.
2. **Wire-safe peer payload:** Broadcast only lightweight metadata over network chat (e.g. `{ "type": "emote", "emote": "purr", "pack_id": "custom_cool_cat_abcd1234", "seed": 42 }`). Never transmit raw audio or executable code over chat.
3. **Deterministic fallback:** If the receiving peer has `pack_id` locally in `emotes.json`, select `clips[action][seed % len]` (falling back to `clips["Normal"]`); if the peer does not have `pack_id`, fall back cleanly to their own enabled MewVoice pack or the cat's vanilla voice set.
4. **Path containment & rate limit:** Reject any `id` outside `^[A-Za-z0-9_-]{1,64}$` or any clip filename containing path separators, and enforce at least `cooldown_ms` (default `1500` ms) per sender to prevent audio spam.
