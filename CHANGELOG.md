# 更新日志

本文件按 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 的结构记录值得关注的变更。

## [2.9.2] - 2026-12-29

### Windows 与 Android

- 新增加密扫码配对，两分钟内有效。已配对手机可在局域网内发现并重连电脑，旧版客户端仍可使用临时连接。
- 支持把电脑上的本地单曲、专辑和自建歌单保存到手机，保留曲序、封面、原词和已有译文。保存前检查空间，传输后校验 SHA-256，相同内容复用文件。
- 离线保存仅面向已授权的本地整曲，排除在线歌曲、私有曲库和 CUE 虚拟分轨。

### Windows

- 可逐台管理手机的保存权限或撤销配对。自建歌单共享默认关闭。
- 可查看当前传输的设备、歌曲和进度，设置保存限速。串流播放时自动将保存速度限制在 4 MiB/s 以内。

### Android

- 支持中断或重启后点「继续保存」，只重试未完成的歌曲。整份歌单保存成功后新建本地歌单，保留已有同名歌单。
- 可按歌曲或专辑管理离线空间。修复容量误报为 0 B、合辑被拆分和多碟曲序问题，保护仍被引用的文件。
- 修复通知栏歌词显示。开启后，播放时在系统媒体标题显示当前歌词，暂停时恢复歌名。
- 调整 USB 独占播放的缓冲和断供恢复策略，减少后台短时供数不足造成的断音。实体 DAC 息屏和热插拔表现仍待验证。

## [2.9.1] - 2026-12-28

### Windows

- 调低液态玻璃的背景饱和度，收窄边缘高光。流光背景复用封面缩略图与镜像画布，切歌时延长淡化过渡。
- 连续换行时调整歌词动画曲线，大跨度跳转直接定位，减少屏幕外的动画。
- 修复 WASAPI 独占恢复播放后，旧请求可能覆盖新曲目或暂停状态的问题。拖动进度条时忽略定位完成前的旧时钟。
- 迷你播放器跟随主窗口所在的显示器，退出时同步恢复窗口尺寸和前台渲染状态。

### Android

- 在支持实时折射的设备上，根据局部亮度调整玻璃明暗，减弱边缘色散和高光。流光背景改在后台生成模糊纹理，切歌时淡入新封面。
- 限制歌词滚动的初始速度，拖动进度后重置跟随速度。通知栏歌词按换句时间刷新，末句后停止定时检查。
- 用户态 USB 独占引擎按音频数据量调整高采样率播放的缓冲上限，最高 512 KiB。实际息屏播放表现仍需实体 DAC 验证。
- 暂停或淡出时，迟到的播放错误不会再触发自动切歌。

## [2.9.0] - 2026-12-28

### Android

- 通知栏媒体卡片新增红心和桌面歌词开关。首次开启桌面歌词需授予悬浮窗权限。
- 「设置 → 歌词 → 通知栏歌词」可让歌名位置逐句显示歌词。暂停、首句前或无歌词时显示歌曲信息。此功能默认关闭，开启后锁屏也可能显示歌词。按钮和歌词显示取决于系统支持。
- 播放页歌词的已唱部分可跟随封面取色，也可选择预设色或输入自定义色值。无可用封面时使用默认文字颜色。
- 移除播放页与歌词页之间的竖向渐变遮罩。后台仅开启通知栏歌词时，无需额外加载大封面。
- 更新说明支持滚动阅读，移除原有的六行限制。

### Windows

- 增大更新说明的可视区域，支持键盘聚焦和滚动。更新内容不变时保留阅读位置。
- 修复下载后重新检查同一安装包时「立即安装」入口消失的问题，区分检查失败与更新失败提示。

## [2.8.0] - 2026-12-28

### 播放与个性电台

- 支持 0.5 至 2 倍保持音调播放、A–B 复读及按句复读。倍速播放期间暂时退出 USB 独占，恢复原速时按最新偏好切换输出。复读区间最短 0.4 秒，Windows 连续拖动时忽略过期的独占定位结果。
- 个性电台增加同曲去重、反馈撤销和网络重试。每批最多 20 首，后续剩 8 首时自动补歌。安卓补歌时排除刚手动加入的同曲，Windows 取消选曲后停止重试。

### 曲库体检

- 新增曲库体检、候选版本预览与批量补齐，应用内缓存封面和歌词。取消扫描会保留已完成的结果。已有歌词时，批量补封面不会额外请求译文。
- 仅补译文时会过滤没有译文的候选。安卓支持重新选择同一版本重试，Windows 切换音源或筛选条件后会清除旧预览。

### 液态玻璃、流光与歌词

- 调整 Windows 弹窗和安卓悬浮栏的液态玻璃明暗，减少面板内部的重复着色。安卓音源切换框保留实时折射，移除重叠描边。安卓系统禁用窗口模糊时提高底色遮盖率。
- Windows 最小化或隐藏到托盘后暂停玻璃采样和歌词动画。使用自定义背景时跳过流光合成，恢复时显示最新封面。
- Windows 和 Android 的流光背景支持调整强度、模糊程度和旋转速度，速度为 0 时保持静止。暂停和省电模式下停止旋转。
- 双端新增歌词滚动速度，按播放倍速和短句间隔调整动画。Windows 减少父层与单行重复位移，安卓跨段跳转直接定位。
- 提高 Windows 队列中时长、歌曲数量和搜索提示的对比度。安卓省电模式下保留底色和描边，停用实时折射。

## [2.7.2] - 2026-12-27

- 修复 Windows 和 Android 个性电台在每日推荐已播完时无法继续补歌的问题。网易云电台可从私人 FM、个人歌单和推荐歌单补充同源曲目，剩余 5 首时开始补歌，每批最多 12 首。
- 电台启动前检查首曲，跳过仅能试听或无播放权限的候选。Windows 保留网易云返回的具体错误原因，减少把账号权限问题误报为无版权的情况。
- 双端流光背景改用高斯模糊后的专辑封面缓慢旋转，暂停时保持角度。切换歌曲时过渡到新封面。
- Android 歌词滚动改用弹簧动画，快速换行时延续同向速度，跨段跳转时减少往返滚动。
- Android 播放页「更多」菜单移除查看歌手、显示或隐藏双语译文、解锁桌面歌词三项。仍可点击歌手名进入歌手页，在歌词设置中管理译文和桌面歌词锁定。

## [2.7.1] - 2026-12-27

- Windows 和 Android 的「本地 → 智能」新增常听前 50、近 30 天新增、从未听过、久未听过四种歌单。选歌后按筛选结果播放。首次导入时间从本版开始记录，旧曲目不计入最近新增。
- 新增「疑似重复」和「标签不全」，方便核对相同歌名、歌手、专辑及时长的文件，查找缺少歌手或专辑的歌曲。不会自动删除文件。
- 双端听歌统计新增设备时长和占比、活跃日平均时长、单次平均时长和最长听歌日。同步记录先去重，再按时间范围和隐私设置统计。历史记录无法识别设备时归入「其他设备」。

## [2.7.0] - 2026-12-27

- Android 移除悬浮播放栏中央的深色横条。拖动音源选中框时，玻璃随当前位置实时更新。Android 13 起支持着色器折射，Android 12 使用实时模糊，更早系统和省电模式使用静态底色。
- 个性电台新增推荐、探索、重温、相似歌曲和同歌手五种偏好。推荐模式可调未听歌曲的目标比例。播放队列里可减少本次电台对某位歌手的推荐，随时可撤销。已播歌曲仍会跳过。
- Windows 点击播放页的专辑名，Android 在播放页「更多」中选择「查看专辑」。支持播放全部、随机播放、整张入队和单曲收藏。曲目来自当前音源可用的搜索结果、曲库与队列，部分专辑可能不完整。
- 两端播放页可独立调整歌词字号和行间距，按需显示译文和音源提供的音译。外观设置新增流光背景，默认关闭，暂停播放或开启省电模式时停止动画。
- 播放队列支持多选、定位当前歌曲、去重、存为歌单和撤销批量移除。批量移除保留正在播放的歌曲。
- Windows 在「设备互联」分别授权听歌统计和在线曲库，Android 配对后可手动同步，或在前台每 5 分钟自动同步。仅在可信局域网开启。在线曲库合并支持的在线歌曲红心、歌单、电台已播记录与歌词偏移，不传本地文件路径和账号凭据。偏移冲突保留本机值，删除不会同步，单端移除的条目可能在下次合并时恢复。

## [2.6.2] - 2026-12-26

- Windows 设置面板居中显示，调整个性电台重置按钮。四个音源分别展示登录状态，设置下拉菜单支持键盘选择、快速定位和自动避让窗口边缘。
- Windows 和 Android 统一设置分类、控件对齐和常用文案。音频、歌词、曲库和设备互联可直接进入。
- Android 支持按区域开启液态玻璃，提供三档渲染质量。调整悬浮播放栏的折射、高光和音源切换时的按压效果。
- Windows 紧凑频谱与歌词左侧对齐，调节高度时保持宽度。优化频段分析、起振和回落，修复重复平滑导致的光晕延迟。
- 修复 Android 歌手切换时短暂沿用上一首歌手信息的问题。

## [2.6.1] - 2026-12-25

### 新增

- Windows 和 Android 支持在同一局域网内手动双向同步听歌统计。电脑端勾选「允许同步听歌统计」并开启服务后，手机扫码配对即可合并播放记录和收听时长。同一次播放只计一次。
- 两端新增液态玻璃通透强度滑块，支持 0% 至 100% 调节、实时预览与本机保存，默认 65%。

### 修复

- 个性电台按曲目 ID 保存本机已播记录，重启或队列补歌时跳过已播放的歌曲。当前候选听完后停止自动选歌，可在播放设置中重置记录。
- Windows 移除播放列表上下边缘的渐变遮罩，修复首尾歌曲高亮被背景染色的问题。
- Windows 修正 Ctrl+O 的快捷键提示，播放页按实际音质显示 Hires 或 FLAC，去掉重复的「无损」标签。

### 优化

