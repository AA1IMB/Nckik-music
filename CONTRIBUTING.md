# 贡献指南

Nckik’s music 的桌面应用基于 Electron 33。Node.js 用于安装依赖、编译 TypeScript 账号模块和运行测试。Windows 原生音频引擎使用 C++20。

## 开发环境

- Node.js 20 或 22 及以上兼容版本，附带 npm。推荐 Node.js 22.12 及以上版本，以满足已锁定的 Electron 打包工具链要求。CI 使用 Node.js 22。
- Windows 10 或 11 x64，用于启动桌面应用和运行 Electron 探针。共享核心和账号单元测试可直接在 Node.js 中运行。
- 修改原生音频引擎时，安装 Visual Studio 或 Build Tools 的 C++ 桌面开发工具、支持 C++20 的 MSVC x64 工具链及 Windows SDK。仓库提供 `player/bin/nckik-audio.exe`，日常开发可以直接使用。从 Visual Studio 的 x64 开发者 PowerShell 在仓库根目录运行 `./player/native-audio/build.ps1` 可重新构建。

## 代码位置

| 路径 | 职责 |
| --- | --- |
| [`player/core/`](player/core/) | 零依赖、跨平台的共享逻辑，包括歌词解析与时间轴、ReplayGain、歌单和备份编解码、队列规则。 |
| [`player/main.js`](player/main.js) 和 [`player/preload.js`](player/preload.js) | Electron 主进程处理窗口、协议、文件和 IPC。预加载脚本通过 `contextBridge` 向渲染进程开放白名单接口。 |
| [`player/renderer/`](player/renderer/) | 播放界面、交互与播放状态，调用共享核心和预加载接口。 |
| [`player/accounts/`](player/accounts/) | TypeScript 账号模块，处理 QQ 音乐和酷狗音乐的登录、凭据存储和取流。 |
| [`player/native-audio/`](player/native-audio/) | C++20 原生音频子进程，使用 WASAPI 独占输出与 Windows Media Foundation 解码。 |

## 安装与验证

从仓库根目录运行以下命令。`npm ci` 会安装开发依赖和桌面探针所需的 Electron 运行时。

```powershell
cd player && npm ci
npx tsc -p tsconfig.accounts.json --noEmit
node tools/test-core.mjs
npx tsc -p tsconfig.accounts.json
node tools/test-accounts.mjs
```

上面的 `&&` 适用于 PowerShell 7。使用 Windows PowerShell 5.1 时，将 `cd player` 和 `npm ci` 分两行执行。账号自测从 `accounts/dist/` 加载编译产物，因此全新检出或修改账号源码后需要执行带输出的编译命令。

在 `player/` 中用 `npm start` 启动应用。运行 P0 桌面探针需要 `demo/demo.wav`。首次生成演示素材时，以下命令只在子进程内将 `APPDATA` 指向工作区临时目录，隔离脚本生成的迁移样本。

```powershell
cmd /d /c 'set "APPDATA=%CD%\..\.tmp\probe-appdata" && node make-demo.js'
node node_modules/electron/cli.js --no-sandbox demo/probe-p0.js
```

## 提交准则

- 保持主播放舞台极简，优先复用已有的设置、抽屉和弹层入口。
- 禁止提交真实 Cookie、Token、账号凭据、个人路径和含有这些信息的日志或测试素材。使用虚构数据、相对路径或 `%APPDATA%` 等占位符。
- `player/core/` 禁止引入 Electron、DOM、Node.js 文件系统或 npm 包依赖。文件读写和平台接口留在调用端，核心接收数据或由调用端传入所需能力。
- 提交 Pull Request 时说明改动、影响范围和实际运行的验证命令。涉及桌面行为时，注明 Windows 版本和所跑的探针。
