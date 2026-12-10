# Nckik′s music（v1.7.3）

这是一个基于 **Electron 33 + 原生 C++20 WASAPI 引擎** 的 Windows 单界面桌面音乐播放器：左侧封面 + 右侧逐字歌词 + 单个统一播放列表，同时管理本地无损曲库与 **网易云音乐 / QQ 音乐 / 哔哩哔哩 / 酷狗音乐** 四个在线来源。

- **开源治理与规划文档**：[更新日志](CHANGELOG.md) · [v1.6–v2.0 升级路线](docs/v2.0-roadmap.md) · [贡献指南](CONTRIBUTING.md) · [安全说明](SECURITY.md) · [第三方组件与字体许可](THIRD_PARTY_NOTICES.md) · [MIT License](LICENSE)
- **安装包下载**：前往 [GitHub Releases](https://github.com/AA1IMB/Nckik-music/releases) 下载 `NckiksMusic-Setup-<version>.exe`（安装版）或 `NckiksMusic-Portable-<version>.exe`（免安装版）。
- **只看怎么使用**：可直接跳到文末的 [用户使用说明](#附录用户使用说明v173)。

---

## 核心特性（截至 v1.7.3）

- **二级分栏设置、跨端自定义主题、本机导入字体与 3D 封面动效**：点击设置打开居中宽幅二级界面（左端竖排 5 分类、右端独立滚动，QQ 音乐与酷狗音乐独立白色圆角卡片）；「外观」内置 5 档预设、主色策略（封面/固定/灰阶）、圆角/光晕/模糊/字号缩放、系统字体栈与本机 `.ttf/.otf/.woff2/.woff` 字体导入、本机背景图、悬停触发的 **3D 封面倾斜与动态高光**及 `.nckik-theme.json` 导入导出（自动双边对比度护栏、禁止 raw CSS 注入）。
- **全链路自由组合音乐律动（混音 + WASAPI 独占双通路）**：支持「氛围呼吸（整屏双光晕 + 封面后方呼吸光团 + 鼓点快起慢落包络）」「极简频谱（居中紧凑 / 与窗口等宽的控件下层背景通栏双模式，支持 `50%–200%` 大小/高度与 `10%–100%` 频谱不透明度调节）」「封面微光环」三特效自由多选叠加；混音按需走原生 Web Audio `AnalyserNode`，WASAPI 独占走 `nckik-audio.exe` 只读零分配 16 段遥测（严守 100% 位完美直通），暂停、窗口隐藏与低动效模式自动休眠。
- **统一播放列表与跨源自定义歌单（S1）**：本地音频与四大在线平台混排进同一队列；支持跨源红心收藏、最近播放（200 首）、自定义歌单增删改查、拖拽排序、「下一首播放」插队，以及 `.nckik-pl.json` / `.m3u8` / `.m3u` 导入导出。
- **灰歌与短时试听跨源匹配（S2）**：支持设置开启自动跨源匹配（当网易云曲目不可播或仅 30 秒试听时自动验证并切换至其他可用音源完整流），也支持在音质浮窗内手动搜索换源与一键还原原源，并保留原曲收藏、历史、歌词偏移与 WASAPI 独占衔接。
- **脱敏备份与局域网二维码互传**。在「设置 → 存储 → 数据备份与迁移」可通过文件或一次性二维码传输 `.nckik-backup.json` 与 `.nckik-theme.json`。导出自动剥离账号凭据和本机素材路径，接收端先预览，再确认合并、覆盖或应用主题。本地曲目可通过内容元数据指纹跨机重绑。
- **本地无损整轨 CUE 分轨**。将 `.cue` 和关联音频放在同一目录后导入，曲库会展开分轨并隐藏重复的裸整轨。支持 UTF-8、GB18030、专辑与分轨 ReplayGain、逐轨收藏和备份。混音与 WASAPI 独占按分轨区间播放和定位。
- **WASAPI USB 独占直通 + 原生双缓冲 Gapless**。内置 C++20 原生引擎 `nckik-audio.exe`（`1.7.3`，`397.5 KB`），支持本地无损和认证回环代理在线流。100% 音量下自动实现 Bit-Perfect 位完美直通，同规格曲目支持零间隙无缝衔接。
- **ReplayGain 响度均衡与音质管理**：支持 Vorbis / ID3v2 ReplayGain 标签解析、单曲 / 专辑模式、预增益与峰值防削波（独占 100% 音量时自动旁路以保位完美）；支持跨源统一音质切换（含网易云与 QQ 音乐 `F000` FLAC 无损）。
- **歌词与多形态交互**：支持 LRC / YRC 逐字高亮与外文双语翻译、本地曲目一键在线配词写旁挂 `.lrc`、哔哩哔哩曲目在线自动配词（网易云优先、QQ 音乐匿名补位，支持手动换词/绑定与清除）、置顶桌面悬浮歌词（穿透锁、配色/字号/双行预览、长句按进度横向滚动、最小化或托盘后台时钟续播）、迷你模式（`M`）、自定义全局快捷键、Windows 文件关联、监控目录增量同步及 GitHub 应用内自动检查更新。
- **桌面模块化与四音源契约**。主进程与渲染进程按职责拆分。四个在线音源统一使用 `SourceProvider` 契约与依赖注入，复用搜索、歌单、取流和歌词接口。
- **零依赖跨平台共享核心与黄金向量**。歌词解析、ReplayGain、歌单与备份编解码、队列与换源、NOAA 日出日落、Palette 取色、CUE 分轨和 `ThemeSchema v1` 均位于无宿主依赖的 [`player/core/`](player/core/)（UMD / CommonJS 双兼容），并配套 7 份语言无关黄金测试向量与 GitHub Actions CI。 [黄金测试向量](player/core/fixtures/)

---

## 1. 环境要求

| 依赖 | 版本要求 | 说明 |
| --- | --- | --- |
| Windows | 10 / 11 x64 | 桌面端运行时与原生 WASAPI 引擎仅在 Windows 验证（`player/core/` 与 `accounts/` 单测跨平台可跑） |
| Node.js | **20 LTS 或 22+**（推荐 22.12+） | 安装依赖、编译 TypeScript 账号模块、运行测试与打包 |
| Python | 3.8+ | **仅**在重新生成应用图标时需要（`player/tools/make-ico.py`） |
| Visual Studio / MSVC | C++20 x64 工具链（可选） | **仅**在修改 `player/native-audio/nckik_audio.cpp` 时需要；仓库已附带编译好的 `player/bin/nckik-audio.exe` |

不需要全局安装 Electron：依赖装在 `player/node_modules/` 中。

---

## 2. 快速运行

```powershell
git clone https://github.com/AA1IMB/Nckik-music.git
cd Nckik-music/player

# 1) 安装依赖
npm ci

# 2) 编译 TypeScript 账号模块（产物在 accounts/dist/）
npx tsc -p tsconfig.accounts.json

# 3) 启动播放器
npm start
```

> 在 Windows 本机也可直接在仓库根目录右键运行 `启动开发版.ps1`（自动清理 `ELECTRON_RUN_AS_NODE` 并注入 `--no-sandbox` 与隔离临时目录）。

---

## 3. 测试与回归验证

### 3.1 纯 Node 测试（无需桌面窗口）

```powershell
cd player
npx tsc -p tsconfig.accounts.json --noEmit
npx tsc -p tsconfig.accounts.json
node tools/test-core.mjs       # 共享核心零依赖边界与黄金向量 410 项单测
node tools/test-accounts.mjs   # 账号抽象与凭据存储 76 项单测
node tools/test-sources.mjs    # 四音源契约与依赖注入
node tools/test-lan-transfer.mjs # 一次性二维码协议、脱敏和确认导入
node tools/test-cue.mjs        # CUE 解码、分轨、计时与目录同步
```

推送到 `main` 或提交面向 `main` 的 PR 时，GitHub Actions 会运行 JavaScript 语法检查、TypeScript 类型检查与上述五套纯 Node 测试。 [CI 配置](.github/workflows/ci.yml)

### 3.2 Electron 桌面端回归探针

仓库在 `player/demo/` 下维护自动化集成探针（隔离 `userData`，不污染本机日常配置）：

```powershell
cd player
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue

node node_modules/electron/cli.js --no-sandbox demo/probe-p0.js
node node_modules/electron/cli.js --no-sandbox demo/probe-exclusive.js
node node_modules/electron/cli.js --no-sandbox demo/probe-playmode.js
node node_modules/electron/cli.js --no-sandbox demo/probe-playlist.js
node node_modules/electron/cli.js --no-sandbox demo/probe-lyric.js
node node_modules/electron/cli.js --no-sandbox demo/probe-lyric-tr.js
node node_modules/electron/cli.js --no-sandbox demo/probe-p1.js
node node_modules/electron/cli.js --no-sandbox demo/probe-p2.js
node node_modules/electron/cli.js --no-sandbox demo/probe-thumbar.js
node node_modules/electron/cli.js --no-sandbox demo/probe-edge.js
node node_modules/electron/cli.js --no-sandbox demo/probe-updater.js
node node_modules/electron/cli.js --no-sandbox demo/probe-quality-ui.js
node node_modules/electron/cli.js --no-sandbox demo/probe-brand.js
node node_modules/electron/cli.js --no-sandbox demo/probe-v14-batch-a.js
node node_modules/electron/cli.js --no-sandbox demo/probe-v14-batch-b.js
node node_modules/electron/cli.js --no-sandbox demo/probe-v15-batch-a.js
node node_modules/electron/cli.js --no-sandbox demo/probe-v16.js
node node_modules/electron/cli.js --no-sandbox demo/probe-v17.js
```

v17 专项探针覆盖渲染模块与界面契约、局域网二维码备份和主题双向传输，以及 CUE 混音播放、分轨收藏和原生 WASAPI 裁剪。WASAPI 裁剪实测需要可用的位完美独占输出设备。

**v1.6.1 回归基线**：`test-core 366/366`、`test-accounts 76/76`、`p0 19/19`、`exclusive 25/25`、`playmode 50/50`、`playlist 53/53`、`lyric 46/46`、`lyric-tr 32/32`、`p1 22/22`、`p2 19/19`、`thumbar 22/22`、`edge 19/19`、`updater 20/20`、`quality-ui 39/39`、`brand 23/23`、`v14-batch-a 48/48`、`v14-batch-b 60/60`、`v15-batch-a 91/91`、`v16 142/142`（合计 **1,172/1,172 PASS**）。

> 运行探针前请确保没有残留的 `electron.exe` / `nckik-audio.exe` 进程，避免单实例锁或音频设备争用导致误报。

---

## 4. 目录结构

```text
Nckik-music/
├─ .github/workflows/ci.yml        GitHub Actions CI（语法、TS、五套纯 Node 测试）
├─ player/                         桌面应用本体
│  ├─ core/                        零依赖、跨平台共享核心（UMD / CommonJS）
│  │  ├─ lyrics.js                 LRC/YRC 解析、翻译对齐、活跃行与逐字进度
│  │  ├─ replaygain.js             ReplayGain 标签解析与防削波增益计算
│  │  ├─ playlist-codec.js         歌单编解码、user-lists v2 规范化与脱敏备份合并
│  │  ├─ queue.js                  试听判定、换源候选打分与洗牌/播放模式索引计算
│  │  ├─ solar.js                  基于经纬度的本地离线 NOAA 日出日落计算
│  │  ├─ palette.js                封面主色加权提取与双边 WCAG 对比度算法
│  │  ├─ theme.js                  ThemeSchema v1 主题/律动规范化、预设与编解码
│  │  ├─ cue.js                    CUE 分轨解析与本地曲目标识
│  │  └─ fixtures/                 7 份语言无关跨端黄金测试向量（不打入 app.asar）
│  ├─ main.js                      Electron 主进程启动、单实例和模块接线
│  ├─ main/                        7 个主进程模块，涵盖协议、曲库、窗口、IPC、备份与局域网互传
│  ├─ sources/                     四音源适配器与 SourceProvider 注册表
│  ├─ preload.js                   contextBridge 白名单接口（window.api）
│  ├─ storage.js                   配置与进度分离落盘、批量原子写入与缓存目录管理
│  ├─ updater.js                   GitHub Releases 双通道自动检查更新与安装
│  ├─ desktop-lyric.js             置顶桌面悬浮歌词独立窗口与后台时钟同步
│  ├─ thumbar.js / tray.js         Windows 任务栏缩略图控播、进度条与系统托盘菜单
│  ├─ audio-exclusive.js           WASAPI 独占原生子进程桥接（懒启动 / RPC / 崩溃恢复）
│  ├─ exclusive-proxy.js           在线音源认证回环微代理（Range + 403 自动换链）
│  ├─ netease.js / bilibili.js / bilibili-qr.js
│  ├─ upstream-library.js / upstream-meta.js / stream-resolve.js
│  ├─ native-audio/                C++20 WASAPI Exclusive + Gapless 引擎源码（build.ps1）
│  ├─ bin/nckik-audio.exe          预编译原生音频引擎 v1.7.3
│  ├─ renderer/                    原生 JS 无框架渲染层（index.html / app.css / app.js / p2.js）
│  │  └─ modules/                  9 个渲染模块，涵盖状态、主题、歌词、曲库、歌单、音源、播放与设置
│  ├─ accounts/                    TypeScript 账号模块与 src/sourceContract.ts（src/ -> dist/）
│  ├─ tools/                       核心、账号、音源、局域网、CUE 测试及图标生成脚本
│  ├─ demo/                        Electron 自动化回归探针（probe-*.js）与 mock 服务
│  └─ package.json                 依赖清单与 electron-builder 打包配置
├─ docs/
│  ├─ v2.0-roadmap.md              v1.6.0 → v2.0.0 双端（Windows + Android Kotlin）升级路线
│  ├─ manual/                      用户使用说明插图（fig1.jpg – fig6.jpg）
│  └─ archive/                     历史开发手记、审查报告与旧版文档归档（0.4.0 – v1.3.0）
├─ LICENSE                         MIT 开源协议
├─ CHANGELOG.md                    版本更新日志
├─ CONTRIBUTING.md                 开发与贡献指南
├─ SECURITY.md                     安全披露与凭据脱敏说明
├─ THIRD_PARTY_NOTICES.md          第三方依赖许可与内置字体过渡声明
├─ 音乐播放器设计方案.md            主线架构与逐版本变更记录（§14 起）
└─ 启动开发版.ps1 / 启动播放器.bat
```

详细代码定位与贡献规范请参阅 [CONTRIBUTING.md](CONTRIBUTING.md)。

---

## 5. 环境常见问题（Windows）

1. **`ELECTRON_RUN_AS_NODE=1` 导致无法启动**：Electron 会退化为纯 Node 并报 `bad option: --no-sandbox`。启动前执行 `Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue`。
2. **受限权限下 Chromium 沙箱报错**：开发运行与探针一律附加 `--no-sandbox` 参数。
3. **修改 `player/accounts/src/` 后不生效**：运行时加载的是 `accounts/dist/`，需重新执行 `npx tsc -p tsconfig.accounts.json`。
4. **重新编译原生音频引擎**：从 Visual Studio x64 开发者 PowerShell 运行 `./player/native-audio/build.ps1`。

---

## 6. 构建安装包

```powershell
cd player
npx tsc -p tsconfig.accounts.json
$env:CSC_IDENTITY_AUTO_DISCOVERY = 'false'   # 无代码签名证书时关闭自动查找
npm run dist
```

产物输出到 `player/dist/`：
- `NckiksMusic-Setup-<version>.exe`（NSIS 安装包）
- `NckiksMusic-Portable-<version>.exe`（单文件免安装版）
- `win-unpacked/`（解包目录）

> **注意**：`package.json` 中的 `productName` 必须保留 ASCII 撇号 `"Nckik's music"`（以兼容 NSIS 卸载器文件名），界面标题仍显示品牌写法 `Nckik′s music`。

---

## 7. 运行时数据位置

| 路径 | 内容 |
| --- | --- |
| `%APPDATA%\NckiksMusic\settings.json` | 主题、音量、歌词偏移、全局快捷键、桌面歌词、监控目录、上游网关等设置 |
| `%APPDATA%\NckiksMusic\user-lists.json` | 跨源红心收藏、最近播放历史、跨源自定义歌单与换源映射（v2 结构） |
| `%APPDATA%\NckiksMusic\playpos.json` | 播放期间高频保存的当前曲目与进度锚点 |
| `%APPDATA%\NckiksMusic\library.json` | 本地曲库索引 |
| `%APPDATA%\NckiksMusic\accounts.bin` | 各平台登录凭据（经 Windows DPAPI / `safeStorage` 加密） |
| `%APPDATA%\NckiksMusic\identity.json` | 当前选中的音源账号标识 |
| `%APPDATA%\NckiksMusic\Cache\` | Chromium 媒体/网络缓存与更新安装包（可在设置页自定义目录） |
| `%APPDATA%\NckiksMusic\Partitions\<name>\` | 各平台官方网页扫码独立会话 |
| `%APPDATA%\NckiksMusic\crash.log` / `*.log` | 崩溃与功能诊断日志 |

---

## 附录：用户使用说明（v1.7.3）

> 版本 **1.7.3** | Windows 10 / 11（64 位） | 本地无损整轨分轨 + 四大在线音源 + WASAPI USB 独占直通 + 局域网互传

### 1. 软件简介

Nckik′s music 是一款极简单界面的 Windows 桌面音乐播放器：

- **本地无损与自动监控**：支持 MP3 / FLAC / WAV / M4A / AAC / OGG / OPUS 拖拽导入、关联扩展名双击直接播、自动读取内嵌封面/歌词/ReplayGain 与同目录旁挂 `.lrc`；可配置监控目录实现增量同步与失效曲目清理。
- **二级分栏设置、自定义主题、3D 封面与多特效音乐律动**：点击设置打开居中分栏界面（左端竖排分类、右端独立展示）；支持 5 档主题预设、主色策略、圆角/光晕/模糊/字号缩放、导入本机字体（`.ttf/.otf/.woff2/.woff`）、本机背景图、悬停触发的 **3D 封面倾斜**与 `.nckik-theme.json` 分享，以及混音与独占均支持的三特效自由组合音乐律动（氛围呼吸 / 居中紧凑或整窗等宽背景通栏极简频谱（可调高度与频谱不透明度） / 封面微光环）。
- **多音源统一队列与自定义歌单**：集成网易云音乐、QQ 音乐、哔哩哔哩（含多 P 合集）、酷狗音乐；可将本地曲目与各平台曲目混编进同一个播放列表或跨源自定义歌单，支持拖拽排序与 `.nckik-pl.json` / `.m3u8` 导入导出。
- **灰歌 / 试听自动与手动换源**：设置中开启「灰歌与试听自动跨源匹配」后，遇到平台下架灰歌或 30 秒试听片段会自动匹配其他音源完整版；也可随时在音质浮窗内手动搜源切换或还原原源。
- **USB 独占与无缝衔接**：开启「WASAPI 独占」后，本地与在线音源均按原始采样率/位深直通 DAC；100% 音量进入 Bit-Perfect 旁路直通，同规格曲目支持原生双缓冲 Gapless 零间隙衔接。
- **桌面悬浮歌词与轻量交互**：支持独立置顶透明桌面歌词（最小化/托盘后持续推进）、鼠标穿透锁定、紧凑迷你模式（`M`）、全局快捷键自定义、系统托盘与任务栏缩略图三键。
- **脱敏备份迁移**。在「设置 → 存储 → 数据备份与迁移」选择数据备份或当前主题，点击「局域网发送」或「局域网接收」，再用同一局域网内的设备扫码。接收端先显示摘要，确认后才应用。备份可迁移红心、历史、自建歌单、换源映射和安全的主题与设置字段。

![图 1 启动后的主界面](docs/manual/fig1.jpg)

### 2. 安装与卸载

#### 安装版（推荐）
1. 下载 `NckiksMusic-Setup-1.7.3.exe`。 [GitHub Releases](https://github.com/AA1IMB/Nckik-music/releases)
2. 双击安装（**无需管理员权限**，建议普通权限运行以正常使用任务栏缩略图控制按钮）；若系统提示「SmartScreen 已保护你的电脑」，点击「更多信息 → 仍要运行」即可（安装包未做商业代码签名）。
3. 可通过 Windows「设置 → 应用 → 已安装的应用」卸载，卸载不删除 `%APPDATA%\NckiksMusic` 中的歌单与曲库数据。

#### 免安装版
1. 下载 `NckiksMusic-Portable-1.7.3.exe`，放到任意独立目录后双击运行。删除文件即可卸载。

![图 2 安装向导与桌面快捷方式](docs/manual/fig2.jpg)

### 3. 界面、快捷键与设置概览

![图 3 主界面各区域标注](docs/manual/fig3.jpg)

- **常用窗口快捷键**：`Space` 播放/暂停、`←/→` 快退/快进 5 秒、`F` 红心收藏、`L` 显隐歌词、`M` 迷你模式、`R` 切换播放模式、`F11` 全屏、`Ctrl + O` 导入本地文件、`Esc` 关闭浮窗或抽屉。
- **全局快捷键**（可在「设置 → 快捷键」自定义录制）：默认 `Ctrl+Alt+P` 播停、`Ctrl+Alt+←/→` 切歌、`Ctrl+Alt+↑/↓` 音量、`Ctrl+Alt+L` 桌面歌词鼠标穿透锁。
- **播放列表与跨源歌单**：点击左下角列表按钮打开播放队列，支持拖拽排序与整单载入；打开左侧「曲库抽屉」可管理自建跨源歌单，点击曲目行按钮可快速加入指定歌单。
- **音质与换源浮窗**：点击底部音质按钮切换在线音质档位（含 QQ 音乐 `F000` FLAC 无损）及硬件直通信息；在线曲目可在此展开「换源匹配」手动检索或还原原源。
- **设置二级界面分组**。左侧保留外观、账号、播放、存储、更新五类，右侧展示当前板块。「外观」包含主题预设、本机字体、背景图与音乐律动。「存储」包含缓存目录、监控目录、备份文件导入导出和局域网二维码互传。

![图 4 播放列表面板](docs/manual/fig4.jpg)

![图 5 账号下拉与曲库面板](docs/manual/fig5.jpg)

![图 6 设置页与功能选项](docs/manual/fig6.jpg)

### 4. 在线音源与使用须知

- **账号权限**：各平台通过官方网页/移动端扫码通道登录，凭据使用 Windows DPAPI 加密保存在本机；VIP / 版权限制由各平台账号权益决定，软件不提供任何绕过或破解。
- **酷狗上游网关**：如需增强酷狗在线解析，可在「设置 → 播放账号 → 酷狗卡片」配置合规自建上游网关地址。
- **问题排查与反馈**：提交 Issue 时请附带「设置 → 关于」中的版本号及 `%APPDATA%\NckiksMusic\crash.log`（请勿在公开 Issue 中粘贴任何个人 Cookie 或 Token）。

### 5. 免责与许可

- 本项目源码按 [MIT License](LICENSE) 开源，仅限个人学习与日常本地/合法在线音频播放使用，请勿用于商业分发或侵犯第三方版权/授权资产的行为。关于第三方依赖与字体授权限制详情见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