- Windows 优化歌词切行动画，减少长句换行、快速切歌和调整窗口大小时的位置跳动。
- Windows 统一曲库和歌手侧栏布局，调整毛玻璃与液态玻璃效果，补齐圆角滚动条。播放列表的电台按钮居中，删除重复的操作说明。
- Android 将时间标签移到进度条正下方并对齐两端，优化玻璃材质预览和设置布局。
- 双端精简播放、歌单、歌词和设备互联文案，明确替换列表、加到末尾及清空统计的影响范围。

## [2.6.0] - 2026-12-25

- 双端新增个性电台，支持指定音源、冷启动自动播放、根据本机偏好选歌、持续补歌和恢复原队列。
- 新增 Android 歌手抽屉与 Windows 歌手侧栏，支持选择合作歌手、播放全部、插播、加入队列和收藏。顶部仅显示头像、姓名和关闭按钮。
- 恢复双端暂停封面缩放，保持播放页布局稳定。
- 增加双端共用选曲测试样例，覆盖偏好、探索和小曲库去重。

## [2.5.2] - 2026-12-25

### Added（新增）

- Android 在未筛选的「当前队列」中支持长按拖动排序，提供振动反馈、插入位置提示和边缘自动滚动。松手后提交新顺序，原有上移、下移菜单继续可用。

### Fixed（修复）

- Android 修复播放中点击队列曲目时，重复播放命令取消淡出切歌的问题。队列含重复曲目时，仅高亮当前播放的那一项。
- Windows 在追加或删除非当前曲目后重新检查独占无缝播放的预载，避免继续播放已移除的下一首。
- Windows 修复听歌统计中只隐藏音源时未显示隐藏数量的问题。

### Changed（变更）

- Android 优化 USB 用户空间独占播放。高速端点每微帧传输一次时，预排时长由约 4 毫秒增加至 16 毫秒。缓冲区繁忙时只转换可写入的音频帧，减少重复计算和音量渐变提前推进，降低后台播放卡顿风险。
- Android 竖屏播放页以进度条为基准对齐封面和歌名，暂停时保留封面尺寸。短屏优先压缩留白，仍放不下时居中缩小方形封面。
- Android 将「隐私筛选」移到「听歌统计」标题与关闭按钮之间，释放一行内容空间。

## [2.5.1] - 2026-12-23

### Fixed（修复）

- **彻底修复 Android 端 `v2.5.0` 无法播放歌曲及 USB 独占/淡变线程与边界隐患**：
  - **修复 `TransitionFadeAudioProcessor` 空缓冲崩溃**：在 `queueInput` 守卫 `inputBuffer.remaining() == 0` 直接返回并校验有效声道/采样率/帧字节数，避免 Media3 传入 `EMPTY_BUFFER` 触发 `IllegalArgumentException: The source buffer is this buffer` 导致无法播放；补充 `onReset()` 清理残留淡变请求、将曲目淡变计划封装为不可变 `@Volatile` 对象，并强化官方位完美独占模式 `0%` 零字节静音与 `100%` 逐字节直通瞬时切换。
  - **修复 `PlaybackService` 跨线程与边界隐患**：`setDacHardwareVolume` 保留阻塞 USB I/O 在后台线程执行后切回主线程访问 `ExoPlayer`；修复单曲循环空队列越界风险。
  - **消除 UAC 软件控音 DAC 开播 15 ms 满音量瞬态**：为 `UsbUacEngine.setOutputVolume` / `UsbPcmConverter.setGain` 新增 `immediate` 立即生效参数，`UsbUserSpaceAudioSink.configure()` 在起播前立即锁定目标安全增益。
- **彻底修复 Android 播放/暂停键在平滑微淡变期间回闪一次**：
  - 新增 `ManualFadeIntent` 并在 `PlaybackService` 的 `ForwardingPlayer`（`controls`）覆写 `getPlayWhenReady()`、`isPlaying()` 与监听器注册；在 `controls.pause()` 启动 `90ms` 微淡出及 `controls.play()` 预置淡入起始音量前，立即向已注册的 `Player.Listener` 同步最新播放意图，消除 Media3 `MediaSession` 缓存 `PlayerInfo` 在 `onVolumeChanged` 时回推旧状态造成的图标闪烁；同时加固淡变协程生命周期与淡出中途快速反转播放衔接。

### Changed（变更）

- **Android 播放界面歌曲名称与专辑封面严格对齐 & 超长歌名跑马灯滚动动画**：
  - 移动播放页标题栏（`TrackHeader`），使其在竖屏、横屏、平板与 RTL 下与专辑封面左缘单像素严格对齐（横屏统一采用整数像素几何 `edgePx` / `coverLeftPx` + `IntOffset` 消除分数密度取整误差），并补偿右侧圆形按钮 `4dp` 触控留白使 `...` 视觉圆右缘与封面右缘齐平；极端矮横屏自动向外回退起始边防止标题被按钮挤没。
  - 新增自适应边缘渐隐跑马灯组件 `MarqueeText`：短标题零开销静态绘制且无左渐隐；超长标题在起始位置停顿 `1.6s` 后以 `36dp/s` 平滑无缝循环滚动并自适应淡入/淡出起始边缘渐变，回正零跳变；支持低动态模式回退省略号、TalkBack 副本语义屏蔽、Unicode 首强字符双向滚动方向与窄视窗间距封顶；轻拖歌词页取消或打开菜单弹窗时就地暂停并匀速续播，后台零空跑。
- **Android 全系抽屉与迷你播放器/播放页滑动防误触强化**：
  - `GlassModalSheet` 默认开启 `handleDragOnly = true` 覆盖全部 13 类抽屉弹窗，将 `nestedScroll` 与触控斜率/多指接替保护挂载至外层容器并收窄顶部拖动手柄热区为居中 `160dp × 48dp` 严格向下方向锁，彻底杜绝滑块、横滑列表、角落与底部导航栏安全区误关抽屉。
  - 强化 `FloatingMiniPlayer`（`PointerEventPass.Initial` 避免短横滑误触点击展开）与 `PlayerStageScreen`（精确测量播控区与横屏 `wideControls` 矩形排除下拉误收起）。
- **双端视觉年报替换为最新手写风格 `N` 应用图标**：Windows（`stats-view.js`）与 Android（`StatsCardExporter.kt`）视觉听歌年报统一采用与最新版应用图标完全一致的 29 段闭合三次贝塞尔手写红 `N`（纯白圆角底块）。
- **全量回归与版本同步**：同步更新 `nckik-audio.exe` 与 `:core-algo` 至 `2.5.1`，新增 `PlayerHeaderAndMarqueeTest`、`PlayPauseIntentTest` 并扩展 `TransitionFadeAudioProcessorTest`、`UsbUacDescriptorParserTest`、`SheetGestureTest`（Android 共 282 项单测全部通过）。

## [2.5.0] - 2026-12-21

### Added（新增）

- **跨端共享 EBU R128 响度核心与第 11 组黄金向量**：新增零外部依赖的 `player/core/{loudness,playback-fade,device-profiles}.js` ↔ `android/core-algo/.../{Loudness,PlaybackFade,DeviceProfiles}.kt` 与 `player/core/fixtures/loudness.json`（34 组跨端用例覆盖 `44.1 / 48 / 96 kHz`、K-Weighting 双线性滤波、400 ms 双门控积分、专辑池化响度与 4× 12-tap 多相 FIR True Peak）；默认目标响度 `-18 LUFS`（支持切换 `-14 LUFS`）；`PlaylistCodec` 同步将 8 项 `v2.5.0` 播放与设备配置字段纳入 `.nckik-backup.json` 跨端脱敏备份白名单。
- **双端零包体响度扫描与全 6 格式 ReplayGain 原子写回**：
  - **Windows 端**：原生引擎 `nckik-audio.exe`（`2.5.0`）新增 `--scan-loudness` 高速解码模式（复用 `WavDecoder` / `MfDecoder`，OGG/OPUS 回落渲染进程解码）并新增 `player/main/loudness-scanner.js`；扩展 `tag-writer.js` 原子写回 `REPLAYGAIN_TRACK_GAIN / TRACK_PEAK / ALBUM_GAIN / ALBUM_PEAK`。
  - **Android 端**：新增基于原生 `MediaExtractor + MediaCodec` 的 `LoudnessScanner.kt` 后台流式扫描器，并扩展 `AudioTagWriter.kt` / `Id3Wave.kt` / `Mp4Tags.kt` / `OggTags.kt` 实现 **FLAC / MP3 / M4A / OGG / OPUS / WAV** 全 6 格式 ReplayGain 原子写回与读取校验（兼容 SAF 与 `MediaStore.createWriteRequest`）。
  - 双端均支持单曲、专辑池化与曲库批量扫描（实时进度与取消），CUE 虚拟分轨仅更新本地缓存、严禁改写整轨原盘。
- **平滑切歌过渡 & 样本级无咔哒微淡变（Bit-Perfect 强制零介入旁路）**：
  - 支持可调切歌过渡时长（Windows 混音双 `<audio>` 等功率交叉淡入淡出 `0–12s`，Android 轻量单管线 `TransitionFadeAudioProcessor` 曲末淡出 + 下首淡入 `0–6s`，默认 `0s`）与暂停/恢复/切歌 100–140 ms 无咔哒微淡变（默认开启）；同专辑相邻曲目开启 Gapless 时默认优先无缝衔接。
  - Windows WASAPI 非直通模式在 `nckik_audio.cpp` 内置样本级坡道；双端 Bit-Perfect 位完美独占直通在 `100%` 未静音时严格零修改直通并在「音频信号链路」卡片明示状态。
- **按输出设备智能记忆完整音频场景（`deviceProfiles`）**：升级既有 `devicePresets` 为统一 `deviceProfiles`（向下兼容旧备份），按输出设备（扬声器 / 蓝牙 / 有线 / USB DAC）独立记忆并自动恢复 **音量 + PEQ 预设 + ReplayGain 模式 + 独占偏好**；新增可选「新接入耳机 / USB DAC 安全音量保护上限」（默认 `45%`）防初次接入炸耳。
- **双端服务层保活睡眠定时强化**：Android 将睡眠定时倒计时与到期前 15 秒对数平滑淡出下沉至前台 `PlaybackService`（界面被杀仍准点停播）；双端统一支持 **自定义 `1–240` 分钟**、运行中 **`+10 分钟` 快捷延长**，以及到期淡出停播后自动恢复原音量（避免下次开播无声）。

### Fixed（修复）

