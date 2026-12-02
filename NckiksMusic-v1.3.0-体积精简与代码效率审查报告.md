# NckiksMusic v1.3.0 体积精简与代码效率审查报告

**审查日期**：2026-12-02（UTC+8）  
**审查基线**：`main@5a4210d`（`v1.3.0`）+ 2026-12-01 工作区未提交优化与并发修复（仅只读静态审查与实测统计，**未修改任何业务代码**）  
**核心约束**：严格保持现有全部功能、行为语义与 442 项探针回归基线不变（包括 WASAPI 独占 100% 整数直通、不改写 DAC 硬件主音量、无缝衔接时钟一致性与关窗原子落盘语义）。

---

## 一、程序体积与代码规模基线

基于当前仓库 `release/`、`player/dist/win-unpacked/` 与 `player/package.json` 的实际构成测量结果如下。

### 1.1 分发包与安装解压体积拆解

| 产物 / 组成部分 | 当前体积 | 占比 / 备注 |
| --- | ---: | --- |
| `release/NckiksMusic-Setup-1.3.0.exe`（NSIS 安装包） | **88.83 MB** | 默认 `compression: "normal"` |
| `release/NckiksMusic-Portable-1.3.0.exe`（免安装单文件） | **81.93 MB** | 默认 `compression: "normal"` |
| `player/dist/win-unpacked/`（安装后磁盘占用） | **275.23 MB** | 构成见下表 |

**`win-unpacked/`（275.23 MB）核心大头拆解：**

| 文件 / 目录 | 未压缩体积 | 压缩后实占估算（Brotli q6 实测） | 说明 |
| --- | ---: | ---: | --- |
| `Nckik's music.exe`（Electron 33.4.11 主程序） | 180.04 MB | ~55–60 MB | Chromium + V8 + Node 运行时本体 |
| `locales/`（共 **55** 个 `.pak` 语言包） | **40.25 MB** | **~9.7 MB** | 仅 `zh-CN.pak`（484.7 KB）+ `en-US.pak`（478.9 KB）= **0.94 MB**；其余 **53 个未用语言包占 39.31 MB（压缩后 9.48 MB）** |
| `icudtl.dat` | 9.98 MB | ~3.5 MB | ICU 国际化数据（Electron 依赖） |
| `LICENSES.chromium.html` | 8.75 MB | **0.17 MB** | 开源合规声明文本（压缩率极高，不可随意删除） |
| `libGLESv2.dll` + `libEGL.dll` | 8.50 MB | — | ANGLE 图形渲染库 |
| `resources/`（业务代码 + 资源 + 原生引擎） | **7.29 MB** | — | 其中 `app.asar` 6.42 MB、`app.asar.unpacked` 0.58 MB、`bin/nckik-audio.exe` 0.35 MB、`elevate.exe` 0.10 MB |
| `resources.pak` + `chrome_*_percent.pak` | 5.85 MB | — | Chromium 内置资源 |
| `vk_swiftshader.dll` + `vulkan-1.dll` | 6.13 MB | — | 软件光栅化 Vulkan 回退库 |
| `d3dcompiler_47.dll` | 4.69 MB | — | Direct3D 着色器编译器 |
| `ffmpeg.dll` | 2.79 MB | — | Chromium 媒体解码库（共享模式 `<audio>` 依赖） |

### 1.2 `resources/app.asar`（6.42 MB / 解包 6.94 MB）内部拆解

