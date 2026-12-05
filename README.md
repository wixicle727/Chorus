<div align="center">

<a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.zh-TW.md">繁體中文</a>

<img src="assets/chorus-banner.png" alt="Chorus — live lyrics for OBS, from Windows SMTC" width="720">

**Live lyrics and Now Playing overlays for OBS, straight from whatever is playing on Windows.**

Reads playback metadata and timeline from Windows System Media Transport Controls (SMTC), searches five lyrics providers in parallel with syllable-level karaoke timing, and serves transparent, real-time OBS Browser Source overlays from a single desktop app.

[![Platform](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-0078D4?logo=windows&logoColor=white)](https://github.com/wixicle727/Chorus)
[![Node](https://img.shields.io/badge/node-%E2%89%A522-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Dependencies](https://img.shields.io/badge/runtime%20dependencies-0-brightgreen)](https://github.com/wixicle727/Chorus)
[![OBS](https://img.shields.io/badge/OBS-Browser%20Source-302E31?logo=obsstudio&logoColor=white)](https://obsproject.com/)
[![License](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

```
Windows SMTC  →  bundled bridge  →  Chorus  →  OBS Browser Source
                 (port 5000)        (port 6727)
```

</div>

> [!NOTE]
> **No account. No API key. No cloud service. No Node.js or .NET required.**
> Download the single **`ChorusDesktop.exe`** from [Releases](https://github.com/wixicle727/Chorus/releases) and double-click it. Everything — the native desktop window, tray icon, Node.js engine, and SMTC bridge — is packed inside one executable, keeping all your settings and cache cleanly in a `data/` folder beside it.

---

## Highlights

| | |
|---|---|
| 🖥️ **Single-file Desktop App** | Native WPF + WebView2 window with a frameless Material 3 Expressive titlebar, custom pill window controls (minimize to taskbar, close hides to tray, tray restores the app), and zero external setup. |
| 🎨 **Material 3 Expressive + Dynamic Theme** | Clean Android-inspired control panel with live **Material You** theme colour picker (Sky Blue default, 6 presets + custom colour) and dark/light mode synced to the native window chrome. |
| ✨ **First-Time Setup Wizard** | Guided 4-step onboarding for Language, Theme colour, Music platform, Lyrics sources & main source, and Lyrics display style — re-runnable anytime from Application settings. |
| 🪟 **Three Lyrics Display Styles** | **Solid** (opaque with shadow), **Translucent** (see-through glassy text with colour/karaoke fill), and **Translucent (white fill)** (pure glassy translucent text with white-only fill), all with a 100% transparent background. |
| 🎤 **Syllable-Timed Karaoke & Cover Colour** | Word-by-word karaoke fill from **QQ Music (QRC)**, **NetEase (YRC)**, **Kugou (KRC)**, and **Qishui Music**, with fixed colour or automatic **vivid accent extraction from the album cover**. |
| ⚡ **Fast Multi-Source Search** | Parallel lookup across **LRCLIB**, **NetEase Cloud Music**, **QQ Music**, **Kugou**, and **Qishui Music** with original-recording scoring, version demotion (covers/TV-size/karaoke), grace-window racing, and local disk caching. |
| 💿 **Now Playing Overlay Card** | Separate OBS Browser Source (`/nowplaying`) with frosted-glass or cover-tinted plate, rounded album art, marquee scrolling, and live progress bar. |
| 🌏 **Full Multilingual UI** | English, 简体中文, and 繁體中文 — switching language updates the control panel, setup wizard, and both overlays together. |
| 🔒 **Local & Hardened** | Runs strictly on loopback (`127.0.0.1`) with CSRF/origin guards, path-traversal protection, atomic config writes, and zero telemetry. |

---

## Quick Start

### Option 1 — Single-file Desktop App (Recommended)
1. Download **`ChorusDesktop.exe`** from the [Releases page](https://github.com/wixicle727/Chorus/releases).
2. Place it in any writable folder and double-click to launch.
3. Complete the **4-step first-time setup** (Language & Theme → Music platform → Lyrics sources → Lyrics style).
4. In OBS Studio, add **Sources → + → Browser**:
   - **Lyrics overlay**: `http://127.0.0.1:6727/overlay` — recommended size **`1200 × 300`**
   - **Now Playing card** *(optional)*: `http://127.0.0.1:6727/nowplaying` — recommended size **`600 × 140`**
   - Leave *Shutdown source when not visible* **unchecked** so lyrics appear immediately when switching scenes.

> [!TIP]
> Closing the desktop window (`×`) hides Chorus to the system tray so your OBS overlays stay live. Click the tray icon to bring the window back, or right-click → **Quit** to exit completely.

### Option 2 — Installer or Portable Headless Build
- **`Chorus-v<version>-Setup.exe`**: Standard Windows installer (starts in the system tray; open the control panel at `http://127.0.0.1:6727/control`).
- **`Chorus-v<version>-portable.zip`**: Unzip anywhere and run `Chorus.exe`.

---

## Supported Music Players & Lyric Sources

**Music Players (Windows SMTC):**
Spotify, Apple Music / iTunes, YouTube Music, NetEase Cloud Music, QQ Music, Kugou, Kuwo, Deezer, foobar2000, MusicBee, AIMP, VLC, mpv, Chrome / Edge / Firefox, and any other app that publishes a Windows media session.

**Lyric Providers:**
| Provider | Strengths | Syllable Karaoke | Translations |
|---|---|:---:|:---:|
| **LRCLIB** | Open community database, strong Western coverage | — | — |
| **NetEase Cloud Music** | Broad CJK catalogue | YRC | Yes |
| **QQ Music** | Broad CJK catalogue (`u6` musicu + smartbox) | QRC | Yes |
| **Kugou** | Deep CJK fallback | KRC | — |
| **Qishui Music** | TikTok / 抖音 catalogue | Rich | Yes |

---

## Running from Source & Building

Requires **Node.js ≥ 22** on Windows 10/11 (plus **.NET 6 SDK** only if building the WPF desktop shell).

```powershell
# Run the server directly
npm start

# Run all 8 test suites (offline logic, engine, overlays, control, karaoke, i18n, updater, security)
npm run test:all

# Install build devDependencies (postject, rcedit, innosetup-compiler)
npm install

# Build the standalone Node SEA engine (build/Chorus/Chorus.exe)
npm run build:exe

# Build the single-file WPF + WebView2 desktop app (dist/ChorusDesktop.exe)
npm run build:desktop

# Build the Windows installer (build/Chorus-v<version>-Setup.exe)
npm run build:installer
```

---

## Configuration & Data

All runtime data is stored in `data/` beside the executable (or `%LOCALAPPDATA%\Chorus\data` if installed under `Program Files`):
- `data/config.json` — settings (platform, providers, overlay style, theme colour, language, port)
- `data/cache/` — disk-cached lyrics and manual overrides
- `data/history.json` — recently played tracks
- `data/logs/` — server and bridge logs

---

## Credits

- [smtc-bridge](https://github.com/nuttylmao/smtc-bridge) — Windows SMTC session bridge architecture
- [tosu-lyrics](https://github.com/HollisMeynell/tosu-lyrics) — three-line carousel timing inspiration
- [AF-Media-Bar](https://github.com/Fervent-Tempo/AF-Media-Bar) — multi-source scoring & karaoke policy inspiration

## License

[MIT](LICENSE)