- **彻底修复 Android USB 独占模式下声音过大且静音/0% 仍有声的问题**：
  - **底层物理零字节静音 + 硬件 Mute 双保险**：在 NDK `nckik_usb_audio.cpp` 新增 `nativeSetMuted`，静音时保持环形缓冲时钟推进并将 USB 等时包全帧清零（`0x00`）；`UsbUacDescriptorParser` 与 `UsbUacEngine` 新增可写 Mute 声道解析、UAC2 多子区间 `RANGE` 支持及通过 Output Terminal 反向追踪播放 Feature Unit，静音同步下发 UAC 硬件 Mute（`0x0100`）与底层零字节静音，对无硬件音量调节的 DAC 自动回退 15 ms 平滑高精度软件衰减。
  - **Android 14+ 官方位完美直通可控音 & 真静音**：移除 `UsbUserSpaceAudioSink` 对官方直通强锁 `1f` 音量的限制；`0%` 或静音时由 `TransitionFadeAudioProcessor` 与 `AudioTrack` 双层输出绝对静音，`1–99%` 按人耳感知曲线平滑衰减，`100%` 未静音时继续保持逐字节无修改 **Bit-Perfect 位完美直通**。
  - **人耳感知对数曲线 + 实体音量键实时联动 + 首次接入防炸耳**：改用 `-60 dB .. 0 dB` 对数感知曲线并将自带 `+6/+12 dB` 硬件过推的 DAC 上限自动收敛至 `0 dB`；`PlaybackService` 监听 `VOLUME_CHANGED_ACTION` 与 `STREAM_MUTE_CHANGED_ACTION` 同步手机实体音量键/系统静音与双独占引擎，并在写首帧前先收敛至安全上限（且不覆盖用户随后手动调高音量）。
- **修复 Windows 端首启常驻耳机误触发安全音量上限**：修正 `restoreDeviceScene` 首次启动基线判定，常驻默认输出设备在无已存配置且非 USB 独占启动时保留持久化音量，仅在切换/热插拔新设备或进入 USB 独占时触发防炸耳上限。

### Changed（变更）

- **全量回归门禁与双端实测验收**：新增 `player/tools/test-v25-loudness.mjs`（并纳入 `.github/workflows/{ci,release}.yml`）、Windows 实窗探针 `player/demo/probe-v25.js` 以及 Android `LoudnessAndAudioV25GoldenTest`、`LoudnessScannerTest`、`TransitionFadeAudioProcessorTest`、`DeviceProfilesPlaybackTest`、`ServiceSleepTimerTest` 并扩展 `UsbUacDescriptorParserTest`；同步更新 WASAPI 原生引擎 `nckik-audio.exe` 与 `:core-algo` 至 `2.5.0`。Windows 全部 17 组纯 Node 测试（含 `test-core` 883 项）与 6 套实窗探针、Android 265 项单测（`:core-algo` 28 项 + `:app` 237 项）与 Release Lint 全部通过，正式签名 `arm64-v8a` Release APK 体积约 **`2.89 MB`**（`3,026,549` 字节）。

## [2.4.1] - 2026-12-21

### Changed（变更）

- **双端应用图标升级为手写风格 `N`**：严格保留纯白 `#FFFFFF` 底 + 正红 `#E31E24` 配色，将几何粗体 `N` 替换为粗马克笔手写风格 `N`；Windows（`player/build/icon.png` / `icon.ico` / `player/tools/make-ico.py`）与 Android（`ic_launcher_foreground.xml`，49dp 视觉居中于 66dp 圆形安全区内）共用同一套 29 段闭合三次贝塞尔矢量轮廓，无系统字体依赖且小尺寸清晰醒目。
- **双端听歌统计报告卡片视觉重制（纯色黑白极简风格）**：移除毛玻璃 / 液态玻璃 / 暗夜典藏渐变风格与底部「100% 本地离线生成 · 零云端上报」等冗余小字标注，精简为宣传片同色系的纯色 **「白色（`#F6F4EC`）」** 与 **「黑色（`#111115`）」** 两套高对比卡片；24h 节律曲线升级为严格过峰值的单调三次 Hermite 样条，新增动态右侧宽度测算防长歌手名重叠、极端音源占比水填分配防负宽以及方形画幅自动隐藏无用开关。
- **版本同步与回归补强**：同步更新 WASAPI 引擎 `nckik-audio.exe` 与 `:core-algo` 至 `2.4.1`，补充 Android 歌词渐进模糊与纯色年报/音源条水填分配单元测试及 Windows `probe-v24.js` 24 项实窗校验。

### Fixed（修复）

- **修复 Android 歌词页下一句及非当前行模糊失效**：在 `LyricsOverlay` 绘制阶段通过量化缓存 `BlurEffect` 恢复非当前行（含紧邻下一句）渐进景深模糊（零闪烁、零重组），并将行垂直内边距移入图层内侧彻底消除长句上下裁切。
- **修复 Windows 设置页开关按钮绘制错误**：为 `.sw` 补齐原生 `<button>` 的边框与内边距重置（`border: 0; padding: 0; appearance: none`），解决「PEQ 参数均衡 / AutoEQ」等开关出现浏览器默认黑框的问题。
- **修复 Windows 听歌统计弹窗背景与浅色模式可读性**：修正 `#statsModal` 面板背景与暗/亮液态玻璃及低动效样式、移除弹窗自动聚焦边框、修复 Canvas 主题色读取自 `document.body` 并支持主题切换实时重绘，确保深色主题首次打开报告默认匹配黑色风格。

## [2.4.0] - 2026-12-20

### Added（新增）

- **跨端共享本地隐私听歌统计核心与第 10 组黄金向量**：新增零外部依赖的 `player/core/stats.js` ↔ `android/core-algo/.../ListeningStats.kt` 与 `player/core/fixtures/stats.json`（33 组跨端测试向量在 CommonJS / 浏览器 VM / Kotlin 全量通过），实现防刷榜有效播放判定（`≥ 30s` 或 `≥ 50%` 且 `≥ 5s`）、本地磁盘路径与私有地址自动脱敏为可移植指纹（`local:<sha256>` 等，零路径/凭据落盘）、纯整数公历偏移计算（零时区漂移）、近 7 天 / 本月 / 今年（多年度） / 全部四维聚合、Top 曲目/歌手/专辑、24h 时段节律、12 周活跃热力图、Hi-Res/无损占比、当前与最长连续听歌天数、确定性听歌画像与趣味徽章，以及支持 5 秒防抖窗口的双端幂等合并。
- **Windows 端本地隐私统计看板与毛玻璃/液态玻璃视觉年报**：
  - 新增 `player/main/stats-ipc.js` 与 `player/renderer/modules/stats-view.js`，在混音与 WASAPI 独占双通路实时精确累计有效播放时长（复用同事件 ID 幂等续报，防崩溃丢失且不重复计次）；不改动主舞台常驻按钮，在曲库抽屉快捷栏与「设置 → 存储」提供入口与一键清空（二次确认）。
  - 零第三方图表库，采用原生 `<canvas>` 绘制高清 24 小时听歌曲线与 12 周可悬停热力图、跨音源彩色占比条与 Top 曲目/歌手/专辑榜（支持临时隐私隐藏单曲或来源，不删除原记录）。
  - 内置所见即所得高清离屏视觉年报生成器，支持「毛玻璃 / 液态玻璃 / 暗夜典藏」三套风格、「竖版 `1080×1920` / 方形 `1080×1080`」两种画幅及隐藏音源/隐藏曲名隐私选项，支持保存高清 PNG 与复制到剪贴板。
- **Android 端本地隐私统计看板与毛玻璃/液态玻璃视觉年报**：
  - 在 `PlaybackService` 实时采集有效收听时长并写入私有 `listening_stats.json`；在曲库首页顶栏与「设置 → 存储」提供入口与一键清空，弹出面板统一采用与播放列表一致的顶部小灰条防误触下拉关闭（`handleDragOnly = true`）。
  - 新增零外部图表依赖的 `StatsReportSheet`（Compose 原生 `Canvas` 24h 节律曲线、12 周热力图、音源占比、Top 榜单与隐私筛选）与 `StatsCardExporter`（原生 Android `Canvas` / `Bitmap` 离屏渲染 `1080×1920` / `1080×1080` 毛玻璃 / 液态玻璃 / 暗夜典藏年报），支持 Android 10+ 免权限保存高清 PNG 到系统相册（`Pictures/NckikMusic`）及一键调起系统分享。
- **跨端脱敏备份与局域网扫码可选幂等合并统计**：`.nckik-backup.json` 与局域网一次性二维码互传新增可选 `listeningStats` 同步开关（设置 → 存储可自由开关，保持旧版向后兼容），导入合并严格幂等去重且本地曲目通过 `local:<sha256>` 自动归并同一曲目。

### Changed（变更）

- **全量回归门禁与双端实测验收**：新增 `player/tools/test-stats.mjs`（并纳入 `.github/workflows/{ci,release}.yml`）、实窗探针 `player/demo/probe-v24.js` 以及 Android `ListeningStatsGoldenTest`、`ListeningStatsStoreTest`；同步更新 WASAPI 引擎 `nckik-audio.exe` 至 `2.4.0` 与 `:core-algo` 至 `2.4.0`（10 组黄金向量）。Windows 16 套纯 Node 测试（含 `test-core` 800 项）与 5 套实窗探针（208 项断言）、Android 247 项单测与 Release Lint 全绿（正式签名 `arm64-v8a` Release APK 体积仅 **`2.84 MB`**）。

## [2.3.0] - 2026-12-20

### Added（新增）

- **跨端共享多维曲库索引核心与第 9 组黄金向量**：新增零外部依赖的 `player/core/library-index.js` ↔ `android/core-algo/.../LibraryIndex.kt` 与 `player/core/fixtures/library-index.json`（80 组跨端测试向量在 CommonJS / 浏览器 VM / Kotlin 全量通过），内置覆盖 5,167 个简繁常用汉字的确定性拼音首字母索引、`歌曲 / 专辑 / 歌手 / 文件夹树 / Hi-Res` 五维分组、跨字段与拼音缩写即时检索，以及带双语译文与时间偏移烘焙的 `.lrc` 导出构建。
- **双端五维本地曲库视图与拼音简拼检索**：
  - **Windows 端**：本地曲库抽屉升级为 `歌曲 / 专辑封面墙 / 歌手 / 文件夹树 / Hi-Res` 五维切换，支持拼音简拼即时搜索、专辑内批量修改标签、整组播放与全维度空态提示。
  - **Android 端**：本地曲库页升级五维毛玻璃/液态玻璃切换条、手机 2 列 / 平板横屏多列专辑封面墙、文件夹面包屑浏览、Hi-Res 自动规格识别与拼音简拼即时检索。