| 组成项 | 大小 | 占比 | 审计观察 |
| --- | ---: | ---: | --- |
| `assets/fonts/PingFangSC-Medium.woff2` | **5,185.6 KB（5.06 MB）** | **74.8%** | WOFF2 已内置 Brotli 压缩，**压缩后仍为 5.06 MB（1:1 计入安装包）** |
| `node_modules/`（16 个生产依赖包，含 unpacked） | 970.4 KB | 14.0% | `music-metadata` 381.7 KB、`qrcode-generator` 208.1 KB、`ws` 134.9 KB、`file-type` 85.5 KB、`strtok3` 54.0 KB 等 |
| `renderer/`（原生 JS/CSS/HTML，未压缩） | 370.4 KB | 5.3% | `app.js` 254.7 KB（6,498 行）、`app.css` 56.7 KB、`index.html` 24.3 KB、`p2.js` 16.3 KB、`accpanel.js` 13.9 KB |
| 主进程源码（`main.js` 等 14 个 JS，未压缩） | 290.9 KB | 4.2% | `main.js` 95.9 KB（2,309 行）、`netease.js` 39.4 KB、`bilibili.js` 27.5 KB 等 |
| `accounts/dist/`（TS 编译产物） | 116.6 KB | 1.7% | 包含未被运行时引用的 `accounts/dist/renderer/accountPanel.js` |

---

## 二、体积精简可行技术路径（保持功能不变）

按「短期 Electron 体系内立即可行」与「长期跨框架质变」分为两条路线。

### 路线 A：Electron 体系内精简（零/低风险，保留全部既有架构与探针）

| 序号 | 技术方案 | 目标对象与位置 | 预计缩减（解压 / 安装包） | 风险与注意事项 |
| :---: | --- | --- | --- | --- |
| **S1** | **裁剪未用 Chromium 语言包** | `player/package.json` 增加 `electronLanguages: ["zh-CN", "en-US"]`（或配合 `afterPack` 钩子过滤 `locales/` 仅保留 `zh-CN.pak`、`en-US.pak`） | 解压 **-39.31 MB**<br>安装包 **-7 ~ -9.5 MB** | **极低风险**。本软件仅中文/英文界面，其余 53 种语言包（如 `af.pak`、`kn.pak`、`sw.pak` 等）完全不会被加载。 |
| **S2** | **开启最高级别安装器压缩** | `player/package.json` 的 `build` 中显式配置 `"compression": "maximum"` | 解压 0 MB<br>安装包 **-5 ~ -10 MB** | **零运行时风险**。仅打包耗时增加约 20–40 秒，NSIS/Portable 使用更强 LZMA2 压缩字典；安装/启动解压耗时略增但体验几乎无感。 |
| **S3** | **内嵌字体子集化（推荐）或改用系统字体** | `player/assets/fonts/PingFangSC-Medium.woff2` 与 `player/renderer/app.css:1-14` | **子集化**：解压/安装包均 **-3.3 ~ -3.8 MB**<br>**系统字体**：解压/安装包均 **-5.06 MB** | **低风险**。方案 ① 用 `fonttools`（`pyftsubset`）按「GB2312 / 通用规范汉字表 8,105 字 + ASCII + 常用全角标点 + 日文假名」裁剪并保留 WOFF2，生僻字自动回退 `app.css:14` 已写好的 `"Microsoft YaHei UI", "Segoe UI"`，观感几乎无差异；方案 ② 若接受 Windows 原生字体，移除内嵌字体可净省 5.06 MB 安装包体积。 |
| **S4** | **主进程 + 账号层 + 生产依赖 `esbuild` 打包与 Tree-Shaking** | `player/package.json`、`main.js`、`accounts/dist/`、`node_modules/{qrcode-generator,ws,music-metadata}` | 解压 **-1.2 ~ -1.5 MB**<br>安装包 **-0.4 ~ -0.6 MB**（并加速冷启动） | **中低风险**。当前 `qrcode-generator` 打包了 208 KB（含未用的 `qrcode_SJIS.js`、`qrcode.mjs` 及 `experiment/vt/src/test/qrcode-test-impl.js`），`ws` 打包了未用的 `websocket-server.js`，`music-metadata` 因 ESM 走 `asarUnpack` 占 583 KB 零散文件，`accounts/dist/renderer/accountPanel.js` 为未加载死代码。通过 `esbuild` 打包主进程与依赖（或先通过 `files` 排除规则精简冗余文件 + 压缩渲染层 JS/CSS），既可消除冗余模块、取消大部分 `asarUnpack` 零散 I/O，也能缩短模块加载与解析耗时。 |
| **S5** | **原生音频引擎编译链接尺寸优化** | `player/native-audio/build.ps1:16` | 解压 **-40 ~ -90 KB**<br>安装包 **-20 ~ -40 KB** | **低风险**。当前仅用 `/O2 /MT /EHsc`，增加 `/GL /Gy /Gw /link /LTCG /OPT:REF /OPT:ICF`（开启全程序优化、函数/数据段级死代码消除与相同 COMDAT 折叠），保持 `/MT` 静态无外部 DLL 依赖；对热路径 `convertSamples` 保留 `/O2` 速度优化，不盲目切 `/O1` 损害高采样率转换吞吐。 |
| **S6** | **配置 Electron Fuses 关闭未用特性** | `@electron/fuses`（在 `afterPack` 阶段执行） | 体积持平（提升安全性与微幅启动收益） | 关闭 `RunAsNode`（顺带根治交接文档提及的 `ELECTRON_RUN_AS_NODE` 误触发坑）、`EnableNodeOptionsEnvironmentVariable`、`EnableNodeCliInspectArguments`（仅生产包开启，开发/探针态不变）。 |

