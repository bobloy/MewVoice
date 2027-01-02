# MewVoice

Make, share, and install custom cat voice packs for [Mewgenics](https://store.steampowered.com/app/2459200/Mewgenics/) (`v1.0`, `v1.1`, and `v1.2+`).

[mewvoice.com](https://mewvoice.com) | [GitHub Releases](https://github.com/bobloy/MewVoice/releases) | [NexusMods](https://www.nexusmods.com/mewgenics/mods/76) | [Voice Pack Spec](VOICE_PACK_SPEC.md)

## Parts of the project

- **Web app** ([mewvoice.com](https://mewvoice.com)): Record or upload clips, normalize and trim them in the browser, build voice pack ZIPs, and browse/preview community packs.
- **Desktop app** ([desktop/README.md](desktop/README.md)): Install and manage packs locally for [Mewtator](https://www.nexusmods.com/mewgenics/mods/1) or native Mewgenics `v1.2+` `-modpaths`, save loadout profiles, preview clips, mute base game voices, and merge `catgen.gon.patch` without overwriting your edits.
- **Cloudflare Worker API**: Backend for the community library (Hono, R2, and D1).

## Getting started

1. Build a pack or download one at [mewvoice.com](https://mewvoice.com).
2. Install [MewVoice Desktop](https://github.com/bobloy/MewVoice/releases/latest) (Windows and Linux / Steam Deck; also on [NexusMods](https://www.nexusmods.com/mewgenics/mods/76)).
3. Install [Mewtator](https://www.nexusmods.com/mewgenics/mods/1) (or on Mewgenics `v1.2+`, you can also use Steam Launch Options `-modpaths 1 "mods/MewVoice"` with the game's `mods` folder).
4. Open MewVoice Desktop, go to **Settings**, and click **Auto-Detect** (or **Browse** to pick your `mods` folder).
5. Install packs from **Browse Library** or import a ZIP, then launch the game.

## Troubleshooting

- **"This mod is not compatible with the version of the game" (Mewgenics 1.2+):**
  Mewgenics 1.2 needs a `modinfo.gon` file inside `<mod_root>/MewVoice/` with `requires_version [1.0 1.1 1.2]`. MewVoice v0.4.0+ creates it automatically on scan, install, and patch write without overwriting an existing file. Packs built on `mewvoice.com` include it too.
- **Blank white window on Linux (Wayland / Bazzite / NVIDIA):**
  MewVoice v0.4.0+ sets `WEBKIT_DISABLE_DMABUF_RENDERER=1` on Linux unless you already set it. If the window is still blank, run:
  ```bash
  WEBKIT_DISABLE_COMPOSITING_MODE=1 mewvoice
  ```

## Development

### Prerequisites
- Node.js 22+
- [Wrangler CLI](https://developers.cloudflare.com/workers/wrangler/) (for the worker)
- [Rust + Tauri CLI](https://tauri.app/start/prerequisites/) (for the desktop app)

### Run all tests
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

## Layout

| Directory | Purpose |
|-----------|---------|
| `client/` | React 19 + Vite 8 web app |
| `worker/` | Cloudflare Workers API (Hono + R2 + D1) |
| `desktop/` | Tauri v2 desktop app |
| `scripts/` | Version bump script (`bump-version.js`), test runner (`test-all.js`), and Mewtator notes |
| `VOICE_PACK_SPEC.md` | Voice pack format and patch merge spec |

## Releases and deploys

- **Desktop app:** Pushing to `release` builds Windows (NSIS + MSI) and Linux (AppImage, `.deb`, `.rpm`) into a draft GitHub Release. Publishing that draft submits checksums/installers to VirusTotal (`reputation.yml`) and uploads all 5 zipped installers to [NexusMods](https://www.nexusmods.com/mewgenics/mods/76) (`nexusmods.yml`).
- **Web app and API:** Pushing to `cloudflare` deploys `mewvoice.com` via the Cloudflare Workers & Pages GitHub App.