- **全 6 格式零重依赖本地标签/封面编辑与歌词回写**：
  - 双端分别落地原生字节级安全写回器（Windows `player/main/tag-writer.js`、Android `AudioTagWriter.kt`），完整支持 **FLAC / MP3 / M4A / OGG / OPUS / WAV** 标题、歌手、专辑、年份、曲目号、内嵌封面与内嵌歌词写回，以及一键导出同目录 `.lrc`（含双语译文与单曲时间偏移烘焙）；强制采用临时文件写后结构校验与安全替换（Windows 增加短暂占用退避重试），完整保留原有无关标签（如 ReplayGain）与原始音频载荷（6 种格式经 FFmpeg 独立解码写回前后 PCM 逐字节一致），CUE 分轨仅开放导出外挂 `.lrc` 保护整轨原盘；Android 兼容 SAF 与 `MediaStore.createWriteRequest` 授权，专辑批量编辑自动留空合辑不一致字段防误覆盖。
- **Windows 居中音乐律动升级为镜像对称细柱波形**：将桌面端「居中紧凑」频谱升级为 52–68 根纤细均匀、围绕水平中线上下镜像对称伸展的圆角柱阵波形（余弦平滑插值 + 预缓存几何包络与垂直光泽渐变，零帧内重复分配）；双栏有歌词时优雅对齐右侧歌词列下方，隐藏歌词或窄屏时自动居中，完整保留大小缩放、透明度与「背景通栏」模式。
- **Android 底部音源悬浮栏可滑动玻璃焦点框 & 设置页全系防误触统一**：
  - 将 `FloatingSourceBar` 重构为单一连续流动的毛玻璃/液态玻璃焦点胶囊框，支持点击弹簧滑移、与 `HorizontalPager` 翻页 1:1 实时联动，以及在底栏直接按住横向拖动（起手保留相对抓握偏移零跳变、带柔和缩放高光与触觉反馈、松手吸附切页）。
  - 将设置界面（`SettingsSheet`）及 PEQ 调音、音频输出、标签编辑器、私有曲库、局域网串流等弹窗统一升级为与播放列表一致的「仅顶部小灰条 1:1 跟手下滑关闭」防误触机制，正文滚动与滑块拖动零误关，二级设置页支持返回键回首页且手柄下拉直接收起不卡死。

### Changed（变更）

- **全量回归门禁与双端实测验收**：新增 `test-tag-writer.mjs`、`test-local-views.mjs`、`probe-v23.js`（并纳入 `.github/workflows/{ci,release}.yml`）及 Android `LibraryIndexGoldenTest`、`AudioTagWriterTest`、`LocalLibraryViewsTest`、`FloatingSourceIndicatorTest`；同步更新 WASAPI 原生引擎 `nckik-audio.exe` 至 `2.3.0`，Windows 15 组纯 Node 测试（896 项 + 2 套）与 5 套实窗探针（228 项断言）、Android 244 项单测与 Release Lint 全部零失败通过（正式签名 `arm64-v8a` APK 体积约 **`2.79 MB`**）。

## [2.2.0] - 2026-12-20

### Added（新增）

- **PC ↔ 手机局域网无损串流、远程遥控与双向播放接力**：
  - **Windows 端**：新增 `player/main/lan-stream.js` 与 `lan-stream-ipc.js`，在「设置 → 存储 → 局域网串流与手机遥控」支持按需手动启停只读局域网媒体与遥控服务（仅监听私网 IPv4、192-bit 随机配对码与二维码、常量时间 Token 校验、连续 20 次鉴权失败自动熔断、零本机路径泄漏）；提供曲库搜索分页 API、RFC 7233 `Range` 断点无损直出流（含 CUE 分轨边界头）、封面与 `.lrc` 歌词直出、白名单遥控指令与双向播放接力（`PC ↔ 手机`）。
  - **Android 端**：新增 `LanLinkClient` 与升级版局域网互联面板（`LanTransferSheet` + `LanLinkPanel`），扫码或粘贴配对链接后可直接浏览搜索「我的电脑曲库」免拷贝无损串流播放、实时遥控电脑播放/切歌/音量并查看 WASAPI 独占与信号链路状态、以及一键在手机与电脑之间无缝接力队列与精确播放进度。
- **双端 Navidrome（Subsonic REST API）与 WebDAV 私有云曲库**：
  - **Windows 端**：新增零外部依赖的 `player/sources/navidrome.js`（Subsonic v1.16.1 盐值 + MD5 令牌认证、不传明文密码、搜索/歌单/专辑/`format=raw` 原码率直出流与同步歌词）与 `player/sources/webdav.js`（`PROPFIND` 混合命名空间递归扫描、增量 ETag 缓存、Basic/Bearer/匿名鉴权及同目录 `.lrc`/`.zh.lrc`/`cover.*` 自动配对）；通过 Electron `safeStorage`（DPAPI）加密保存私有源凭据并新增 `privaudio://` 协议与 WASAPI 独占回环代理，在「设置 → 账号」配置并在曲库「私有曲库」直接融入统一队列。
  - **Android 端**：新增原生 `NavidromeProvider`、`WebDavProvider`（带 XXE 防护与安全路径校验）、`PrivateStreamDataSource`（禁用重定向并绕过共享磁盘缓存以防凭据泄露）与 `PrivateLibrarySheet` 浏览面板；所有私有源密码、令牌与局域网配对码仅保存在 Android Keystore AES-GCM，绝不写入 `.nckik-backup.json`。

### Changed（变更）

- **全量安全与回归门禁升级**：新增 `test-lan-stream.mjs`、`test-private-sources.mjs`、`test-desktop-integration.mjs`（并纳入 CI 与 Release 工作流）以及 Android `LanLinkClientTest`、`NavidromeProviderTest`、`WebDavProviderTest`、`PrivateLibraryIntegrationTest`（Android 全量 **224 项**单测与 Lint 全绿，Windows 13 组纯 Node 测试与实窗探针全绿，WASAPI 引擎同步至 `v2.2.0`）；修复 Windows 端私有曲库卡片双栏输入框在 `860×560` 最小窗口下的横向溢出；同步更新 `README.md`、`SECURITY.md` 与 `docs/v2.0-roadmap.md`。

## [2.1.0] - 2026-12-20

### Added（新增）

- **跨平台共享 PEQ / AutoEQ 核心与第 8 组黄金向量**：新增零依赖 `player/core/peq.js` ↔ `android/core-algo/.../Peq.kt` 与 `player/core/fixtures/peq.json`（38 组跨端测试向量在 CommonJS / 浏览器 VM / Kotlin 全量通过），支持标准 EqualizerAPO / AutoEQ `.txt` 解析（含 `Preamp`、`PK / LSQ / LSC / HSQ / HSC`、`ON/OFF` 与容错警告）与无损导出、64 位双精度 RBJ Biquad 系数计算、61 点对数频响曲线采样、防削波前级分析以及按输出设备记忆预设；`peq` 正式纳入 `.nckik-backup.json` 跨端脱敏备份白名单。
- **Windows 桌面端双通路 PEQ / AutoEQ 引擎与调音界面**：混音模式按需懒加载 Web Audio `GainNode` + `BiquadFilterNode` 级联滤波（默认关闭时不创建 `AudioContext`，与音乐律动 `AnalyserNode` 无冲突共存）；WASAPI 独占原生引擎 `nckik-audio.exe`（`v2.1.0`）内置零分配 64 位双精度 TDF-II Biquad 滤波链与 `set_peq` RPC（覆盖全部 5 种 PCM/浮点输出格式，开启 Bit-Perfect 直通旁路时严格保持零修改位完美直通）；在「设置 → 播放」新增实时频响曲线 `<canvas>`、AutoEQ `.txt` 导入/导出、A/B 临时旁路对比、一键自动防削波、频段编辑与按输出设备自动记忆预设，音质浮层「信号链路」实时展示 PEQ 启用或位完美旁路状态。
- **Android 原生 64 位浮点 PEQ 引擎与调音面板**：新增 Media3 `PeqAudioProcessor`（64 位双精度 TDF-II 级联滤波，支持 PCM 16/24/32-bit 与 Float32、禁用/位完美旁路时逐字节零修改直通及防削波限幅），串联于 `RhythmAudioProcessor` 之前并与 USB 独占/信号链路卡片联动；新增 `PeqSheet` 调音面板（可由「设置 → 播放」或播放页「音频输出」直达），支持实时 Compose `Canvas` 频响曲线图、削波风险预警与一键自动防削波、SAF 导入/导出 AutoEQ `.txt`、A/B 对比试听、最多 20 段自定义编辑及按输出设备记忆预设。

### Changed（变更）

- **完善测试覆盖与 CI 门禁**：新增 `player/tools/test-peq-renderer.mjs`（并纳入 `.github/workflows/ci.yml`）、`PeqGoldenTest`、`PeqAudioProcessorTest` 与 `PeqEditingTest`；修复桌面端启动时在离线输出设备上误清已保存 `sinkId` 的问题；Windows 端 10 组纯 Node 测试与实窗探针、Android 端 213 项单测（`:core-algo` 22 项 + `:app` 191 项）与 Lint 全部通过。

## [2.0.0] - 2026-12-20

### Windows 与 Android 同步正式发布