**路线 A 汇总预期收益（Electron 体系内，功能 100% 不变）：**
- **安装后目录（`win-unpacked`）**：`275.23 MB` → **`~229–232 MB`**（减少 **~43–46 MB**，约 **-16%**）
- **NSIS 安装包（Setup）**：`88.83 MB` → **`~66–73 MB`**（减少 **~16–23 MB**，约 **-18% ~ -25%**）
- **免安装包（Portable）**：`81.93 MB` → **`~60–67 MB`**（减少 **~15–22 MB**，约 **-18% ~ -26%**）

> **明确不建议盲目裁剪的红线项：**
> 1. `LICENSES.chromium.html`（8.75 MB）：实测压缩后仅 **0.17 MB**，删除对安装包几乎无收益且违反 Chromium/Electron 开源协议分发义务。
> 2. `vk_swiftshader.dll` / `d3dcompiler_47.dll` / `ffmpeg.dll`：删除会导致无硬件加速环境（虚拟机、远程桌面 RDP、老旧集显）黑屏，或导致共享模式 `<audio>` 无法播放 MP3/AAC/FLAC。

---

### 路线 B：突破 Electron 下限的长期架构路径（如需安装包 < 15 MB）

由于 Electron 主程序 + Chromium/V8 固定底盘约占压缩包 60 MB，若未来目标是将安装包压至 **10 MB 量级** 且显著降低常驻内存，唯一成熟路径是迁移至 **Tauri v2（复用 Windows 10/11 系统自带 WebView2）+ Rust 后端**：

- **预期体积与内存**：NSIS 安装包 **~6–12 MB**（缩减 **85%+**），安装后 **~15–25 MB**，空闲内存通常较 Electron 下降 **40%–60%**；现有原生 `renderer/`（无框架原生 JS/CSS/HTML）可几乎原样复用，WASAPI 独占音频引擎可直接以 `windows-rs` 合并进主进程或继续复用 `nckik-audio.exe`。
- **关键迁移成本（不可低估，需按需评估）**：
  1. **隐藏登录窗口与独立会话分区**：`player/bilibili-qr.js` 与 `accounts/src/electronHost.ts` 依赖 Electron `session.fromPartition` 隔离 Cookie 并在隐藏窗口抓取扫码状态，需改用 WebView2 多 `CoreWebView2Environment` / `CookieManager` 实现。
  2. **自定义流式协议代理**：`media://`、`neaudio://`、`bilaudio://`、`upaudio://` 在 WebView2 下对大文件 `206 Partial Content` Range 流式透传限制较多，实务上通常会统一复用到现有 `127.0.0.1` 认证回环代理（类似 `exclusive-proxy.js`）。
  3. **凭据加密与任务栏集成**：`safeStorage` 需改为调用 Win32 DPAPI（`CryptProtectData` / `CryptUnprotectData`）；`thumbar.js` 需通过 Win32 `ITaskbarList3::ThumbBarAddButtons` 实现。
  4. **回归体系重写**：现有 12 个 `demo/probe-*.js` 均直接驱动 Electron `BrowserWindow`，迁移后需改用 WebDriver/Playwright 适配。

