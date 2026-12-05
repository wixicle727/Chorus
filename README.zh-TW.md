<div align="center">

<a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.zh-TW.md">繁體中文</a>

<img src="assets/chorus-banner.png" alt="Chorus — 專為 OBS 打造的 Windows 即時歌詞浮層" width="720">

**專為 OBS 打造的 Windows 即時歌詞與正在播放卡片浮層。**

透過 Windows 系統媒體控制（SMTC）即時讀取播放曲目與進度，同步搜尋五大歌詞來源（支援逐字卡拉 OK 時間軸與翻譯），並以單檔桌面應用程式提供透明、即時生效的 OBS 瀏覽器來源。

[![Platform](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-0078D4?logo=windows&logoColor=white)](https://github.com/wixicle727/Chorus)
[![Node](https://img.shields.io/badge/node-%E2%89%A522-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Dependencies](https://img.shields.io/badge/執行期相依-0-brightgreen)](https://github.com/wixicle727/Chorus)
[![OBS](https://img.shields.io/badge/OBS-瀏覽器來源-302E31?logo=obsstudio&logoColor=white)](https://obsproject.com/)
[![License](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

```
Windows SMTC  →  內建 SMTC 橋接  →  Chorus  →  OBS 瀏覽器來源
                 (連接埠 5000)     (連接埠 6727)
```

</div>

> [!NOTE]
> **無需帳號、無需 API Key、無雲端服務，也無需安裝 Node.js 或 .NET。**
> 到 [Releases 頁面](https://github.com/wixicle727/Chorus/releases) 下載單一 **`ChorusDesktop.exe`** 點兩下即可使用。桌面視窗、系統匣圖示、核心引擎與 SMTC 橋接器全部封裝在單一執行檔中，所有設定與快取都會乾淨地儲存在同資料夾的 `data/` 內。

---

## 核心特色

| | |
|---|---|
| 🖥️ **單檔桌面應用程式** | 原生 WPF + WebView2 視窗，搭載無邊框 Material 3 Expressive 標題列與膠囊式視窗按鈕（最小化至工作列、關閉隱藏至系統匣、點擊系統匣喚回視窗），免安裝即開即用。 |
| 🎨 **Material 3 Expressive 與動態主題色** | 現代 Android 風格控制面板，支援 **Material You** 動態主題配色（預設天藍色，提供 6 組預設與自訂取色）及深淺色模式，標題列即時連動變色。 |
| ✨ **首次啟動引導精靈** | 新手 4 步驟快速設定：語言與主題色 → 音樂平台 → 歌詞來源與主來源 → 歌詞顯示風格，之後隨時可在「應用程式」設定中重新執行。 |
| 🪟 **三種歌詞顯示風格** | **純色實心**、**半透明（彩色填充）**、**真半透明（純白填充）**，背景完全透明，自然融入直播畫面。 |
| 🎤 **逐字卡拉 OK 與封面取色** | 支援 **QQ 音樂（QRC）**、**網易雲音樂（YRC）**、**酷狗音樂（KRC）** 與 **汽水音樂** 逐字時間軸，填充色可選自訂顏色或自動從專輯封面擷取鮮明主色。 |
| ⚡ **高速多來源同步比對** | 同時查詢 **LRCLIB**、**網易雲音樂**、**QQ 音樂**、**酷狗**、**汽水音樂**，內建原唱加權、翻唱／伴奏降權、高分快速收尾與本機磁碟快取。 |
| 💿 **正在播放卡片浮層** | 獨立 OBS 瀏覽器來源（`/nowplaying`），支援磨砂玻璃／封面取色／高斯模糊底板、圓角封面、跑馬燈歌名與即時進度列。 |
| 🌏 **原生多語系介面** | 完整支援 English、简体中文與繁體中文，控制面板、引導精靈與兩個浮層同步切換。 |
| 🔒 **純本機執行與安全強化** | 僅監聽本機迴路（`127.0.0.1`），具備 CSRF／路徑穿越防護、原子檔案寫入與零遙測回報。 |

---

## 快速開始

### 方式一：單檔桌面版（推薦）
1. 前往 [Releases 頁面](https://github.com/wixicle727/Chorus/releases) 下載 **`ChorusDesktop.exe`**。
2. 放進任意可寫入的資料夾，點兩下啟動。
3. 跟著首次啟動引導完成 **4 步驟設定**（語言與主題色 → 音樂平台 → 歌詞來源 → 歌詞風格）。
4. 在 OBS Studio 中點擊 **來源 → + → 瀏覽器**：
   - **歌詞浮層**：`http://127.0.0.1:6727/overlay`（建議尺寸 **`1200 × 300`**）
   - **正在播放卡片** *(選用)*：`http://127.0.0.1:6727/nowplaying`（建議尺寸 **`600 × 140`**）
   - 請保持 **「不可見時關閉來源」為未勾選狀態**，確保切換場景時歌詞立刻就緒。

> [!TIP]
> 點擊視窗右上角關閉（`×`）會將 Chorus 隱藏至右下角系統匣，讓 OBS 歌詞持續運作；點擊系統匣圖示可喚回視窗，右鍵選擇 **離開** 即可完全結束。

### 方式二：安裝版或免安裝背景版
- **`Chorus-v<version>-Setup.exe`**：標準 Windows 安裝程式（啟動後駐留系統匣，控制面板網址 `http://127.0.0.1:6727/control`）。
- **`Chorus-v<version>-portable.zip`**：解壓縮即可使用的可攜版，直接執行 `Chorus.exe`。

---

## 支援的播放器與歌詞來源

**支援的播放器（Windows SMTC）：**
Spotify、Apple Music / iTunes、YouTube Music、網易雲音樂、QQ 音樂、酷狗音樂、酷我音樂、Deezer、foobar2000、MusicBee、AIMP、VLC、mpv、Chrome / Edge / Firefox 等任何支援 Windows 系統媒體控制的應用程式。

**內建歌詞來源：**
| 來源 | 特色 | 逐字卡拉 OK | 翻譯 |
|---|---|:---:|:---:|
| **LRCLIB** | 開源社群同步歌詞庫，歐美曲庫最全 | — | — |
| **網易雲音樂** | 華語與日韓曲庫豐富 | YRC | 支援 |
| **QQ 音樂** | 華語與日韓涵蓋極廣（`u6` musicu + smartbox） | QRC | 支援 |
| **酷狗音樂** | 華語與日韓補充來源 | KRC | — |
| **汽水音樂** | 抖音系曲庫 | 逐字 | 支援 |

---

## 從原始碼執行與建置

需要 Windows 10/11 與 **Node.js ≥ 22**（僅建置 WPF 桌面殼時需要 **.NET 6 SDK**）。

```powershell
# 直接啟動本機服務
npm start

# 執行全部 8 套自動化測試
npm run test:all

# 安裝打包建置相依套件（postject、rcedit、innosetup-compiler）
npm install

# 建置獨立引擎（build/Chorus/Chorus.exe）
npm run build:exe

# 建置單檔桌面應用程式（dist/ChorusDesktop.exe）
npm run build:desktop

# 建置 Windows 安裝程式（build/Chorus-v<version>-Setup.exe）
npm run build:installer
```

---

## 資料與設定

所有執行期資料均儲存在程式同層的 `data/` 資料夾（若安裝於 `Program Files` 則儲存於 `%LOCALAPPDATA%\Chorus\data`）：
- `data/config.json` — 全域設定（平台、歌詞來源、樣式、主題色、語言、連接埠）
- `data/cache/` — 本機歌詞快取與手動指定紀錄
- `data/history.json` — 最近播放紀錄
- `data/logs/` — 服務與 SMTC 橋接紀錄

---

## 致謝

- [smtc-bridge](https://github.com/nuttylmao/smtc-bridge) — Windows SMTC 橋接架構參考
- [tosu-lyrics](https://github.com/HollisMeynell/tosu-lyrics) — 三行捲動歌詞與時間軸設計靈感
- [AF-Media-Bar](https://github.com/Fervent-Tempo/AF-Media-Bar) — 多來源評分與逐字歌詞策略參考

## 授權條款

[MIT](LICENSE)
