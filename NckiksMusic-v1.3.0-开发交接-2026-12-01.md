# NckiksMusic v1.3.0 源码维护交接

**交接日期** 2026-12-01（UTC+8）

当前交接对象是 `v1.3.0` 基线加上工作区内的性能优化和两项并发修复。Git HEAD 为 `5a4210de40d92f530adb578d3cb524ea1eb7fcc3`，位于 `main`。审计后的改动尚未提交，应用版本号仍为 `1.3.0`。仓库里的安装包和免安装包对应标签版本。设计与验证详情见 §14.39–§14.40。[音乐播放器设计方案](音乐播放器设计方案.md)

## 把当前源码带到另一处

直接复制当前源码目录与本交接文档。可排除 `player/node_modules/`、`player/accounts/dist/`、`player/dist/`、`.tmp/` 和探针日志，目标机器按下节重建。保留 `player/bin/nckik-audio.exe`、`player/package-lock.json` 和 `player/demo/`。继续使用 Git 历史时一并保留 `.git/`。本地音频路径和授权信息属于各自的用户数据，跨机验证时导入测试音频并重新登录所需音源。

若目标位置已有干净克隆，先确认它停在上述提交，再把工作区差异带过去。从当前仓库根目录导出补丁。

```powershell
git diff --binary --output=../nckik-v1.3.0-worktree.patch HEAD
```

把补丁和本交接文档一起复制到目标机器。在目标仓库根目录运行以下命令，示例假设补丁在仓库的上一级目录。

```powershell
git rev-parse HEAD
git status --short
git apply --check ../nckik-v1.3.0-worktree.patch
if ($LASTEXITCODE -eq 0) {
    git apply ../nckik-v1.3.0-worktree.patch
}
```

补丁包含已跟踪文件相对于 HEAD 的差异。此交接文档是新文件，需要单独复制。单纯克隆 `v1.3.0` 可取得原始基线，应用补丁后才包含这次修复。

## 在 Windows x64 重建开发环境

最近一次验证使用 Node.js `24.11.0` 和锁文件中的 Electron `33.4.11`。从源码根目录进入 `player/` 安装依赖并编译账号模块。

```powershell
Set-Location player
npm ci
node node_modules/typescript/bin/tsc -p tsconfig.accounts.json
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
node node_modules/electron/cli.js .
```

`main.js` 从 `accounts/dist/` 加载账号模块。修改 `accounts/src/` 或 `accounts/renderer/` 后重新编译，再启动应用或打包。JS、CSS 和 HTML 走现有 Electron 加载路径。[README](README.md)

## 本次落地与代码入口

| 模块 | 当前实现及维护约束 | 相关文件 |
| --- | --- | --- |
| 播放队列与随机播放 | 按曲目 ID 查队列首个位置。队列重建和 B 站补齐 cid 时同步更新索引。随机池保留一轮不重复、失败过滤和历史回退。5,000 首混合队列的重建中位数由 31.13 降到 0.87 ms，首次随机抽取由 57.48 降到 2.02 ms。 | [渲染层](player/renderer/app.js) |
| 歌词与封面 | 原词与译词共享一次异步目录读取。沿用旁挂优先级与内嵌歌词兜底。迷你窗口直接读当前歌词行，桌面歌词先节流再计算进度。QQ 音乐、酷狗的元数据缓存会在下一次写入时回收过期值。 | [主进程](player/main.js)、[桌面与迷你模式](player/renderer/p2.js)、[在线元数据](player/upstream-meta.js) |
| 关窗落盘 | 同步快照成功写入后使同一路径的早期任务失效。异步临时文件写完后，检查代次与替换正式文件在同一同步步骤内完成。卸载前等待保存 IPC 应答。涉及 `settings.json`、`library.json`、`playpos.json`。 | [写盘模块](player/storage.js)、[主进程](player/main.js)、[预加载层](player/preload.js)、[渲染层](player/renderer/app.js) |
| 在线取流和音质 | 音质或账号变化使回环代理的 HEAD 缓存失效。旧请求可以结束，旧结果不得写回新代次。HEAD 和 Range 使用实际音流的长度与 MIME，206 分段长度不能当成全长。改动时同时检查直链缓存和代理缓存。 | [回环代理](player/exclusive-proxy.js)、[主进程](player/main.js)、[网易云](player/netease.js)、[哔哩哔哩](player/bilibili.js)、[QQ 与酷狗取流](player/stream-resolve.js) |
| WASAPI 独占与无缝播放 | Electron 经 JSON Lines 控制子进程。本地文件直接交给引擎，在线音流由认证回环代理提供。无缝切歌应维护曲目、封面、歌词和时钟的一致性。 | [独占桥接](player/audio-exclusive.js)、[原生引擎](player/native-audio/nckik_audio.cpp) |