**建议**：当前阶段优先落地 **路线 A + 下文代码效率优化**（投入小、风险极低、100% 兼容 442 项探针）；仅在有强硬「轻量化分发（< 15 MB）」战略诉求时再立项路线 B。

---

## 三、代码效率深度审查与优化路径

按「运行时影响程度 × 实现性价比」划分为 **P0 / P1 / P2** 三个优先级，每项均附带精确源码定位与根因证据。

### P0：高收益、低风险热路径优化（优先实施）

#### 1. 歌词 DOM 规模爆炸与逐字渲染冗余写入
- **代码定位**：
  - `player/renderer/app.js:1048-1131`（`renderLyrics`）
  - `player/renderer/app.js:1228-1246`（`paintChars`）
  - `player/renderer/app.js:1252-1272`（`paintGap`）
  - `player/renderer/app.css:294-313`
- **现状问题**：
  1. `renderLyrics()` 在切歌时为**整首歌所有行**的**每一个字**都创建 `<span class="ch">`，并为每一行单独绑定 `d.addEventListener('click', ...)`。一首 80–120 行的外文/说唱歌词会一次性创建 **2,000–4,000+ DOM 节点**。但 `app.css:294-313` 已明确只有当前激活行 `.ln.on .ch` 才会做 `--p` 渐变裁剪，非激活行始终是纯色。
  2. `paintChars()` 在单字下标 `chIdx` 每推进 1 个字时，执行 `for (let j = 0; j < spans.length; j++) spans[j].style.setProperty('--p', ...)`，把整行所有字（20–60 个 span）的 CSS 变量全部重写一遍，而不是只更新刚唱完的那 1 个字。
  3. `paintGap()` 在 60fps `rAF` 回调中每帧调用 `node.querySelector('.gap')`。
- **可行技术路径**：
  - **惰性拆字**：`renderLyrics()` 默认只渲染纯文本 `.ln-tx` 与单个 `.gap` 节点；仅在 `updateLyric()` 切换到行 `i` 时将行 `i` 的 `.ln-tx` 拆分为 `.ch` span，离开旧行 `S.lastLy` 时还原为纯文本节点（DOM 节点数从 ~3,000 降至 ~150，切歌建树与全屏/缩放重排速度显著提升）。
  - **事件委托**：将每行独立 `click` 监听改为在 `#lnInner` 上绑定 1 个委托监听，按 `e.target.closest('.ln')?.dataset.i` 跳转。
  - **增量刷字**：`paintChars()` 在顺序推进（`S.curCh >= 0 && chIdx > S.curCh`）时仅把 `[S.curCh, chIdx - 1]` 置为 `100%`，仅在 seek 回跳或换行时才做全行重置。
  - **缓存 `.gap` 引用**：建树时维护 `S.lnGaps[i]` 数组，彻底消除 60fps 下的 `querySelector('.gap')`。

#### 2. 播放列表虚拟滚动无节流与残余 $O(N)$ 线性扫描
- **代码定位**：
  - `player/renderer/app.js:2242-2276`（`renderPl` / `renderPlRows`）
  - `player/renderer/app.js:2124`（`markCurrent`）
  - `player/renderer/app.js:2207`（`plSyncBadge`）
  - `player/renderer/app.js:2283`（`scrollCurIntoView`）
- **现状问题**：
  1. `body.onscroll = renderPlRows` 没有任何 `requestAnimationFrame` 节流，且 `renderPlRows()` 未记录上一次渲染的 `[first, last, curId]`——用户每滚动 1 像素就全量拼接 HTML 并覆盖 `body.innerHTML`（而同文件 `renderLibVirtRows()` 已做了 rAF 节流与窗口边界命中短路）。
  2. 虽然 §14.39 已对队列随机抽样引入 `S.qIndex`，但高频调用的 `markCurrent()` 仍用 `S.tracks.indexOf(t)`、`plSyncBadge()` 仍用 `plItems().some(x => x.id === cur.path)`、`scrollCurIntoView()` 仍用 `items.findIndex(...)`，在数千首曲库/列表下均为 $O(N)$ 扫描。