- **跨端备份**统一不可播放策略，`unplayableAction` 支持换源（`fallback`）和跳过（`skip`），同时保留旧版 `autoSourceFallback`。两端可通过文件或局域网迁移主题、音质、配词与歌词偏移。
- **Windows** 将 WASAPI 原生引擎同步至 2.0.0。音质浮层新增「信号链路」，显示系统混音、独占输出、软件音量、ReplayGain 增益或位完美直通及旁路状态。
- **Android** 将截至 beta.9 的功能纳入正式版，涵盖多音源账号与歌单、CUE 分轨、逐字与悬浮歌词、双玻璃主题、本机字体与背景、USB 双引擎、信号链路、在线缓存和桌面小组件。
- **安全与持续集成**补充 Windows DPAPI、Android Keystore AES-GCM、可选授权与本机素材脱敏说明。协议测试覆盖新旧策略兼容，CI 检查共享黄金向量、桌面 Node 测试、Android 单测、Release Lint 和 arm64-v8a APK 的 10 MiB 上限。

## [android-v1.9.0-beta.9] - 2026-12-20

### Added（新增）

- **Android 14+ USB 独占双引擎（官方位完美 + NDK 用户态 UAC1/UAC2 兜底）**：在「设置 → 播放 → USB 独占输出」新增四档模式（关闭 / 自动（官方优先）/ Android 14+ 位完美 / NDK 用户态独占）；优先通过 Android 14+ 官方 `AudioMixerAttributes.MIXER_BEHAVIOR_BIT_PERFECT` 与 `AudioTrack.setPreferredDevice` 实现零重采样位完美直通，在未开放官方直通的 ROM 上自动提供轻量 C++17 NDK 用户态 USB Host 驱动（`libnckik_usb_audio.so`，`arm64-v8a` 仅 `13 KB`，基于 `usbdevfs` SPSC 环形缓冲与分数帧等时 URB 调度，支持 UAC1/UAC2 描述符解析、采样率协商与 DAC Feature Unit 硬件音量步进）；独占激活时自动旁路 ReplayGain，USB DAC 拔出时立即暂停并提示防外放爆音。
- **音频信号链路可视化（Audio Path）**：在播放页「音频输出」浮层新增三阶段信号链路卡片，实时呈现「音频源（编码 / 采样率 / 位深 / 声道 / Hi-Res 标识）→ 处理（原始 PCM 直通 / ReplayGain 增益 / USB 独占自动旁路）→ 输出（系统混音 / 低延迟 AAudio / 位完美 USB / NDK 用户态独占与协商参数）」，在用户态 USB 独占支持硬件音量时同步提供 DAC 硬件音量滑条。
- **在线音频边听边存（Media3 `SimpleCache`）**：在「设置 → 存储 → 在线音频边听边存」支持配置 LRU 缓存上限（关闭 / `512 MB` / `1 GB` / `2 GB`，默认 `512 MB`）、实时统计缓存占用与一键清理；采用按「曲目 ID + 音质」派生的稳定缓存键隔离过期 CDN 链接，异常自动回退不中断播放，本地文件绝不重复缓存。
- **本机自定义背景图导入**：在「设置 → 外观 → 自定义背景图」支持 SAF 导入 JPEG / PNG / WebP 图片（`20 MB` 上限、文件头魔数校验、最大 `1600px` 缩放与原子落盘），提供模糊度（`0–24 dp`）与对比度护栏暗化遮罩（`25%–85%`）调节及一键恢复封面背景；脱敏备份与主题导出严格剥离本机路径。
- **原生桌面播控小组件（4×1 / 4×2 响应式）**：新增零冗余依赖的 `PlaybackWidgetProvider`（深色磨砂圆角样式、Android 12+ 响应式尺寸自适应与圆角封面同步），支持在手机桌面直接切歌、播放/暂停与点击唤起主舞台。

### Changed（变更）

- **完善测试门禁与原生构建配置**：接入 NDK `27.2.12479018` + CMake `3.22.1` 标准构建与 16 KB 页对齐校验，补充 `AudioPathStateTest`、`UsbUacDescriptorParserTest`、`OnlineAudioCacheStoreTest`、`CustomBackdropStoreTest`、`PlaybackWidgetStateTest` 与 `PlaybackSettingsTest`（全量 **198 项**单测：`:core-algo` 19 项 + `:app` 179 项，Lint 零错误；`arm64-v8a` 正式签名 APK 体积约 **`2.62 MB`**）；同步更新 `docs/v2.0-roadmap.md` 纳入 `v2.1.0`（PEQ / AutoEQ）与 `v2.2.0`（PC↔手机局域网串流遥控 + WebDAV / Navidrome）规划。

## [android-v1.9.0-beta.8] - 2026-12-19

### Added（新增）

- **全局本机导入字体（极简模式）**：在「设置 → 外观 → 应用字体」新增 SAF 字体导入（支持 `.ttf / .otf / .ttc` 与可变字体，自动拦截不支持的 `.woff/.woff2` 并提示；内置 `25 MB` 体积上限、文件头魔数校验与 `Typeface` 预解析防崩溃，原子落盘至私有目录并清理旧文件）；导入后全局实时生效于应用界面、排版预览卡与桌面悬浮歌词，支持一键恢复系统默认，脱敏备份不导出本机路径。
- **Android 全局桌面悬浮歌词（含自定义颜色、0% 默认底板与严格居中布局）**：新增 `DesktopLyricOverlay` / `DesktopLyricState` 原生 `WindowManager` 悬浮窗控制器，挂靠前台 `PlaybackService`（切后台自动加载新曲歌词续播、暂停停帧节能）；支持单层 `LinearGradient` 无闪烁逐字着色与长句滚动、首次开启自动引导悬浮窗授权、自定义已唱高亮色（8 项精选预设含跟随主题 + `#RRGGBB` 输入）与未唱文字色（3 项预设含适配浅底炭黑 + `#RRGGBB` 输入）及按亮度自动切换深/浅柔和阴影、背景透明度默认 `0%`（可调 `0%–90%`）、字号与双行/双语切换；未开启防误触时操作按键居中置于歌词正下方胶囊内，确保锁定与未锁定时歌词始终严格水平居中且切换不跳动，锁定态兼容 Android 12+ 触摸穿透规则。
- **不可播放曲目处理策略（换源 / 直接跳过二选一）**：在「设置 → 播放 → 不可播放曲目处理」提供「切换其他音源播放」与「直接跳过下一首」两种策略（兼容旧 `autoFallback` 与跨端备份字段）；选择「直接跳过下一首」时遇到无版权灰歌、试听片段或取流失败不再跨源搜歌，发轻提示并自动切入下一首，同时内置 `UnplayableSkipGuard` 整队列防死循环护栏（单曲循环或整队列均不可播时安全停止并提示）。
- **单曲歌词时间偏移微调与双语开关**：在播放页「更多」菜单新增单曲独立歌词偏移微调（`±0.1s`、点击归零，`[-15.0s, +15.0s]`，最多 200 条 LRU 并经 `PlaylistCodec` 支持本地指纹与在线曲目跨端备份互通）以及双语译文显示开关。

### Changed（变更）

- **补齐测试覆盖与路线图同步**：新增 `UnplayableTrackPolicyTest`、`CustomFontStoreTest`、`DesktopLyricStateTest` 与 `AppPreferencesIntegrationTest`（全量 162 项单测：`:core-algo` 19 项 + `:app` 143 项，Lint 零错误），同步更新 `docs/v2.0-roadmap.md` 纳入 `v1.9.0-beta.8` / `v1.9.0-beta.9` 规划。

## [android-v1.9.0-beta.7] - 2026-12-19

### Fixed（修复）

- **彻底修复歌词填充条倒吸与阶梯卡顿**：移除基于 60ms 轮询的 100ms 线性进度 `tween` 与滞后的 `SideEffect` 退场快照；新增 `LyricClock` 与 `PlaybackPositionClock`，以 `withFrameNanos` 逐帧驱动活跃歌词与间奏进度并过滤 `< 350ms` 的 Media3 时钟微回跳，切行退场直接冻结在绘制阶段最后已渲染的精确位置；同时透传 `seekRevision`，确保手动微调进度条、点击跳句、暂停定位、切歌与单曲循环重播立即响应。
- **彻底修复歌词播放与切行闪烁**：取消 `ActiveLyric` 与普通 `Text` 的动态挂载卸载以及双层 `Text` + `ClipOp.Difference` 裁剪，重构为单层 `Text` + `BlendMode.DstIn` 8px 柔边渐进遮罩（支持多行折行、RTL、空格与 Emoji 代理对）；修正 `lyricUnsungAlpha` 亮度公式，确保任意行距变化下 `highlight -> 0` 时未唱透明度恒精确收敛至 `1f`；将行级动画延迟至图层/绘制期读取并移除嵌套于边缘模糊下的逐行动态 `BlurEffect`，消除 HWUI RenderNode 重建闪烁。
- **补齐回归测试与既有 Lint 清理**：新增 `LyricClockTest`、`LyricWipeTest` 并扩展 `LyricsOverlayTransitionTest`（全量 99 项单测：`:core-algo` 19 项 + `:app` 80 项），同步修复 `NckikTheme.kt` 自动主题与 `themes.xml`（API 26 兼容）两处既有 Lint 错误。

## [android-v1.9.0-beta.6] - 2026-12-14

### Added（新增）

- **队列管理与歌单重命名**：播放列表「当前队列」曲目菜单新增「上移一位」「下移一位」「移出队列」（保留搜索前原始下标与曲目身份一致性校验，支持重复曲目精准操作且不中断当前播放）；本地自建歌单详情页右上角操作菜单新增「重命名歌单」。
- **播放失败一键重试与大屏响应式多列**：播放舞台（横屏与竖屏）在播放出错时呈现跟随背景明暗的高对比度错误重试条，一键原地重试当前曲目；曲库首页推荐网格在折叠屏、平板与横屏宽度下自动扩展至 3–4 列（手机竖屏保持 2 列）。
- **跨端核心协议与全来源配词备份全对齐**：与 Windows 桌面端共享 `glassStyle`（毛玻璃/液态玻璃）、`quality: "hires"` 与全来源脱敏 `lyricBindings`（含 `saveTr` 译文偏好、旧版 `bilLyricBindings` 按时间戳择新合并、跨端导入后在线懒加载缓存、以及先导入备份后扫描曲库时的自动指纹重绑）。

### Fixed（修复）

