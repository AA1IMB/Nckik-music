# Nckik’s music 宣传片

> 仓库仅跟踪 `promo/` 下的生成脚本、WebGL/舞台源码与文档；大体积渲染成品（`.mp4` / `.jpg`）与录屏素材由 `.gitignore` 忽略，按下列命令可在本地随时复现。

## Apple Keynote 双端旗舰横屏版（`promo/apple/`）

`NckiksMusic-Apple.mp4`（60 秒，1920 × 1080，60 帧/秒，H.264 + 48 kHz 立体声 AAC）与封面 `NckiksMusic-Apple-cover.jpg`。

采用 Apple Keynote 产品宣传片节奏，完整呈现 **Windows（Electron 33 + 原生 C++20 WASAPI 引擎）** 与 **Android（Kotlin + Jetpack Compose + Media3）** 双端架构、毛玻璃与液态玻璃实时材质对比、Hi-Res 无损与逐字双语歌词，以及局域网二维码无云互传。

### 技术实现

- **自定义 WebGL2 GLSL 光影引擎（`promo/apple/shaders.js` + `stage.html` / `stage.js`）**：流体光斑背景、SDF 圆角液态玻璃折射与色散边缘高光、逐帧锁步时间轴渲染。
- **真实界面采集（`promo/apple/capture_win.cjs`）**：基于仓库真实 Windows 渲染模板捕获高分屏桌面主舞台素材；若提供 `promo/android-stage.mp4` 与 `promo/android-glass.mp4` 则自动提取安卓真机/模拟器实录帧序列。
- **确定性像素锁步封装（`promo/apple/render_film.cjs`）**：Electron 33 逐帧步进驱动，经 FFmpeg 编码为 1080p60 视频并混音。
- **原创合成配乐（`promo/apple/score_apple.py`）**：NumPy + SciPy 合成 48 kHz 立体声配乐与转场音效（无需外部商用音频版权素材）。

### 在 Windows 重新生成 Apple 旗舰版

从仓库根目录运行，依赖 Node.js（已安装 `player/node_modules`）与 Python 3.12（`numpy`、`scipy`、`Pillow`、`imageio-ffmpeg`）：

~~~powershell
python -m pip install numpy scipy Pillow imageio-ffmpeg
python promo/apple/prepare_assets.py
python promo/apple/score_apple.py
$env:ELECTRON_RUN_AS_NODE = $null
& .\player\node_modules\electron\dist\electron.exe --no-sandbox .\promo\apple\capture_win.cjs | Out-String
& .\player\node_modules\electron\dist\electron.exe --no-sandbox .\promo\apple\render_film.cjs | Out-String
~~~

---

## 抖音竖屏版

本地渲染产出：`promo/NckiksMusic-Douyin.mp4`（24 秒安卓宣传片）与 `promo/NckiksMusic-Douyin-cover.jpg`（9:16 封面）。

竖版为 1080 × 1920、60 帧/秒。开头 4 秒将同一首歌的毛玻璃和液态玻璃实录上下排列，同步往返播放滚动片段。随后展示外观设置、上滑打开播放页、左滑看歌词、在线音质偏好和睡眠定时。片尾用两种材质的选择题呼应开场，未加二维码。

**发布文案建议**

同一首歌，同一个迷你播放器。封面从下面滑过时，你更喜欢毛玻璃的朦胧，还是液态玻璃的折射？🎧

\#安卓音乐播放器 \#毛玻璃 \#液态玻璃 \#NckiksMusic

从仓库根目录运行下列命令可独立渲染竖版。使用下文的 Windows 字体和 Python 依赖、现有两份安卓实录，无需启动 Electron 或模拟器。

~~~powershell
python promo/art.py
python promo/score.py --vertical
python -B promo/vertical.py preview
python -B promo/vertical.py all
~~~

## 横屏版

本地渲染产出：`promo/NckiksMusic-android.mp4`（56 秒安卓加长版）、`promo/NckiksMusic-android-cover.jpg`（横版封面）与 `promo/NckiksMusic.mp4`（32 秒短版）。