- **可行技术路径**：
  - 为 `renderPlRows()` 增加 `rAF` 合并调度与 `first/last/curId/items.length` 脏检测短路（滚动不跨行边界时零 DOM 写入）。
  - 在 `rebuildLibIndex()` 中同步维护 `S.libPosIndex`（`path -> index`）或在 `plNormalize/plSave` 时维护 `playlistIdSet` / `playlistPosMap`，将 `markCurrent`、`plSyncBadge`、`scrollCurIntoView`、`updateRowDuration` 全部降为 $O(1)$。

#### 3. 主进程 `upstreamMetaOf` 缓存对象原地变异、重复下载与串行网络请求
- **代码定位**：
  - `player/main.js:1294-1308`（`track:lyric`）
  - `player/main.js:1842-1866`（`upstreamMetaOf` / `acc:meta`）
  - `player/upstream-meta.js:13-31, 54-67, 135-190`
- **现状问题**：
  1. **缓存对象原地变异导致重复 `fetch('data:...')`**：`upmeta.qqMeta` / `kgMeta` 返回的是 `cache` 中的对象引用；`main.js:1848,1857` 直接覆盖 `m.cover = await upmeta.coverDataUrl(m.cover, ...)`。第二次命中缓存（如播歌时同时触发 `acc:meta` 和 `track:lyric`）时，`m.cover` 已经是 `data:image/jpeg;base64,...`，`coverDataUrl()` 仍会对该 data URL 执行 `fetch()` 并重新转 base64。
  2. **`track:lyric` 顺带下载被丢弃的封面**：`main.js:1299` 只取歌词却调用了会拉取封面图的 `upstreamMetaOf(file)`。
  3. **歌词三次解析-拼串-再解析**：`upstream-meta.js` 先用 `parseLrc` 把文本解析为对象数组，`main.js:1300` 再用 `toLrc` 拼回 LRC 字符串，渲染层 `app.js` 收到后再解析一次。
  4. **串行网络请求**：`upstream-meta.js:146-190` 中，`qqMeta` 先 `await` 专辑反查 `fcg_play_single_song`，完成后才发起 `fcg_query_lyric_new`，最后才 `await qqTrans`，可并行步骤被串行化，拉长切歌首字歌词出现延迟。
- **可行技术路径**：
  - `coverDataUrl()` 入口增加 `if (/^data:/i.test(url)) return url;` 短路，并避免原地变异缓存对象（或在 `upstream-meta.js` 内部独立缓存 cover dataUrl，区分 `needCover` 参数）。
  - `track:lyric` 调用 `upstreamMetaOf(file, '', { needCover: false })`，跳过无意义的封面下载。
  - `qqMeta` 使用 `Promise.all` 并行执行专辑反查与歌词查询；保留原始 LRC 文本或直接透传，消除多余的 `parseLrc -> toLrc -> parseLrc` 往返。
  - 为 `upstream-meta.js` 的 `cache` 补充条目上限（如 120 条 LRU），防止 10 分钟窗口内高频切歌无限膨胀。

#### 4. 主进程热路径同步读盘解析整份 `settings.json`
- **代码定位**：
  - `player/main.js:421-436`（`upstreamCookieOf` / `upstreamOf`）
  - `player/main.js:1016-1019`（`appTray` 的 `onToggleDlyr`）
  - `player/main.js:1346-1355`（`applySavedSettings` / `settings:set`）