- **彻底修复歌词页播完退场闪烁**：统一激活与非激活态 `Bold` 字重消除重排抖动；底层未唱区域以 `ClipOp.Difference` 裁除已唱部分并冻结退场进度，将未唱区透明度映射为精确线性屏幕亮度收敛（覆盖各距离行全程单调无过冲、无下探回升）；模糊改为量化缓存 `BlurEffect` 消除动态插拔 `Modifier.blur` 闪烁。
- **修复播放页底栏安全区双倍内边距**：将 `PlayerStageScreen` 底部控件与工具栏的 `.navigationBarsPadding().safeDrawingPadding()` 合并为单次 `WindowInsets.safeDrawing.only(Bottom + Horizontal)`。
- **完善 CI 质量门禁**：GitHub Actions `android-build` 正式纳入 `:app:testDebugUnitTest`（67 项单测）与 `:app:lintVitalRelease` 门禁。

## [1.7.6] - 2026-12-14

### Added（新增）

- **毛玻璃 / 液态玻璃双材质切换与无染色滚动边缘**：在「设置 → 外观」新增玻璃材质切换控件（`#segGlassStyle`，支持毛玻璃与 Apple 风格液态玻璃，自动遵循省电低动效降级），并通过纯透明度平滑 `mask-image` 消除歌词栏、播放列表、曲库与设置区滚动边缘染色；支持随 `.nckik-theme.json`、`.nckik-backup.json` 及局域网扫码双向互通。
- **全来源持久化配词记忆与自动在线配词**：将原 B 站配词记忆扩展至本地与全部四大在线来源（支持手动配词、清除与一键恢复默认，本地曲目保留同目录 `.lrc` 旁挂优先且同步记录跨端绑定）；原「哔哩哔哩自动配词」开关升级为全来源「自动在线配词」（兼容旧配置键 `bilAutoLyric`）。
- **宣传片生成脚本文档入库**：将 `promo/` 宣传片生成脚本、Apple Keynote WebGL2 渲染管线及说明文档纳入仓库（大体积视频/封面产物由 `.gitignore` 递归忽略）。

### Fixed（修复）

- **修复 Hi-Res 备份校验与配词边缘竞态**：将 `hires` 正式纳入共享核心 `quality` 备份白名单；修复点击「恢复默认」歌词时 200ms 设置防抖窗口回命中旧绑定、顺序预取绕过无词自动匹配及缓存纯元标签（如 `[ar:...]`）空词的问题。

## [android-v1.9.0-beta.5] - 2026-12-13

### Added（新增）

- **全局 Design System 与九档同心圆角体系**：新增 `NckikDesignTokens.kt` 统一管理 4dp 基准间距、十档中文排版、弹簧/时长动效与 `GlassLevel` 六级空间层次（`Subtle` / `Card` / `Control` / `Floating` / `Sheet` / `Elevated`）；将用户可调圆角平滑映射为九档有序圆角并引入 `concentricRadius()` / `concentricShape()` 同心圆角与 `interactiveGlass` 按压缩放回弹反馈。
- **双悬浮玻璃胶囊布局与设置页实时材质预览**：曲库首页升级为参考 Apple Music (iOS 26) 的底部**悬浮迷你播放器 + 悬浮四音源导航胶囊**双层通透布局（配套 4 枚统一线条音源图标、同心封面与底缘内缩进度细轨，软键盘弹起自动避让）；设置页外观新增 `GlassMaterialPreviewCard` 实时双材质预览与排版实时预览（滑块拖动即时响应、松手落盘）。
- **播放与歌词体验精修**：展开播放舞台时首页微缩退隐、顶角连续过渡并新增顶部收起指示条与封面播放呼吸缩放；背景封面与主色切换延长至 `750ms` 三层柔和径向光；进度条升级为 `4dp → 9dp` 弹性扩展轨道与防回跳保护；歌词支持手动浏览暂停自动跟随（约 `3.5s` 自动回归，点句即时居中）；全面统一所有底部面板与对话框标题栏、间距、轻量 `GlassBadge` 与局域网取景框动态圆角。

### Changed（变更）

- **单通道 AGSL 渐进式滚动边缘高斯模糊（彻底消除边缘染色条）**：在 `ScrollEdgeBlur` 与 `LyricsOverlay` 中移除双层模糊副本、列表染色 `veil`、`LyricsEdgeFrost` 及底部 `MiniPlayerFrost`，改为单通道 `RuntimeShader` 原位渐进高斯模糊 + `smoothstep` 纯透明渐隐（阅读区 100% 直通，边缘过渡平滑无色带、无硬切线，API 26–32 与低动效自动降级）。
- **精简播放页底部功能区**：移除 `BottomUtilityBar` 外层长条形胶囊底框，让音频输出、账号头像与睡眠定时按键直接清爽悬浮在动态背景上；`build.gradle.kts` 新增按需 `-PuniversalRelease=true` 开关用于模拟器测试，默认 Release 仍保持 `arm64-v8a` 精简包。

### Fixed（修复）

- **显著优化双材质渲染与滚动性能**：为悬浮玻璃采样引入降采样离屏缓存（毛玻璃 `0.25×`、液态玻璃背景 `0.5×`，前景文字保持原生清晰度）、AGSL 边缘色散由 7 采样优化为 3 通道 RGB 光学色散并加入 `LiquidBackdrop.revision` 脏标记缓存与零尺寸防除零保护；`PlayerBackdrop` 切歌预柔化缓存封面消除每帧全屏 `72dp` 高斯模糊；首页与播放舞台隐藏态跳过整树 `measure` 测量；全量 76 项单元测试（`:core-algo` 18 项 + `:app` 58 项）与 `lintVitalRelease` 全部通过。

## [android-v1.9.0-beta.4] - 2026-12-12

### Added（新增）

- **液态玻璃与毛玻璃双材质主题自由切换**：在「设置 → 外观 → 主题与配色」新增「玻璃材质」选项（默认保留既有「毛玻璃」，可一键切换「液态玻璃」并支持 `210ms` 平滑材质过渡、设置持久化与备份兼容）。
- **原生 AGSL 液态玻璃光学引擎（参考 `Kyant0/AndroidLiquidGlass`）**：新增 `LiquidGlass.kt`，在 Android 13+ 非省电模式下通过 `RuntimeShader` 与链式 `RenderEffect` 实现圆角 SDF 凸透镜折射、ROYGCBP 七段边角色散、45° 方向性 SDF 镜面高光描边、鲜活度（Vibrancy）增强与轻度光学模糊；在 Android 12、Android 8–11 与省电低动效模式下自动分级降级。
- **核心场景实时背景折射与全组件适配**：全局卡片、弹窗、底部面板、下拉菜单、按钮、开关、滑块、搜索框与音源选项均随材质切换；液态模式下曲库底部悬浮迷你播放器复用列表图层实时折射滚动封面，播放舞台横竖屏底栏升级为悬浮液态玻璃胶囊；同步更新 `THIRD_PARTY_NOTICES.md` 与 Apache-2.0 致谢声明，全量单测增至 71 项（`:core-algo` 18 项 + `:app` 53 项）全部通过。

## [android-v1.9.0-beta.3] - 2026-12-12

### Added（新增）

- **在线配词持久化记忆（在线与本地全覆盖）**：新增原子持久化存储 `LyricMatchStore`（500 条 LRU 上限），按曲目 ID 永久记住用户手动选择或清除的配词结果并完整保留逐字（`yrc`）与双语翻译（`tr`）及分轨偏移；再次播放自动命中且无需重复联网；配词面板新增已记住状态提示与「恢复默认」一键还原。
- **曲库与播放列表顶部模糊过渡**：新增可复用 `ScrollEdgeBlur` 与 `SheetLazyColumn` 组件，在曲库首页音源标签下方及播放列表/歌单详情二级弹窗列表顶部提供随滚动平滑显现的渐进式真实高斯模糊与 `DstIn` 羽化过渡（API 31+ 共用单层 `GraphicsLayer` 避免嵌套录制，低版本及低动效模式自动降级）。

### Changed（变更）

- **播放列表二级界面防误触下滑关闭与跟手拖曳**：在 `LibraryQueueSheet` 与 `PlaylistDetailSheet` 拦截内容区剩余嵌套滚动与非滚动区垂直拖曳，改为仅在顶部 `48.dp` 标志小灰条区域响应 1:1 跟手垂直拖曳（附带位移 + 速度双重防误触阈值、弹簧回弹与小灰条触控反馈），同时保留点击灰条、遮罩与返回键关闭。

### Fixed（修复）

- **修复播放界面部分专辑封面未显示**：抽取共享远端封面加载器 `RemoteArtworkLoader` 统一供列表缩略图、播放主舞台与通知栏复用，补齐 `User-Agent`、按域名匹配 `Referer`（B 站 / 网易云 / QQ 音乐 / 酷狗）、HTTPS 规范化、最多 5 跳重定向与 `8 MB` 上限；播放页先用列表已缓存缩略图即时占位并升级至 `800px` 高清封面，失败时自动回落缩略图并修复切歌竞态；新增 17 项 App 单测（全量 63 项单测通过）。

## [android-v1.9.0-beta.2] - 2026-12-12

### Added（新增）

- **全局毛玻璃设计语言与五级动态圆角体系**：在 `NckikTheme` 建立派生自用户可调圆角（`6–22 dp`）的五级圆角阶梯（`sheet` / `card` / `control` / `thumb` / `badge`）与毛玻璃令牌，新增 `GlassSurface.kt` 公共组件库（`GlassModalSheet`、`GlassDialog`、`GlassDropdownMenu`、`GlassCard`、`GlassSection`、`GlassChoiceRow`、`GlassTextField`、`GlassSwitch`、`GlassSlider`），并在 Android 12+ 启用窗口级真实背景高斯模糊（省电低动效模式自动停用）；重点重构设置页为 5 张毛玻璃分类卡与 13 个分组卡，全面统一曲库、播控弹层、队列、歌单、登录弹窗与下拉菜单视觉语言。
- **统一在线配词功能（合并原「B 站自动在线配词」）**：在播放页 `...` 更多菜单与所有曲目的空歌词页接入毛玻璃「在线配词」面板（`LyricMatchSheet`），支持网易云 / QQ 音乐双源并发改词检索、逐字/双语候选预览、一键自动匹配、应用（本地曲目同步保存旁挂 `.lrc`）及会话级清除；设置项合并升级为「自动在线配词」，为 B 站视频及任意无歌词曲目自动补配歌词。

### Changed（变更）

