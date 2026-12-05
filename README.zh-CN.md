<div align="center">

<a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.zh-TW.md">繁體中文</a>

<img src="assets/chorus-banner.png" alt="Chorus — 面向 OBS 的 Windows 实时歌词叠加层" width="720">

**面向 OBS 的 Windows 实时歌词与正在播放卡片叠加层。**

通过 Windows 系统媒体控制（SMTC）实时读取当前播放曲目与进度，并行检索五大歌词源（支持逐字卡拉 OK 时间轴与译文），以单文件桌面应用提供透明、即改即生效的 OBS 浏览器源。

[![Platform](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-0078D4?logo=windows&logoColor=white)](https://github.com/wixicle727/Chorus)
[![Node](https://img.shields.io/badge/node-%E2%89%A522-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Dependencies](https://img.shields.io/badge/运行时依赖-0-brightgreen)](https://github.com/wixicle727/Chorus)
[![OBS](https://img.shields.io/badge/OBS-浏览器源-302E31?logo=obsstudio&logoColor=white)](https://obsproject.com/)
[![License](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

```
Windows SMTC  →  内置 SMTC 桥  →  Chorus  →  OBS 浏览器源
                 (端口 5000)      (端口 6727)
```

</div>

> [!NOTE]
> **无需账号、无需 API Key、无云端服务，也无需安装 Node.js 或 .NET。**
> 在 [Releases 页面](https://github.com/wixicle727/Chorus/releases) 下载单个 **`ChorusDesktop.exe`** 双击即可运行。桌面窗口、系统托盘、核心引擎与 SMTC 桥接全部内置在单个可执行文件中，配置与缓存统一保存在同目录的 `data/` 文件夹内。

---

## 核心特性

| | |
|---|---|
| 🖥️ **单文件桌面客户端** | 原生 WPF + WebView2 窗口，配备无边框 Material 3 Expressive 标题栏与胶囊式窗口按钮（最小化到任务栏、关闭隐藏到托盘、点击托盘呼出窗口），开箱即用。 |
| 🎨 **Material 3 Expressive 与动态主题色** | 参考现代 Android 设计的控制面板，支持 **Material You** 动态主题取色（默认天蓝色，内置 6 套预设与自定义取色）及深浅色模式，标题栏实时联动变色。 |
| ✨ **首次启动引导向导** | 新用户 4 步快速上手：语言与主题色 → 音乐平台 → 歌词来源与主源 → 歌词显示风格，随时可在“应用设置”中重新运行。 |
| 🪟 **三种歌词显示风格** | **纯色实心**、**半透明（彩色填充）**、**真半透明（纯白填充）**，背景完全透明，完美融入直播画面。 |
| 🎤 **逐字卡拉 OK 与封面取色** | 支持 **QQ 音乐（QRC）**、**网易云音乐（YRC）**、**酷狗音乐（KRC）** 与 **汽水音乐** 逐字时间轴，卡拉 OK 填充色可选固定颜色或自动从当前专辑封面提取鲜明主色。 |
| ⚡ **高速多源并行匹配** | 同时查询 **LRCLIB**、**网易云音乐**、**QQ 音乐**、**酷狗**、**汽水音乐**，自动原唱加权与翻唱/伴奏降权、强匹配快速收尾与本地磁盘缓存。 |
| 💿 **正在播放卡片叠加层** | 独立 OBS 浏览器源（`/nowplaying`），提供磨砂玻璃 / 封面取色 / 高斯模糊底板、圆角封面、滚动歌名与实时进度条。 |
| 🌏 **原生多语言界面** | 完整支持 English、简体中文与繁體中文，控制面板、引导向导与两个叠加层同步切换。 |
| 🔒 **纯本地运行与安全加固** | 仅监听本机回环（`127.0.0.1`），内置 CSRF / 路径穿越防护、原子文件写入与零遥测上报。 |

---

## 快速上手

### 方式一：单文件桌面版（推荐）
1. 前往 [Releases 页面](https://github.com/wixicle727/Chorus/releases) 下载 **`ChorusDesktop.exe`**。
2. 放入任意可写目录后双击启动。
3. 按首次启动引导完成 **4 步设置**（语言与主题色 → 听歌平台 → 歌词来源 → 歌词风格）。
4. 在 OBS Studio 中点击 **来源 → + → 浏览器**：
   - **歌词叠加层**：`http://127.0.0.1:6727/overlay`（推荐尺寸 **`1200 × 300`**）
   - **正在播放卡片** *(可选)*：`http://127.0.0.1:6727/nowplaying`（推荐尺寸 **`600 × 140`**）
   - 请保持 **“不可见时关闭源”处于未勾选状态**，确保切换场景时歌词即时就绪。

> [!TIP]
> 点击窗口右上角关闭（`×`）会将 Chorus 隐藏至右下角系统托盘，保持 OBS 歌词继续运行；点击托盘图标可重新打开窗口，右键选择 **退出** 可彻底关闭。

### 方式二：安装版或绿色无窗口版
- **`Chorus-v<version>-Setup.exe`**：标准 Windows 安装程序（启动后驻留托盘，控制面板地址 `http://127.0.0.1:6727/control`）。
- **`Chorus-v<version>-portable.zip`**：解压即用的绿色便携包，直接运行 `Chorus.exe`。

---

## 支持的播放器与歌词源

**支持的播放器（Windows SMTC）：**
Spotify、Apple Music / iTunes、YouTube Music、网易云音乐、QQ 音乐、酷狗音乐、酷我音乐、Deezer、foobar2000、MusicBee、AIMP、VLC、mpv、Chrome / Edge / Firefox 等所有支持 Windows 系统媒体控制的软件。

**内置歌词来源：**
| 来源 | 特点 | 逐字卡拉 OK | 译文 |
|---|---|:---:|:---:|
| **LRCLIB** | 开源社区同步歌词库，欧美曲库最全 | — | — |
| **网易云音乐** | 华语与日韩曲库丰富 | YRC | 支持 |
| **QQ 音乐** | 华语与日韩覆盖极广（`u6` musicu + smartbox） | QRC | 支持 |
| **酷狗音乐** | 华语与日韩补充源 | KRC | — |
| **汽水音乐** | 抖音系曲库 | 逐字 | 支持 |

---

## 从源码运行与构建

需要 Windows 10/11 及 **Node.js ≥ 22**（仅构建 WPF 桌面壳时需要 **.NET 6 SDK**）。

```powershell
# 直接启动服务
npm start

# 运行全部 8 套自动化测试
npm run test:all

# 安装打包构建依赖（postject、rcedit、innosetup-compiler）
npm install

# 构建独立引擎（build/Chorus/Chorus.exe）
npm run build:exe

# 构建单文件桌面客户端（dist/ChorusDesktop.exe）
npm run build:desktop

# 构建 Windows 安装程序（build/Chorus-v<version>-Setup.exe）
npm run build:installer
```

---

## 数据与配置

所有运行数据均保存在程序同级的 `data/` 目录（若安装在 `Program Files` 则保存于 `%LOCALAPPDATA%\Chorus\data`）：
- `data/config.json` — 全局设置（平台、歌词源、样式、主题色、语言、端口）
- `data/cache/` — 本地歌词缓存与手动指定记忆
- `data/history.json` — 最近播放记录
- `data/logs/` — 服务与 SMTC 桥接日志

---

## 致谢

- [smtc-bridge](https://github.com/nuttylmao/smtc-bridge) — Windows SMTC 桥接架构参考
- [tosu-lyrics](https://github.com/HollisMeynell/tosu-lyrics) — 三行滚动歌词与时间轴设计灵感
- [AF-Media-Bar](https://github.com/Fervent-Tempo/AF-Media-Bar) — 多源评分与逐字歌词策略参考

## 开源协议

[MIT](LICENSE)