- **现状问题**：`settings.json` 中存有完整 `playlist`（可达数千首曲目，体积数百 KB）。`upstreamOf()` 与 `upstreamCookieOf()` 在每次酷狗取流/歌单/搜索时都调用 `readJSON(settingsPath, {})`，即同步 `fs.readFileSync` + 全量 `JSON.parse`，阻塞主进程事件循环。
- **可行技术路径**：
  - 在 `main.js` 维护轻量内存镜像（如 `cachedUpstream`、`cachedDlyrPrefs`），启动读取 `initSt` 时初始化，在 `applySavedSettings(s)` 收到新设置时同步更新，彻底消除热路径同步读盘。

#### 5. 迷你模式与桌面歌词高频 DOM / 样式查询
- **代码定位**：
  - `player/renderer/p2.js:89-118`（`syncMiniUI`，在迷你模式下由 `onFrame` **每帧 60fps** 调用）
  - `player/renderer/p2.js:193-204`（`pushDlyr`，每 70ms 调用）
  - `player/renderer/app.js:508-510`（`syncAccentInk`）
- **现状问题**：
  1. `syncMiniUI(true)` 每帧执行 7 次 `document.querySelector`，并对可能达数 MB 的封面 base64 字符串执行 `img.src !== art` 逐字符比对，同时每帧重写播放/暂停图标 `style.display`。
  2. `pushDlyr()` 每 70ms 调用一次 `getComputedStyle(document.body).getPropertyValue('--acInk')`，触发样式计算。
- **可行技术路径**：
  - 在 `p2.js` 中缓存 `#miniT/#miniS/#miniCov/#miniImg/#miniPh/#miniIcPlay/#miniIcPause` 节点引用，用 `lastMiniTrackPath + lastMiniArtRef`、`lastMiniPlaying` 做引用/布尔比较，做到迷你模式每帧零 `querySelector`、零大字符串比较。
  - `pushDlyr()` 直接读取 `document.body.style.getPropertyValue('--acInk')`（`app.js:510` 已内联写入 `body.style`）或读取缓存变量，避免 `getComputedStyle()`。

---

### P1：原生音频引擎、内存边界与并发效率优化

#### 6. 原生 WASAPI 渲染回调内双堆分配与双拷贝 + 逐采样分支
- **代码定位**：
  - `player/native-audio/nckik_audio.cpp:1271-1306`（`writeRenderBuffer`）
  - `player/native-audio/nckik_audio.cpp:1051-1096`（`readCurrentFrames`）
  - `player/native-audio/nckik_audio.cpp:753-861`（`convertSamples`）
- **现状问题**：
  1. **每 ~10ms 音频回调发生 2 次堆分配 + 2 次多余拷贝**：`writeRenderBuffer()` 在循环内创建局部 `std::vector<uint8_t> pcm`；其调用的 `readCurrentFrames()` 又在内部创建局部 `std::vector<uint8_t> more`，解码后通过 `outBytes.insert(outBytes.end(), more.begin(), more.end())` 整体拷贝到 `pcm`，再由 `convertSamples()` 拷贝/转换到 WASAPI DMA 缓冲 `dst`。在 Pro Audio 实时线程中频繁触发堆分配器锁争用与页面分配会增加抖动/欠载风险。
  2. **`convertSamples()` 内层逐采样分支判断**：在非 100% 直通（即软件增益调节或位深转换）路径中，`if (sf.isFloat) ... else if (sf.bitsPerSample == 16) ...` 与 `if (hf.isFloat) ...` 放在每采样点内层循环中；在 192 kHz 立体声下每秒执行 38.4 万次分支判断。此外，当已完全静音（`curGain == 0.0 && targetGain == 0.0`）时仍做逐采样浮点乘零与量化。
