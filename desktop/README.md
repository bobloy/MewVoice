# MewVoice Desktop

Native Tauri v2 desktop companion app for [MewVoice](https://mewvoice.com) (Windows and Linux / Steam Deck).

## Features

- **One-click Community Library:** Browse, search, reverse-sort (`Newest`, `Top Rated`, `Most Downloads`), preview random clips, and install published packs with streaming SHA-256 verification.
- **Local pack management & Pack Doctor:** Import voice pack ZIPs (running automatic local ITU-R BS.1770 LUFS loudness & peak-clipping checks on external third-party ZIPs lacking `mewvoice.com` LUFS metadata), preview local clips, adjust spawn weights, mute base game voices, and save/switch loadout profiles.
- **Non-destructive `catgen.gon.patch` merging, 1-click rollback & optional chat emotes:** Updates only the `// BEGIN MEWVOICE MANAGED` block so custom user edits are preserved, guards pack/patch writes while `Mewgenics.exe` is running, exports an optional pure-data `emotes.json` (`mewvoice.emotes.v1`) manifest for compatible in-game chat mods, and provides a 1-click **Restore Vanilla Voices** rollback.
- **Mewgenics `v1.0`, `v1.1`, and `v1.2+` support:** Auto-detects Mewtator and Steam library mod paths (including secondary Steam libraries on Windows and Linux / Steam Deck) and generates `description.json` and `modinfo.gon` (`requires_version [1.0 1.1 1.2]`) automatically without overwriting custom files.

## Development

### Prerequisites

- Node.js 22+
- [Rust + Tauri v2 prerequisites](https://tauri.app/start/prerequisites/)

### Commands

```bash
npm ci
npm run dev       # launch Tauri desktop app in dev mode
npm run dev:web   # browser-only UI preview (mocked Tauri commands)
npm run lint      # ESLint
npm test          # Vitest frontend suite
npm run build:web # TypeScript check + Vite web bundle
cargo test --manifest-path src-tauri/Cargo.toml
```

## Troubleshooting

- **Blank white window on Linux (Wayland / Bazzite / NVIDIA):**
  MewVoice automatically sets `WEBKIT_DISABLE_DMABUF_RENDERER=1` on Linux unless overridden. If the window is still blank, run:
  ```bash
  WEBKIT_DISABLE_COMPOSITING_MODE=1 mewvoice
  ```
