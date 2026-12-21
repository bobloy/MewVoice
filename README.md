# MewVoice

**Create, share, and install custom cat voice packs for [Mewgenics](https://store.steampowered.com/app/2459200/Mewgenics/).**

[**mewvoice.com**](https://mewvoice.com) &nbsp;|&nbsp; [GitHub Releases](https://github.com/bobloy/MewVoice/releases) &nbsp;|&nbsp; [NexusMods](https://www.nexusmods.com/mewgenics/mods/76) &nbsp;|&nbsp; [Voice Pack Spec](VOICE_PACK_SPEC.md)

---

## What is MewVoice?

MewVoice is a community toolset for creating and managing custom cat voice packs for Mewgenics. It consists of three parts:

- **Web app** ([mewvoice.com](https://mewvoice.com)) — record or upload audio clips (LUFS-normalized in a Web Worker with adaptive silence trimming and Pack Doctor checks), build voice packs in the browser, and browse the community library
- **Desktop app** — install and manage voice packs locally, compatible with the [Mewtator](https://www.nexusmods.com/mewgenics/mods/1) mod loader (saved loadout profiles, Mewtator auto-detect, local audio preview, conflict resolver, non-destructive `catgen.gon.patch` merging, SHA-256 verified downloads with progress)
- **Cloudflare Worker API** — backend for the community library (Hono + R2 + D1, rate limiting, cursor pagination, streaming R2 publish, and daily cleanup of expired unpublished builds)

## Getting Started (End Users)

1. Go to [mewvoice.com](https://mewvoice.com) to build a voice pack or download one from the community library
2. Install the [MewVoice Desktop app](https://github.com/bobloy/MewVoice/releases/latest) — also available on [NexusMods](https://www.nexusmods.com/mewgenics/mods/76)
3. Install [Mewtator](https://www.nexusmods.com/mewgenics/mods/1) if you haven't already
4. Open MewVoice Desktop -> **Settings** -> click **Auto-Detect** (or **Browse** to select your Mewtator `mods` folder)
5. Import your ZIP (or install directly from **Browse Library**) and launch the game

## Troubleshooting

- **"This mod is not compatible with the version of the game" (Mewgenics 1.2+):**
  Mewgenics 1.2 requires a `modinfo.gon` file inside `<mod_root>/MewVoice/` containing `requires_version [1.0 1.1 1.2]`. MewVoice v0.4.0+ creates this automatically on launch/scan, install, and patch generation (and never overwrites a custom `modinfo.gon` you edited). Voice packs built on `mewvoice.com` also include it.
- **Blank white window on Linux (Wayland / Bazzite / NVIDIA):**
  MewVoice v0.4.0+ sets `WEBKIT_DISABLE_DMABUF_RENDERER=1` automatically on Linux unless already set in your environment. If you still see a blank window, try launching with:
  ```bash
  WEBKIT_DISABLE_COMPOSITING_MODE=1 mewvoice
  ```

## Development

### Prerequisites
- Node.js 22+
- [Wrangler CLI](https://developers.cloudflare.com/workers/wrangler/) (for the worker)
- [Rust + Tauri CLI](https://tauri.app/start/prerequisites/) (for the desktop app)

### Run all checks and tests
```bash
node scripts/test-all.js
node scripts/test-all.js --suite worker   # client | desktop | worker | cargo | all
```

### Web client
```bash
cd client
npm ci
npm run dev      # dev server
npm run lint     # eslint + stylelint
npm test         # vitest
npm run build    # typecheck + production bundle
```

### Cloudflare Worker
```bash
cd worker
npm ci
npx wrangler dev
npm run lint
npm run typecheck
npm test         # vitest
```

### Desktop app
```bash
cd desktop
npm ci
npm run dev      # tauri dev
npm run lint
npm test         # vitest
npm run build:web
cargo test --manifest-path src-tauri/Cargo.toml
```

## Architecture

| Directory | Purpose |
|-----------|---------|
| `client/` | React 19 + Vite 8 web app |
| `worker/` | Cloudflare Workers API (Hono + R2 + D1) |
| `desktop/` | Tauri v2 desktop app |
| `scripts/` | Release versioning (`bump-version.js`) and reference docs |
| `VOICE_PACK_SPEC.md` | Canonical voice pack format & patch merge specification |
| `unpacked/` | Extracted game assets for reference (not shipped) |

## Distribution

- **Desktop app:** Pushing to `release` builds Windows (NSIS + MSI) and Linux (AppImage + `.deb` + `.rpm`) into a draft GitHub Release. Publishing that draft automatically runs VirusTotal submission (`reputation.yml`) and uploads all 5 zipped installers to [NexusMods](https://www.nexusmods.com/mewgenics/mods/76) (`nexusmods.yml`).
- **Web app & API:** Deployed to Cloudflare (`mewvoice.com`) via the Cloudflare Workers & Pages GitHub App from the `cloudflare` branch.