- **可行技术路径（严格遵循交接文档先测后改规范）**：
  - **步骤 1（基准测量）**：先在测试构建中统计 `writeRenderBuffer()` 在 48 kHz/16 bit、192 kHz/24 bit、WAV/FLAC、seek 与无缝切歌下的分配次数、单次回调微秒耗时（P50/P99）及欠载计数。
  - **步骤 2（零分配渲染缓冲复用）**：在 `AudioEngine` 渲染线程私有成员中预留可复用 `renderPcmBuf_` 与 `readScratchBuf_`（仅在解码/切轨格式变化时 `reserve`）；无 `curWarmPcm_` 残余时让 `decoder_->readFrames` 直接写入 `renderPcmBuf_`，消除 `more -> outBytes` 整块拷贝与每回调堆分配。
  - **步骤 3（外提格式分发与静音快速路径）**：将源/目标位深分支外提到帧循环外（或模板特化常见组合如 16→16、24→24-in-32、float→24-in-32），并在 `curGain == 0 && targetGain == 0` 时直接 `std::memset(dst, 0, ...)`；**严格保留 `curGain >= 0.9999 && targetGain >= 0.9999` 时的 100% 整数直通快速分支与零硬件音量改动红线**。

#### 7. 主进程内存缓存上限与大封面 base64 传输膨胀
- **代码定位**：
  - `player/main.js:390, 463`（`upCache`）
  - `player/main.js:824-863`（`dirCoverCache`）
  - `player/main.js:2161-2174`（`cache:clear`）
  - `player/upstream-library.js:110`（`ALBUM_CACHE`）
- **现状问题**：
  1. `upCache` 与 `ALBUM_CACHE` 均无最大条目上限，长会话会持续驻留内存。
  2. `dirCoverCache` 最多缓存 200 张**原始分辨率**目录封面 base64（单张上限 12 MB 原图 → 16 MB base64），且通过 `track:detail` IPC 序列化整串大 base64 传给渲染进程，造成主进程/渲染进程双份大内存占用与 IPC 卡顿。
  3. 用户点击「清理缓存」（`cache:clear`）时未清理 `ne.coverCache`、`bil.coverCache` 与 `upmeta` 内存缓存。
- **可行技术路径**：
  - 为 `upCache`（如上限 200 条 + 写入清理过期项）和 `ALBUM_CACHE`（上限 2,000 条 LRU）增加容量封顶；`cache:clear` 统一调用各音源缓存清理接口。
  - 本地封面缓存改为**按总字节预算控制（如上限 32 MB）**，或新增轻量本地封面协议（如 `media://cover?p=...` 直接流式返回图片二进制，绕过 base64 +33% 膨胀与大字符串 IPC 拷贝；若保持 `dataUrl` 接口兼容，则对展示封面做合适尺寸限制如 ≤ 1024px）。

#### 8. 无缝切歌元数据串行等待与 B 站收藏夹封面并发风暴
- **代码定位**：
  - `player/renderer/app.js:4334-4390`（`handleGaplessAdvanced`）
  - `player/renderer/app.js:3085-3098`（`bilPaintFavCovers`）
- **现状问题**：
  1. `handleGaplessAdvanced()` 在无缝切歌后，先 `await` 封面加载与 canvas 主色提取（lines 4334–4376），完全结束后才开始 `await window.api.trackLyric(k.path)`（line 4378），导致无预取命中时歌词切换比音频切换晚半拍。
  2. `bilPaintFavCovers()` 对所有收藏夹封面一次性全量并发调用 `window.api.bilCover(...)`，未做并发限流（对比网易云 `pumpCovers()` 已限流为 4 并发）。
- **可行技术路径**：
  - `handleGaplessAdvanced()` 中将「封面 + 主色」与「歌词加载」用独立异步任务并行发起（均校验 `seq === loadSeq`），互不阻塞。
  - `bilPaintFavCovers()` 接入统一的 4 并发图片加载队列。

---

### P2：长期代码结构与渲染管线提效

#### 9. 巨型单文件模块化与构建压缩
- **现状**：`player/renderer/app.js` 达 6,498 行（255 KB）、`player/main.js` 达 2,309 行（96 KB），运行前需 V8 全量解析未压缩源码与大量注释；且存在少量已废弃死代码（如 `player/bilibili.js:448-515` 的直连 QR 接口 `qrCreate/qrPoll/qrSvg` 已由 `bilibili-qr.js` 替代、`accounts/dist/renderer/accountPanel.js` 未被加载）。
- **建议路径**：在不改变全局接口的前提下，先清理明确无引用的死代码；再引入轻量 `esbuild` 构建步骤（生产打包时执行 minification + tree-shaking，开发态仍支持直跑源码以便调试与探针验证）；中长期按领域拆分 `app.js`（播放引擎桥接 / 歌词渲染 / 播放列表 / 各在线音源视图）。