两版均为 1920 × 1080，60 帧/秒。视频为 H.264，音频为 48 kHz AAC 立体声。片尾二维码指向[项目下载页](https://github.com/AA1IMB/Nckik-music/releases)。

### 安卓加长版时间轴

| 时间 | 内容 |
| --- | --- |
| 00–04 秒 | 黑胶开场，品牌与标语 |
| 04–08 秒 | Windows 播放器与动态歌词 |
| 08–12 秒 | 本地曲库与网易云音乐、QQ 音乐、哔哩哔哩混排 |
| 12–16 秒 | Hi-Res、24-bit FLAC 与 Windows WASAPI 独占输出 |
| 16–20 秒 | 逐字高亮和双语对照 |
| 20–24 秒 | 封面取色和动态频谱 |
| 24–28 秒 | Android 安装包大小、本地歌单与上滑打开播放页 |
| 28–32 秒 | 左滑进入滚动歌词页 |
| 32–36 秒 | 在设置的外观页从毛玻璃切换至液态玻璃 |
| 36–40 秒 | 同一首歌、同一滚动动作，并排对照迷你播放器的磨砂与折射效果 |
| 40–44 秒 | 打开音频输出面板，在线音质偏好从高品切换至 Hi-Res |
| 44–48 秒 | 设置 30 分钟睡眠定时，展示倒计时 |
| 48–52 秒 | Windows、Android 与局域网互传 |
| 52–56 秒 | 品牌与下载二维码 |

新版手机画面来自 Android 15 模拟器上的实际操作，使用 Pixel 7 配置和仓库里的 1.9.0-beta.5 正式签名包。arm64-v8a 安装包为 2,622,476 字节。录制使用本地 FLAC 演示曲目和内嵌歌词，音质镜头展示在线音质设置，实际可用档位取决于音源和账号权限。双端镜头介绍局域网互传功能，未演示扫码传输过程。

桌面端复用本仓库的播放器模板、样式和播放列表组件。桌面歌词高亮、进度和频谱按时间轴合成。封面图案、歌词和电子器乐配乐《落日回声》均为本片创作。配乐为纯音乐，歌词用于展示播放器的排版和高亮效果。原版中的手机画面为按源码绘制的示意图。

### 在 Windows 重新生成横屏版

从仓库根目录运行。需要 Node.js、已安装项目依赖的 player 目录、Python 3.12、微软雅黑、Segoe UI、Arial 和 Consolas。首次准备环境时，如缺少播放器依赖，请先按仓库主说明安装。

~~~powershell
python -m pip install numpy scipy PyQt5 imageio-ffmpeg
python promo/art.py
python promo/score.py --android
$env:ELECTRON_RUN_AS_NODE = $null
& .\player\node_modules\electron\dist\electron.exe .\promo\capture.cjs | Out-String
python promo/render.py preview --android
python promo/render.py all --android
~~~

如需包含安卓真机/模拟器实录片段，请自行使用 `adb shell screenrecord` 或模拟器录屏并在本地放置以下两份 864 × 1920、60 帧/秒录屏文件（均由 `.gitignore` 忽略，不入库）；每段 4 秒，更换素材时请保持参数和顺序：

- `promo/android-stage.mp4`：共 20 秒，依次对应第 6、7、10、11、12 号镜头。
- `promo/android-glass.mp4`：共 12 秒，第一段是第 8 号镜头的设置切换，后两段分别为第 9 号镜头左侧的毛玻璃和右侧的液态玻璃。实时折射需要 Android 13 及以上系统且未开启低动效模式。

中间素材和预览图保存在仓库根目录的 `.tmp/film/` 中。完整渲染会替换 `promo/` 下对应版本的同名 MP4 和封面文件。加长版镜头编号为 0 至 13。只调整玻璃材质对照镜头时，可执行 `python promo/render.py 9 --android`，再执行 `python promo/render.py finish --android` 重新封装。去掉配乐和渲染命令的 `--android` 参数可生成 32 秒短版。