## 复跑回归

需要 `player/demo/demo.wav`、`demo.lrc` 和 `demo.png`。这三份素材由 Git 忽略，能从当前工作区复制。若需重新生成，从 `player/` 运行下面的命令。生成脚本还会写入 `APPDATA\yun-music-player`，以下命令将这部分写入指定的临时目录。

```powershell
$originalAppData = [Environment]::GetEnvironmentVariable('APPDATA', 'Process')
$fixtureAppData = Join-Path ([IO.Path]::GetTempPath()) ('nckik-fixture-' + [Guid]::NewGuid())
try {
    $env:APPDATA = $fixtureAppData
    node make-demo.js
} finally {
    [Environment]::SetEnvironmentVariable('APPDATA', $originalAppData, 'Process')
}
```

从 `player/` 逐次执行以下命令。音质界面探针会重写 `screenshots/23-quality-pop.png` 至 `26-quality-pop-min.png` 对应的四张跟踪截图，运行前可备份或使用测试副本。

```powershell
node tools/test-accounts.mjs
$probes = @('p0','exclusive','playmode','playlist','lyric','lyric-tr',
    'p1','p2','thumbar','edge','updater','quality-ui')
foreach ($probe in $probes) {
    node node_modules/electron/cli.js "demo/probe-$probe.js"
}
```

核对每次执行的控制台断言汇总，异常详情也可在对应的 `player/demo/*.log` 查阅。上次结果如下。

| 覆盖 | 通过数 |
| --- | ---: |
| 关窗、重载与写入竞争（P0） | 19/19 |
| WASAPI、回环代理、音质切换（exclusive） | 25/25 |
| 其余 10 个 Electron 探针 | 322/322 |
| 账号自测 | 76/76 |
| 合计 | 442/442 |

独占会话在 Senary Audio 实测。48 kHz/16 bit 通过独占、跳转与同格式无缝衔接，96 kHz 在该设备上验证系统混音回退。线上档位、账号权益变化和签名过期使用本地模拟音源验证，真实第三方账号需要用接手环境的账号和设备复测。

## 后续改进入口

- 原生缓冲可先测 `writeRenderBuffer()` 中 PCM 向量的分配次数、回调耗时和欠载，再决定是否让渲染线程复用缓冲。基准覆盖 WAV、Media Foundation、24-in-32、seek、软件静音及无缝衔接，保留 100% 旁路直通。
- 音频引擎继续使用 `_read` 读取 Windows stdin 管道、无缓冲 stdout 发送事件。独占播放由软件增益控制，设备主音量保持用户设定。独占时钟使用已写入帧数、QPC 与渲染端软 PLL。原生改动后按相同设备对照时钟、样本和退出后的子进程数。
- 修改原生代码时，用目标机器的 Visual Studio x64 工具链调整 `native-audio/build.ps1` 内的 `vcvars64.bat` 路径再重编。若只修改 Electron 侧，可用随源码提供的 x64 引擎复测。待需要制作新安装包时，先编译账号模块。已有图标可从 `player/` 直接用 `npx electron-builder --win --x64` 打包到 `dist/`。用 `npm run dist` 会先通过 Python 和 Pillow 重生成图标。[原生构建脚本](player/native-audio/build.ps1)、[打包配置](player/package.json)