- **歌词间奏 `…` 动态展开与收起过渡**：移除间奏槽位常驻空白高度，未播到或播完间奏后收起为 `0.dp`；进入与离开间奏时平滑执行高度展开/收起 + 淡入淡出 + 轻微缩放动画，退场冻结最后有效进度防闪烁，并补偿展开/收起滚动高度防跳动。
- **歌词页上下防误触保护**：竖屏歌词页按触摸点视口纵坐标过滤歌词点句跳转，顶部专辑封面/标题栏与底部播放控件栏区域不再穿透触发歌词跳转或点击波纹，同时保留左右滑切页、歌词滚动与各按键正常交互。
- **细节精修**：修复下拉菜单在半透明底色下的阴影透底双层框问题，移除曲库歌单/推荐卡片文字下方多余的白色圆角底板；新增 21 项单元测试（总计 28 项 App 单测 + `:core-algo` 全部通过）。

## [1.7.5] - 2026-12-12

### Added（新增）

- **桌面端支持直接添加到当前账号歌单**：升级「加入歌单」弹层（`#popPlPicker`），在原有本地自建歌单之外新增「当前账号歌单」区域，支持将曲目直接写入网易云音乐、QQ 音乐与哔哩哔哩（收藏夹）官方歌单，同源直写、跨源/本地自动高置信度匹配，并内置防连点锁、切号冲突校验与歌单缓存刷新。
- **播放列表歌曲与歌单封面展示**：为播放列表当前队列、插入歌曲、选择歌单以及曲库用户列表和 QQ/酷狗搜索结果统一补齐封面缩略图（多源 HTTPS 直连与缓存管线、无封面首字磁贴优雅回退，并按容器隔离 `IntersectionObserver` 且保持 `46px` 虚拟滚动行高）。

### Fixed（修复）

- **修复上一首归零与下一首偶发无响应**：移除点击「上一首」时播放超过 3 秒先跳回 0 秒的行为，直接切回上一曲；引入待播队列游标（`pendingQueueIndex`）、预检超时保护与手动边界处理，解决异步切歌期间连点下一首/上一首无响应或停留在原曲的问题。

### Changed（变更）

- **精简界面冗余元素**：移除输出设备浮窗底部的默认 `setSinkId` 说明文字，并保持底栏清爽（曲目行与播放列表行继续提供「加入歌单」入口）。
- **新增 3 组桌面端自动化测试并纳入 CI/Release**：新增 `test-playback-step.mjs`、`test-account-playlist.mjs` 与 `test-picker-ui.mjs`。

## [android-v1.9.0-beta.1] - 2026-12-12

### Added（新增）

- **Android 原生客户端首个公测版（`arm64-v8a`，`2.44 MB`）**：基于 Kotlin + Jetpack Compose + Media3 构建，纯 Kotlin 模块 `:core-algo` 100% 通过与桌面端共享的 7 组跨端黄金向量。
- **曲库首页与连续形变播放/歌词舞台**：首页按时段问候语、搜索栏、横排自建歌单与双列推荐歌单，左右滑动切换网易云 / QQ 音乐 / 哔哩哔哩 / 本地曲库；迷你播放栏上滑进入播放舞台、左滑进入歌词页（封面位移过渡、高斯模糊层、10 秒无操作渐隐控播栏及与桌面一致的 `>3s` 间奏 `…` 呼吸动效）。
- **三平台官方扫码登录、在线歌单写入与 Hi-Res 音质**：支持网易云音乐、QQ 音乐、哔哩哔哩官方扫码登录与账号切换；支持直接将曲目添加到当前在线账号歌单；输出设备面板内置媒体音量滑条与四档在线音质（含 Hi-Res FLAC）无缝热切。
- **应用内 GitHub 更新与局域网互传**：内置 GitHub Releases 自动检查更新（API 优先 + Atom 回退 + APK 魔数与 `SHA256SUMS.txt` 校验）及桌面/安卓双向二维码备份互传。

## [1.7.4] - 2026-12-12

### Added（新增）

- **桌面端新增 Hi-Res 最高音质档位**：网易云音乐（`hires → lossless → exhigh`）、QQ 音乐（`RS01` 24-bit FLAC → `F000` → `M800` → `M500`）、哔哩哔哩（`fnval=4048` 优先 Hi-Res FLAC 音轨）与酷狗可选网关均接入 Hi-Res 解析与自动降级。
- **Android 原生客户端（`android/`，`v1.9.0-beta.1`）**：基于 Jetpack Compose + Media3 构建，与桌面共享 7 组跨端核心黄金向量（`:core-algo` 100% 通过），支持曲库首页、单路由连续形变播放/歌词舞台（含桌面一致的 `>3s` 间奏 `…` 呼吸动效）、网易云/QQ音乐/哔哩哔哩官方扫码登录与在线歌单写入、Hi-Res 无缝切档、音量/输出设备/睡眠定时面板、局域网双向互传及 GitHub 应用内检查更新（API 优先 + Atom 回退 + SHA-256 校验）；开启 R8 与 ABI 拆分后正式签名 `arm64-v8a` APK 体积仅 `2.44 MB`。

### Fixed（修复）

- **桌面端 GitHub 更新器跳过纯 APK 发布**：`player/updater.js` 在 API（`per_page=30`）与 Atom 回退路径中均仅筛选含 `.exe` 资产的 Release，避免 Android 端独立发小版本时误触发 Windows 更新提示；新增 `player/tools/test-updater.mjs` 并纳入 CI。

### Changed（变更）

- **桌面端音质浮层精简**：移除「来源」「请求音质」「编码」「是否无损」「ReplayGain」与冗余提示文案，并调整 `Hi-Res` 单行排版，保留「实际码率」「时长」「歌词」与换源匹配。

## [1.7.3] - 2026-12-10

### Added（新增）

- **哔哩哔哩音源在线自动配词与手动绑定**：播放哔哩哔哩曲目时异步清洗视频标题噪音（解码 HTML 实体、剥离画质/音质标签与 UP 主干扰、过滤短片段与长播客）并按高置信度自动匹配在线歌词；优先检索网易云音乐（支持 `yrc` 逐字歌词与译文，配词搜索跳过封面详情以减半延迟），未命中原唱或仅命中翻唱/改编版时自动回落 QQ 音乐匿名搜词（内置 `2001` 限流 90 秒冷却保护）。
- **B 站手动配词、清除与设置开关**：复用既有歌词配词弹层（`#popLyrMatch`）为 B 站曲目提供改词重搜、逐字/译文实时预览、绑定歌词与「清除歌词」（关闭该视频在线配词）功能；「设置 → 播放」新增「哔哩哔哩自动配词」开关（默认开启），开关与轻量绑定映射（上限 500 条）同步纳入 `.nckik-backup.json` 脱敏备份，歌词正文落盘于缓存目录（7 天 TTL）并随缓存清理同步释放。

### Changed（变更）

- 统一 `fetchLyricCandidate` 保留网易云 `yrc` 逐字歌词字段，本地配词与 B 站配词均可享用逐字高亮效果。
- 应用与原生音频引擎 `nckik-audio.exe` 同步升级至 `1.7.3`。

## [1.7.2] - 2026-12-08

### Changed（变更）

- **全局文字排版与视觉体系收敛**：在 `player/renderer/app.css` 建立 6 档字号阶梯（`--fs-2xs` 至 `--fs-xl`）、规范字重（`400`/`500`/`600`）与数值 `tabular-nums`，补齐长文本单行省略截断；将离散圆角收敛为随 `--r` 实时联动的统一圆角阶梯（`--r-xs` 至 `--r-cover` / `--r-pill`），统一深浅双色面板底色、输入框表面（`--field`/`--inset`）、`1px` 边框语义与日间模式分段控件选中层次。
- **全界面按键图标重绘与矢量统一**：按 `24×24`（`1.75` 圆头圆角描边）与 `16×16`（`1.5` 圆头圆角描边）两套网格重绘主界面标题栏、控制栏、设置侧栏、抽屉/列表行内操作、迷你模式与桌面悬浮歌词工具栏全部图标，区分「曲库」与「播放列表」图标、修复随机播放路径断点与设置齿轮对称度，并将原始 Unicode 字符按键全面替换为矢量 SVG。
- **局部排版细节优化**：修复哔哩哔哩「导入 Cookie」按钮折行、搜索框内双重焦点框、局域网传输分段控件与相邻按钮高度差及播放列表底部说明孤字换行。
- 应用与原生音频引擎 `nckik-audio.exe` 同步升级至 `1.7.2`。

## [1.7.1] - 2026-12-04

### Fixed（修复）

- 修复 QQ 音乐「每日推荐」点击任意歌曲都会播放第一首的问题。统一上游曲目标识，支持对推荐曲目收藏、设为下一首、加入歌单和高亮当前曲目。

### Changed（变更）

- 桌面歌词长句按播放进度横向滚动，长译文同步滚动。无进度时，播放中的长主句会缓慢滚动，短句保持居中。
- 应用与原生音频引擎同步升级至 `1.7.1`。

## [1.7.0] - 2026-12-04

### Added（新增）

- **局域网一次性二维码互传**。在「设置 → 存储 → 数据备份与迁移」扫码发送或接收 `.nckik-backup.json` 与 `.nckik-theme.json`。网卡限定为本机私有 IPv4，采用 192-bit 一次性 Token、3 分钟有效期和 4 MiB 上传上限。导出自动脱敏，收到数据先预览摘要，确认后再应用。协议、安全边界与落盘流程由 `test-lan-transfer.mjs` 覆盖。
- **本地无损整轨 CUE 分轨**。新增 `player/core/cue.js` 与 `player/core/fixtures/cue.json`，支持 UTF-8 和 GB18030 解码、专辑与分轨标签、ReplayGain，以及裸整轨自动去重。混音与 WASAPI 独占均从指定分轨区间播放，原生 `ClippedDecoder` 按帧裁剪并保留位完美直通。分轨可单独收藏和迁移，由 `test-cue.mjs` 覆盖。
- **Electron v17 专项探针**。`probe-v17.js` 在隔离配置和真实窗口下校验模块加载、界面契约、二维码双向传输、CUE 播放与原生独占区间。

### Changed（变更）