#### 10. 长歌词滚动的 GPU 高斯模糊合成开销
- **代码定位**：`player/renderer/app.css:278, 284, 479, 617`
- **现状**：非激活歌词 `.ln` 默认设置 `filter: blur(1.2px)`，整首歌 80–120 行全部处于模糊滤镜状态，在 `.ln-inner` 持续 `translateY` 滑动和窗口缩放时加重 GPU 合成负担（目前已有 `lowMotion` 省电开关可全局关闭）。
- **建议路径**：在不改变视觉效果的前提下，为 `.ln` 评估 `content-visibility: auto` + `contain-intrinsic-size`（跳过视口外数十行不可见歌词的模糊光栅化），并在 `lowMotion` 之外为全屏切换 `lyr-resize` 期间避免不必要的大面积重绘。

---

## 四、推荐分阶段实施路线与验证基线

建议按**风险由低到高、收益立竿见影**的顺序分三阶段推进，每阶段完成后独立跑通回归基线：

| 阶段 | 包含项目 | 预期核心收益 | 验证与验收方式 |
| --- | --- | --- | --- |
| **Phase 1：打包瘦身与无侵入配置优化** | S1（裁剪 53 个语言包）<br>S2（`compression: "maximum"`）<br>S3（字体子集化或系统字体评估）<br>S5（`nckik-audio.exe` `/GL /LTCG /OPT:REF,ICF`） | 解压体积 **-43 ~ -46 MB**<br>安装包 **-16 ~ -23 MB**<br>零业务逻辑改动 | 重新打包 Setup/Portable，核对 `win-unpacked` 体积、安装启动、中英文 UI、生僻字回退、`probe-brand` 与 `probe-exclusive` |
| **Phase 2：JS 热路径与主进程效率优化** | P0-1（歌词惰性拆字 + 增量 `paintChars` + 缓存 `lnGaps` + 事件委托）<br>P0-2（播放列表虚拟滚动节流 + $O(1)$ 索引）<br>P0-3（修复 `upstreamMetaOf` 变异与串行拉取）<br>P0-4（消除热路径同步读 `settings.json`）<br>P0-5（迷你模式/桌面歌词去每帧 DOM/样式查询）<br>P1-7/8（缓存封顶 + 无缝切歌并发） | 切歌建树 DOM 节点 **-90%+**<br>滚动/播放态主线程与 rAF CPU 显著下降<br>长会话内存可控、消除主进程同步 I/O 抖动 | 复跑全量 **442/442** 回归（`test-accounts.mjs` 76 项 + 12 个 Electron 探针 366 项）+ 5,000 首混合队列与 120 行逐字歌词帧耗时基准对比 |
| **Phase 3：依赖打包与原生引擎缓冲实测优化** | S4（`esbuild` 精简依赖/取消 `asarUnpack` 零散文件）<br>P1-6（`nckik_audio.cpp` 先测分配耗时再实施零分配复用缓冲 + 外提格式分支）<br>P2-10（歌词视口外光栅化优化） | 进一步压缩 `app.asar` 与冷启动 I/O<br>降低 Pro Audio 实时线程回调抖动与高码率 CPU 占用 | 同设备对比重构前后 `writeRenderBuffer` 回调 P99 耗时、PCM 样本一致性、DAC 硬件主音量不变、无残留 `nckik-audio.exe` 进程，以及全量 442 项回归 |

> **实施前提醒**：当前工作区仍有 2026-12-01 审计优化（§14.39–§14.40）尚未提交到 Git，建议在启动 Phase 1 修改之前先对现有工作区状态做一次清晰提交或打备份补丁，确保每阶段优化都可独立对照测量与安全回滚。