- **桌面工程按职责拆分，保持既有行为**。拆分时 `main.js` 从 3,083 行缩至 335 行，职责分入 `player/main/` 的 7 个模块。`renderer/app.js` 从 8,750 行缩至 112 行，实现分入 `renderer/modules/` 的 9 个模块。
- **四音源统一 `SourceProvider` 契约**。网易云音乐、QQ 音乐、哔哩哔哩和酷狗音乐由 `player/sources/` 接入统一注册表。`player/accounts/src/sourceContract.ts` 定义类型契约，网络、凭据、摘要计算与时钟等宿主依赖通过注入提供，由 `test-sources.mjs` 覆盖。
- **原生引擎版本同步**。重新编译 `player/bin/nckik-audio.exe`，引擎 `ping` 版本升级至 `1.7.0`。

### Fixed（修复）

- `probe-v16.js` 在退出迷你模式后等待渲染视口完成恢复，再验证封面悬停，消除 Windows 窗口恢复时的一帧竞态。

## [1.6.1] - 2026-12-04

### Added（新增）

- **音乐律动三特效自由多选组合**：解除「氛围呼吸」「极简频谱」「封面微光环」的互斥限制，支持自由勾选任意 0–3 项叠加运行（三项全关时零开销休眠），并向下兼容 `v1.6.0` 旧版 `style` 主题文件与配置自动迁移。
- **极简频谱「背景通栏模式」与不透明度调节**：新增「居中紧凑 / 背景通栏」双模式；通栏模式将频谱置于背景光晕之上、所有播放控件与主舞台的下一图层，宽度严格等于播放器整窗宽度（自适应 32–48 根单主色纵向渐变细柱，窗口缩放与全屏实时按 DPR 重算），支持独立调节高度（`50%–200%`）与「频谱不透明度」（`10%–100%`）。
- **3D 封面动效模式**：在「设置 → 外观」新增 `3D 封面动效` 开关；仅在鼠标指针悬停在专辑封面上时触发平滑 3D 倾斜（`±10°`）与动态镜面高光联动（同时贴合封面微光环），离开封面、窗口失焦、隐藏、进入迷你模式或开启低动效时自动平滑归零并停止渲染。

### Changed（变更）

- **大幅增强「氛围呼吸」视觉呼吸感**：整屏左上与右下两团径向背景光晕同步随鼓点扩张半径与提亮透明度，封面后方新增单主色 GPU 呼吸光团与封面双层动态扩散辉光，并引入「快起慢落 + 慢速基线对比度」动态包络算法，使高响度流行曲也能呈现鲜明克制的呼吸律动。
- **原生引擎协议版本同步**：`nckik-audio.exe` 同步重编并升级协议版本至 `1.6.1`（保持 100% 音量位完美直通与零修改 `IAudioEndpointVolume`）。

## [1.6.0] - 2026-12-03

### Added（新增）

- **跨端自定义主题引擎（`ThemeSchema v1`）**：在「设置 → 外观」上线 5 档预设（默认 / OLED 纯黑 / 暖纸 / 灰雾 / 自定义底色与面板色）、主色策略（封面取色 / 固定主色 / 纯灰阶）、光晕强度、控件圆角、歌词模糊倍率、字号缩放、白名单字体选择、本机背景图（模糊/不透明度）及 `.nckik-theme.json` 导入导出（严格白名单校验、禁用 raw CSS 注入）；安全主题与律动字段同步纳入 `.nckik-backup.json` 脱敏备份白名单，导出自动剥离本机路径。
- **本机导入字体**：支持在「设置 → 外观」导入 `.ttf` / `.otf` / `.woff2` / `.woff` 本机字体文件（主进程严格校验路径、扩展名、文件头魔数及 `≤ 32 MB` 上限，通过 `FontFace` 原生挂载，缺失或损坏优雅回退系统字体，导出主题/备份自动剥离）。
- **音乐律动系统（混音 + WASAPI 独占双通路）**：支持「氛围呼吸」「极简频谱（支持 `50%–200%` 实时大小调节）」「封面微光环」三种克制单主色律动形态，可调响应强度与平滑阻尼；混音模式按需懒启用 Web Audio `AnalyserNode`，WASAPI 独占模式由 `nckik-audio.exe`（`1.6.0`）提供按需启用的只读零分配 16 段能量遥测（零改动 PCM 输出样本与 `IAudioEndpointVolume`）；暂停、隐藏窗口或开启低动效模式自动休眠停绘。
- **共享核心二期与跨语言黄金向量**：新增零依赖模块 `player/core/{solar,palette,theme}.js` 及 6 份语言无关黄金测试向量 `player/core/fixtures/*.json`，为后续 Android Kotlin 原生端对齐算法行为提供唯一回归基线；新增升级路线文档 `docs/v2.0-roadmap.md`。

### Changed（变更）

- **移除过渡苹方字体与安装包减重**：移除 `5.06 MB` 专有过渡字体 `PingFangSC-Medium.woff2`，主界面与桌面歌词切换为零体积系统字体栈（`app.asar` 由 `6.27 MB` 降至 `1.25 MB`，降幅 `80.1%`），彻底扫清公开发行字体许可限制。
- **二级分栏设置界面与账号卡片优化**：将过长的单列设置抽屉重构为居中宽幅二级界面（左端竖排 5 大分类导航，右端独立滚动且仅显示当前板块），并将「账号」板块中的 QQ 音乐与酷狗音乐拆分为两张独立白色圆角卡片框，优化圆角、内边距与深浅双主题文字可读性。
- **持续集成升级**：`.github/workflows/ci.yml` 升级至 `actions/checkout@v6` 与 `actions/setup-node@v6`（Node 24 运行时），消除平台 Node 20 弃用警告。

## [1.5.0] - 2026-12-02

### Added（新增）

- **S1 跨源自定义歌单**：`user-lists.json` 透明升级至 `version: 2`，支持在曲库内新建、重命名、删除、检索跨源歌单，混合收录本地文件与网易云 / QQ 音乐 / 酷狗 / 哔哩哔哩曲目，并支持一键整单载入播放队列。
- **S2 灰歌与短时试听跨源匹配**：支持在设置中开启自动换源（针对不可播灰歌或 30 秒试听自动验证并切换至其他可用音源完整流），同时支持在音质浮窗中手动检索换源与一键还原原源，并保留原曲队列身份、收藏、历史、歌词偏移与 WASAPI 独占衔接。
- **S3 脱敏备份与跨机迁移**：支持导出 `.nckik-backup.json` 迁移包并在目标设备预览后执行合并或覆盖导入；采用严格设置白名单自动剥离账号凭据、本机路径、设备 ID 与封面 base64，本地曲目以内容元数据指纹实现跨机自动重绑。
- **S5 开源合规与 CI**：补齐 `LICENSE`、`CHANGELOG.md`、`CONTRIBUTING.md`、`SECURITY.md`、`THIRD_PARTY_NOTICES.md`，并接入 GitHub Actions CI（语法检查、TypeScript 类型检查与单元测试）。

### Changed（变更）

- **S4 零依赖跨平台共享核心**：将歌词解析对齐、ReplayGain 增益计算、歌单编解码及队列/换源规则抽取至零第三方/零宿主依赖的 `player/core/`（UMD/CommonJS 双兼容），新增 `player/tools/test-core.mjs` 验证行为与依赖边界。
- **S5 个人路径与目录治理**：将文档、构建脚本与探针中的本机绝对路径改为可移植写法，整理 `README.md` 至 v1.5.0 并将早期 `v0.4.0–v1.3.0` 阶段文档归档至 `docs/archive/`。

## [1.4.0] - 2026-12-02

### Added（新增）

- **哔哩哔哩多 P 合集**：支持在 B 站搜索框直接粘贴 BV 号或视频链接，展开分 P 列表进行单 P 点播、分 P 插队或从 P1 全部载入。
- **跨源红心收藏与最近播放**：新增独立持久化 `user-lists.json`，统一收藏本地与各在线平台曲目（`F` 键或悬停红心），并自动记录最近播放（上限 200 首）。
- **播放列表微交互与跨源歌单导入导出**：支持播放列表拖拽排序、全音源「下一首播放」插队，以及 `.nckik-pl.json` / `.m3u8` / `.m3u` 导入导出。
- **本地曲目一键在线配词**：本地无歌词曲目可聚合检索网易云与 QQ 音乐歌词、预览并原子写入同目录旁挂 `.lrc` / `.zh.lrc`。
- **ReplayGain 响度均衡**：支持读取本地 Vorbis / ID3v2 ReplayGain 标签，提供关闭 / 单曲 / 专辑模式、`-6 ~ +6 dB` 预增益与峰值防削波；在 WASAPI 独占 100% 音量下自动旁路以保持 Bit-Perfect 位完美直通。
- **Windows 文件关联与本地监控目录增量同步**：关联常见音频扩展名（双击外部文件直接导入播放），支持按 `mtimeMs` 与大小增量扫描监控目录及一键清理失效本地条目。
- **全局快捷键自定义与桌面悬浮歌词定制**：设置页支持 6 项全局快捷键（含桌面歌词穿透锁 `Ctrl+Alt+L`）点击录制与冲突拦截；桌面悬浮歌词支持字号（16–42 px）、不透明度、双行下一句预览与三种配色方案。

### Changed（变更）

- 延续 WASAPI 独占模式下同格式曲目的 Gapless 无缝切歌和全链路位完美直通，音质浮窗可查看 ReplayGain 与硬件输出状态；原生引擎支持平滑衔接下一曲增益。

### Fixed（修复）

- 主窗口最小化或隐藏到系统托盘后，桌面悬浮歌词继续按真实播放时钟换句并推进逐字高亮。
- 修复关窗快照写入竞态及 WASAPI 独占模式切换音质时的并发状态同步问题。

## [1.3.0] - 2026-11-27

### Added（新增）

- 支持本地多格式无损播放，以及网易云音乐、QQ 音乐、酷狗音乐和哔哩哔哩的统一检索与登录。
- 提供统一多音源音质管理（含 QQ 音乐 `F000` FLAC 无损与自动降级）、WASAPI USB 独占直通与原生双缓冲 Gapless 无缝播放。
- 提供主题外观与省电低动效模式、系统托盘、Windows 任务栏缩略图工具栏与进度条、紧凑迷你模式及基于 GitHub Releases 的自动检查更新。
