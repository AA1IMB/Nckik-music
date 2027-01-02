# Nckik′s music（Windows & Android v2.9.6）

这是一个面向 **Windows（Electron 33 + 原生 C++20 WASAPI 引擎）** 与 **Android（Kotlin + Jetpack Compose + Media3）** 的双端单仓库音乐播放器项目：同时管理本地无损曲库与 **网易云音乐 / QQ 音乐 / 哔哩哔哩 / 酷狗音乐** 在线音源，并通过零依赖跨平台共享核心与 15 份语言无关黄金向量保持双端算法行为一致。

- **开源治理与规划文档**：[更新日志](CHANGELOG.md) · [v2.9.6 双端更新计划](docs/v2.9.6-roadmap.md) · [v1.6–v2.7 升级路线](docs/v2.0-roadmap.md) · [贡献指南](CONTRIBUTING.md) · [安全说明](SECURITY.md) · [第三方组件与字体许可](THIRD_PARTY_NOTICES.md) · [MIT License](LICENSE)
- **[v2.9.6 正式版下载](https://github.com/AA1IMB/Nckik-music/releases/tag/v2.9.6)**
  - Windows x64 · [安装版](https://github.com/AA1IMB/Nckik-music/releases/download/v2.9.6/NckiksMusic-Setup-2.9.6.exe) · [便携版](https://github.com/AA1IMB/Nckik-music/releases/download/v2.9.6/NckiksMusic-Portable-2.9.6.exe)
  - Android · [正式签名 APK（arm64-v8a）](https://github.com/AA1IMB/Nckik-music/releases/download/v2.9.6/NckiksMusic-Android-2.9.6-arm64-v8a.apk)
  - [SHA-256 校验值](https://github.com/AA1IMB/Nckik-music/releases/download/v2.9.6/SHA256SUMS.txt) · [历史版本](https://github.com/AA1IMB/Nckik-music/releases)
- **只看怎么使用**：可直接跳到文末的 [用户使用说明](#附录用户使用说明windows-v200)。
- **[Code signing policy](docs/code-signing.md)** · [隐私政策](SECURITY.md#隐私政策) · v2.9.6 Windows 包未签名，请从本仓库下载并核对 SHA-256。计划在 [SignPath Foundation](https://signpath.org/) 批准并完成配置后启用 Windows 签名。

---

## v2.9.6 更新要点

[更新日志](CHANGELOG.md) · [开发与验收记录](docs/v2.9.6-roadmap.md)

- 搜索提交后提供「单曲 / 专辑 / 歌手」分类浏览，保留同名多版本与双碟区分；从搜索进入歌手、专辑后逐层返回原位置，不重搜也不改动播放队列。
- 在现有专辑详情操作菜单内支持整张收藏与取消撤销，已收藏专辑在现有「专辑」列表内按本机账号分组展示（空组隐藏，空本地库也能查看已收藏在线专辑），原版缺失需手动确认关联，整张播放遵循碟号、曲号与原始重复项。
- 已保存的电脑离线专辑支持主动「检查变化」，四类差异清晰预览（默认仅勾选本机缺失，更新已有文件需二次确认），校验成功后切换引用，正在播放的文件延后替换。
- Android 优化播放中通知清除保护、切歌封面防滞留与通知栏收藏/桌面歌词图标清晰度，Windows 优化万首曲库专辑打开首屏耗时。

## v2.9.5 更新要点

[更新日志](CHANGELOG.md) · [开发与验收记录](docs/v2.9.5-roadmap.md)

- 清空本机听歌统计后，同步遇到旧记录时可自行确认是否导入。改进断点续听与封面恢复。
- 搜索结果页可切换聚合搜索，参与搜索的音源在设置中选择。从专辑返回时保留搜索内容和列表位置。
- Windows 可固定曲库侧栏，迷你窗口可预览和点击定位。Android 平板可并排浏览曲库和播放页。宽屏全屏播放时，闲置 10 秒后控件淡出，封面和曲名缓慢居中。
- Android 桌面增加 2×2 封面播放器和 4×2 横版封面播放器。横版使用随封面更新的静态流光背景，支持上一首、播放或暂停、下一首。

## v2.9.4 更新要点

[更新日志](CHANGELOG.md) · [开发与验收记录](docs/v2.9.4-roadmap.md)

- 在「设置 → 播放」打开「启动时自动播放」，默认从上次暂停的位置续听。原先选择电台自动播放的用户会保留原选择。关闭开关后，下次启动会恢复队列并保持暂停。Android 从本版开始保存断点，首次升级后需要先播放一次。
- 在播放页查看专辑的碟号、曲号、收录进度和不可播放项。网易云可按专辑编号读取，其他来源按实际找到的曲目展示。
- 点击听歌统计热力图查看每日明细，可按本机或系统平台筛选并比较近两周。本机筛选从本次安装的新版记录起算。Windows 可用左右方向键换日。
- 在曲库选择「多源」，勾选至少两个来源后提交关键词，按来源查看单曲。Windows 支持网易云、QQ 音乐、哔哩哔哩、酷狗，手机支持前三项。
- 在「设备互联」加密配对后手动收发配色。请在 5 分钟内预览并确认。撤销可恢复本次应用前的配色，壁纸、字体、音量和账号留在各自设备上。

## v2.9.3 更新要点

手机和电脑都改过同一张歌单时，现在可以先看差异，再决定保留哪一版。想同时保留两份，可以把冲突歌单另存为副本。同步时保留原有曲序和重复歌曲。

### 第一次同步曲库

1. 将两端升级至 v2.9.3，接入同一个可信局域网。在 Windows「设置 → 设备互联」开启「允许同步曲库」，用手机扫码加密配对，并为这台手机授权。
2. 在手机「设备互联」选择红心、歌单、配词与歌词偏移、个性电台记录，点「预览曲库变更」。也可以先在电脑上核对差异，再回到手机确认。
3. 首次确认后，可在手机上开启「自动同步曲库」。应用在前台时每 5 分钟检查一次。删除、移除歌曲、冲突和手动跳过的项目会留待确认。连接中断后点「继续上次同步」。

曲库同步不传原始音频、账号凭据或私有曲库内容。电脑本地歌曲需要能匹配到从这台电脑保存的手机离线副本。无法匹配时会跳过整张歌单，避免丢歌。

### 播放和扫码

- **队列与接力**　多选歌曲后可批量排到下一首、移除或撤销。接力前可查看将跳过的歌曲，接收端开始播放后，原设备才会暂停。
- **电台与歌词**　可按音源重置电台记录、撤销「不感兴趣」。普通歌词默认整句点亮，想恢复渐进填充可在「设置 → 歌词」关闭「无逐字时间时整句点亮」。
- **Windows**　播放键改用透明背景。电脑唤醒后先核对原独占输出设备，减少意外外放。
- **Android**　修正扫码预览方向和比例，改善 QQ 音乐扫码返回后的登录状态、通知栏封面和 USB 后台播放。关闭「USB 独占」后主动交还音频接口。

[查看 v2.9.3 更新日志](CHANGELOG.md) · [开发与验收记录](docs/v2.9.3-roadmap.md)

## v2.9.2 更新要点

现在可以把电脑上的本地单曲、整张专辑或自建歌单保存到安卓手机。保存完成后，即使电脑关机，手机也能离线播放并查看已有的封面和歌词。

1. 在 Windows「设置 → 设备互联」开启共享，用手机扫描加密配对码。可单独撤销某台手机的授权。
2. 在电脑上开启「允许保存到手机」，为这台手机授予保存权限。要传歌单，再开启「共享自建歌单」。
3. 在手机「电脑曲库」选择要保存的内容。中途中断后，在「设备互联」点「继续保存」。

仅支持已授权的本地整曲。在线歌曲、私有曲库和 CUE 虚拟分轨不参与离线保存。本版还修复了安卓通知栏歌词显示问题，并优化了 USB 独占播放缓冲。

[查看 v2.9.2 开发与验收记录](docs/v2.9.2-roadmap.md)

## v2.9.1 更新要点

- **液态玻璃与流光**　双端减弱玻璃边缘高光和背景偏色。安卓在后台生成模糊封面，Windows 复用缩略图和画布。原有通透强度、模糊程度和旋转速度设置继续生效。
- **歌词**　安卓降低慢速滚动时的回弹，通知栏歌词按换句时间刷新。Windows 连续换行时衔接动画，大跨度跳转直接定位。
- **播放稳定性**　Windows 独占播放时，连续拖动和切歌会忽略过期回执。安卓调整高采样率 USB 缓冲，避免暂停后因加载失败自动切歌。
- **多显示器**　Windows 迷你播放器会在主窗口所在的显示器上打开。

[查看 v2.9.1 开发与验收记录](docs/v2.9.1-roadmap.md)

## v2.9.0 更新要点

- **安卓通知栏**　可在媒体卡片上点红心、开关桌面歌词。想跟着听歌看歌词，可在「设置 → 歌词 → 通知栏歌词」开启「在歌名位置显示歌词」。默认关闭，开启后锁屏也可能显示歌词。按钮和标题的显示方式取决于系统。
- **安卓播放页**　在「设置 → 歌词 → 填充颜色」开启「跟随封面」，或选择预设色、输入自定义色值。仅已唱部分使用填充色。滑动切换封面和歌词时移除了中间的竖向遮罩。
- **双端更新说明**　安卓可在更新卡片内滚动阅读全文。Windows 可用 Tab 聚焦更新说明并用方向键滚动。下载后再次检查同一安装包，仍可直接安装。

[查看 v2.9.0 更新路线与验收范围](docs/v2.9.0-roadmap.md)

## v2.8.0 更新要点

- 在「设置 → 外观」选择液态玻璃并调节通透强度。深色模式减弱明亮背景，浅色模式提亮暗部。开启省电模式会暂停实时玻璃效果，保留通透强度设置。
- 在「设置 → 外观」开启流光背景，调整强度、模糊程度和旋转速度。100% 约为 90 秒一圈，0% 保留静态模糊封面。自定义背景图片优先。
- 在「设置 → 歌词」调整滚动速度。快速换行和倍速播放时，歌词会加快跟随。滚动速度不影响歌曲播放速度和歌词时间戳。
- 在智能曲库中检查缺失的封面、歌词和译文，预览匹配结果，按需批量补齐。应用保留原文件。
- 在个性电台中调整歌曲和歌手推荐，或撤销上次反馈。每批最多 20 首，剩余 8 首时继续选歌。
- Windows 打开音质菜单，安卓打开播放页的更多操作，即可调节倍速和 A–B 复读。Windows 右键点击歌词、安卓长按歌词可复读单句。复读区间最短 0.4 秒。倍速播放时暂用系统混音，恢复原速后按当前偏好切换输出。

详见[双端操作与验收说明](docs/v2.8.0-P0.md)。

## v2.7.2 更新要点

- **个性电台**。Windows 和 Android 使用网易云音乐时，先排除已播和排队中的歌曲。每日推荐不足时，继续从私人 FM、个人歌单和推荐歌单选曲。启动前检查首曲能否完整播放，遇到试听或受限曲目会尝试下一首。可用数量取决于账号权限和音源返回的内容。
- **流光背景**。在「设置 → 外观」开启后，播放器会模糊当前专辑封面，让背景约每 90 秒旋转一圈。暂停时保持当前角度，继续播放后恢复旋转。自定义背景图片优先。
- **Android 歌词**。连续换行时平滑跟随，拖动进度后直接定位到目标句附近，手动翻阅后自动回到当前句。
- **Android 播放菜单**。点击歌曲下方的歌手名查看歌手。显示译文、解除桌面歌词锁定可在歌词设置中操作。

## v2.7.1 更新要点

- **智能歌单**。打开「曲库 → 本地 → 智能」，按常听前 50、近 30 天新增、从未听过或久未听过选歌。久未听过指上次有效播放距今超过 30 天。新增日期从本版开始记录，旧曲目不补填日期。
- **曲库检查**。在「智能」里查看疑似重复和标签不全的歌曲。按歌名、歌手、专辑和取整到秒的时长分组，仅供核对，不会自动删除文件。缺少歌手或专辑时，可从曲目菜单编辑。
- **听歌统计**。数据看板新增各设备收听时长及占比、活跃日平均时长、单次平均时长和听得最久的一天。先用「设备互联」同步记录，即可查看合并结果。时间范围和隐私筛选同样适用。

常听、从未听过和久未听过依据保留的本地音源有效记录生成，按歌曲元数据匹配双端记录。修改标签、清理记录或隐藏本地音源会影响结果。

## v2.7.0 更新要点

- Android 移除悬浮播放栏中央的深色横条。拖动音源选中框时，玻璃随当前位置实时更新。Android 13 起支持着色器折射，Android 12 使用实时模糊，更早系统和省电模式使用静态底色。
- 个性电台新增推荐、探索、重温、相似歌曲和同歌手五种偏好。推荐模式可调未听歌曲的目标比例。播放队列里可减少本次电台对某位歌手的推荐，随时可撤销。已播歌曲仍会跳过。
- Windows 点击播放页的专辑名，Android 在播放页「更多」中选择「查看专辑」。支持播放全部、随机播放、整张入队和单曲收藏。曲目来自当前音源可用的搜索结果、曲库与队列，部分专辑可能不完整。
- 两端播放页可独立调整歌词字号和行间距，按需显示译文和音源提供的音译。外观设置新增流光背景，默认关闭，暂停播放或开启省电模式时停止动画。
- 播放队列支持多选、定位当前歌曲、去重、存为歌单和撤销批量移除。批量移除保留正在播放的歌曲。
- Windows 在「设备互联」分别授权听歌统计和在线曲库，Android 配对后可手动同步，或在前台每 5 分钟自动同步。仅在可信局域网开启。在线曲库合并支持的在线歌曲红心、歌单、电台已播记录与歌词偏移，不传本地文件路径和账号凭据。偏移冲突保留本机值，删除不会同步，单端移除的条目可能在下次合并时恢复。 以上为旧版合并规则，v2.9.3 的加密配对设备请参阅上方「第一次同步曲库」。

## v2.6.2 更新要点

- Windows 设置面板居中显示。账号页按音源分组，QQ 音乐支持扫码登录，酷狗音乐暂不支持登录。下拉菜单可用方向键选择、回车确认、Esc 取消。
- 两端设置分为外观、播放、音频、歌词、曲库、账号、设备互联、存储与备份、关于。桌面歌词和音乐律动开启后才显示相关选项。
- Android 在「设置 → 外观 → 液态玻璃」选择「全部界面」「仅悬浮栏」或「自定义」。悬浮栏包括迷你播放器和音源切换栏。未选区域使用毛玻璃。渲染质量可选自动、标准或高画质。新安装时液态玻璃的默认范围为悬浮栏，旧版升级保留全部范围。
- Windows 在「设置 → 外观 → 音乐律动」选择极简频谱的居中紧凑模式。双栏下第一根频谱柱与歌词正文左侧对齐，调节频谱高度时宽度保持不变。

## v2.6.1 更新要点

- **听歌统计互通**　手机和电脑可在同一局域网内双向合并听歌记录。同一次播放只计一次，重复同步也不会增加时长。
- **个性电台**　两端分别在本机保存电台已播记录，重启后继续按曲目 ID 去重。当前音源可选的歌曲听完后停止自动选歌。要重新听一轮，可在「设置 → 播放 → 个性电台」重置已播记录。
- **液态玻璃**　双端在外观设置中选择「液态玻璃」后，可将通透强度调至 0% 至 100%，默认 65%。Windows 省电模式下关闭实时模糊。
- **Windows**　曲库侧栏与歌手页采用相同的悬浮布局。优化歌词滚动、音质标识和圆角滚动条，修复播放列表首行被渐变遮罩染色的问题。
- **Android**　已播时间与总时长紧贴进度条下方，分别对齐左右两端。轻触右侧时间可切换总时长与剩余时间。

### 如何同步听歌时长

1. 两台设备连接同一个可信局域网。在 Windows「设置 → 设备互联」勾选「允许同步听歌统计」，再开启服务。服务已运行时，先停止服务再修改选项。
2. 在 Android「设置 → 设备互联」扫描电脑上的配对码。配对后，在「配对」页选择「同步听歌记录」。
3. 同步完成后可在两端的「听歌统计」查看累计时长。每次手动同步都会合并双方已保存的歌曲信息、播放时间与收听时长。同步结束后可在电脑端停止服务。

## v2.6.0 更新要点

- 在设置中打开「个性电台」，选择跟随当前音源，或固定为本地曲库、网易云音乐、QQ 音乐、哔哩哔哩、酷狗音乐之一。默认关闭。开启后，主动冷启动应用会自动播放，后台返回时继续当前会话。
- 电台根据本机红心、播放次数、收听时长和近期跳过记录随机选歌。通过队列菜单可切回原队列并恢复进度。在线候选受登录状态、歌单和接口可用性影响。
- 点击播放页歌手名，Android 打开底部抽屉，Windows 打开右侧面板。没有热度数据时展示相关作品或本地歌曲，缺少头像时使用文字占位。
- 暂停时主封面缩至 94%，继续播放时恢复原尺寸，歌名与进度条位置保持不变。

## v2.5.2 更新要点

- **Android 播放队列** 支持播放中直接点歌。在未筛选的「当前队列」中长按曲目，拖到插入线处松手即可排序。拖到列表边缘可自动滚动。
- **Android 播放页与统计** 竖屏以进度条为基准对齐封面和歌名，短屏空间不足时缩小并居中显示方形封面。「隐私筛选」移至听歌统计标题栏。
- **Android USB 独占** 增加高速 USB 短间隔传输的预排时间，减少缓冲区繁忙时的重复计算，降低后台播放断流风险。
- **Windows** 修复队列变更后无缝播放可能沿用旧预载的问题，补全仅隐藏音源时的统计提示。

## 核心特性

### Windows 桌面端（`player/` · v2.9.6）

- **EBU R128 响度自动扫描、平滑过渡、设备配置与服务化睡眠定时**：内置基于 ITU-R BS.1770-4 / EBU R128（默认 `-18 LUFS`、可选 `-14 LUFS`）的高速离线响度扫描器（`nckik-audio.exe --scan-loudness` + OGG/OPUS 回落）与 **FLAC / MP3 / M4A / OGG / OPUS / WAV** 全 6 格式 ReplayGain 原子写回（支持专辑池化积分，CUE 原盘只写缓存）；混音支持 `0–12s` 等功率交叉淡入淡出与 100–140 ms 暂停/切歌无咔哒微淡变（Bit-Perfect 独占直通零介入旁路，同专辑 Gapless 优先）；按输出设备独立记忆音量、PEQ、ReplayGain 与独占偏好并支持新设备安全音量上限防炸耳；睡眠定时支持自定义 `1–240` 分钟、运行中 `+10 分钟` 快捷延长及到期 15 秒平滑淡出自动恢复音量。

- **本地听歌统计与极简纯色报告卡片**：完全离线累计混音与 WASAPI 独占双通路的跨音源有效收听时长（`≥ 30s` 或 `≥ 50%`，自动将本地路径脱敏为可移植指纹）；零第三方图表库，原生 `<canvas>` 渲染 24 小时听歌节律曲线、12 周活跃热力图、跨音源足迹、Top 曲目/歌手/专辑、Hi-Res/无损占比、连续听歌天数与个性听歌画像徽章；支持一键离屏生成并保存/复制高清 `1080×1920` 竖版或 `1080×1080` 方形 **纯色「白色 / 黑色」** 极简分享卡片（内置单曲/来源/曲名隐私隐藏开关），`.nckik-backup.json` 与局域网扫码支持可选幂等合并双端统计。

- **二级分栏设置、双玻璃材质、跨端自定义主题、本机导入字体与 3D 封面动效**：居中悬浮设置页（左端竖排 9 分类、右端独立滚动）；「外观」内置 5 档预设、**毛玻璃 / 液态玻璃双材质切换**、主色策略（封面/固定/灰阶）、圆角/光晕/模糊/字号缩放、系统字体栈与本机 `.ttf/.otf/.woff2/.woff` 字体导入、本机背景图、无染色纯透明度平滑边缘滚动羽化、悬停触发的 **3D 封面倾斜与动态高光**及 `.nckik-theme.json` 导入导出（自动双边对比度护栏、禁止 raw CSS 注入）。
- **全链路自由组合音乐律动（镜像对称细柱波形 + 背景通栏，混音 + WASAPI 独占双通路）**：支持「氛围呼吸」「极简频谱（镜像对称细柱波形 / 整窗等宽背景通栏，可调 `50%–200%` 高度与 `10%–100%` 不透明度；双栏有歌词自动对齐歌词列下方，无歌词居中）」「封面微光环」三特效自由多选叠加；混音走原生 Web Audio `AnalyserNode`，WASAPI 独占走 `nckik-audio.exe` 只读零分配 16 段遥测（严守 100% 位完美直通），暂停、窗口隐藏与低动效模式自动休眠。
- **五维本地无损曲库与全 6 格式标签/歌词回写**：本地曲库支持 `歌曲 / 专辑封面墙 / 歌手 / 文件夹树 / Hi-Res` 五维视图与拼音简拼即时检索；内置零重依赖原子写回器，完整支持 **FLAC / MP3 / M4A / OGG / OPUS / WAV** 标题/歌手/专辑/年份/曲目号/内嵌封面/内嵌歌词编辑（含专辑批量修改）及一键导出同目录双语偏移 `.lrc`（CUE 分轨仅导出 `.lrc` 保护整轨原盘）。
- **统一播放列表、封面展示与账号/本地双歌单写入**：本地音频与四大在线平台混排进同一虚拟滚动队列；播放列表、加到末尾、选择歌单与曲库用户列表均完整展示真实专辑/歌单封面；支持跨源红心收藏、最近播放（200 首）、本地自建歌单与 **直接添加到当前在线账号歌单（网易云 / QQ 音乐 / 哔哩哔哩，同源直写 + 跨源自动高置信度匹配）**、拖拽排序、「下一首播放」插队及 `.nckik-pl.json` / `.m3u8` / `.m3u` 导入导出；切歌支持连点不卡顿、上一首直接回退且带预检超时保护。
- **Hi-Res 无损音质与灰歌跨源匹配**：支持标准 / 较高 / 极高 / 无损（FLAC）/ **Hi-Res（24-bit FLAC）** 跨源统一音质切换（网易云 `hires → lossless → exhigh`、QQ 音乐 `RS01 → F000 → M800 → M500`、哔哩哔哩 `fnval=4048` 优先 Hi-Res FLAC、酷狗可选网关）；支持灰歌与 30 秒试听自动/手动跨源匹配完整流并可一键还原原源。
- **WASAPI USB 独占直通 + 64 位 PEQ / AutoEQ + 原生双缓冲 Gapless**：内置 C++20 原生引擎 `nckik-audio.exe`（`2.9.5`），支持本地无损（含整轨 `.cue` 分轨精确裁剪）与认证回环代理在线流；混音走 Web Audio 懒加载 `BiquadFilterNode` 级联、WASAPI 独占走零分配 64 位双精度 TDF-II Biquad 滤波链（开启 Bit-Perfect 直通自动旁路），支持 AutoEQ `.txt` 导入导出、实时频响曲线、一键防削波、A/B 对比与按输出设备记忆预设；音质浮层「信号链路」实时展示混音 / 独占 / PEQ / ReplayGain / 过渡淡变 / Bit-Perfect 状态。
- **局域网无损串流 / 遥控接力与 Navidrome / WebDAV 私有曲库**：支持在「设置 → 设备互联」手动启停仅监听私网 IPv4、带 192-bit 随机配对二维码的只读局域网媒体与遥控服务（供 Android 端直接串流电脑原盘无损/CUE 分轨、遥控播放与双向接力与接力预览）；支持在「设置 → 曲库」配置 Navidrome（Subsonic REST API）与 WebDAV 私有网盘（凭据全量走 DPAPI 加密与 `privaudio://` 隔离取流），无缝融入统一队列。
- **脱敏备份与局域网二维码互传**：在「设置 → 存储与备份 → 数据备份与迁移」可通过文件或一次性二维码与同局域网设备（含 Android 端）互传 `.nckik-backup.json`（同步不可播放策略 `unplayableAction`、`glassStyle`、`hires` 音质、`peq` 参数均衡与跨端可移植全来源 `lyricBindings`）与 `.nckik-theme.json`，自动剥离凭据与本机路径，接收端先预览摘要再确认应用。
- **全来源持久化配词与轻量桌面交互**：支持 LRC / YRC 逐字高亮与外文双语翻译；本地及全部四大在线来源曲目均支持手动搜词预览、持久化配词记忆（含清除状态与一键恢复默认）与无词曲目自动匹配；内置置顶桌面悬浮歌词（穿透锁、长句横向滚动、后台时钟续播）、迷你模式（`M`）、自定义全局快捷键、监控目录增量同步及 GitHub 应用内检查更新（严格筛选 `.exe` 资产，自动跳过纯 APK 发布）。

### Android 原生端（`android/` · v2.9.6）

- **EBU R128 响度扫描写回、单管线平滑过渡、设备音频配置与前台睡眠定时**：内置原生 `MediaExtractor + MediaCodec` 后台 EBU R128 响度扫描器与全 6 格式 ReplayGain 原子写回（`-18 / -14 LUFS`、支持专辑池化、不破坏 CUE 原盘）；新增轻量单管线 `TransitionFadeAudioProcessor`（`0–6s` 曲末淡出/淡入与暂停/切歌无咔哒微淡变，Bit-Perfect 独占 `100%` 未静音时严格逐字节直通）；支持按外放/蓝牙/有线/USB DAC 自动记忆完整音频配置与初次接入防炸耳上限；睡眠定时下沉至前台 `PlaybackService`（后台保活、自定义 `1–240` 分、运行中 `+10` 分延长与 15 秒淡出恢复音量）。

- **本地听歌统计与极简纯色报告卡片**：后台播放服务精确累计全来源有效播放时长，通过首页顶栏图标或「设置 → 存储与备份」随时打开防误触（`handleDragOnly`）统计看板；Compose 原生 `Canvas` 渲染 24h 时段曲线、12 周热力图、音源足迹与热门榜单，并支持后台离屏渲染 `1080×1920` / `1080×1080` **纯色「白色 / 黑色」** 极简高清 PNG 分享卡片直接保存相册或一键分享，同步支持脱敏备份与局域网扫码跨端幂等合并。
- **轻量现代架构、可滑动底栏玻璃焦点框、全局自定义字体与双材质设计语言**：基于 Kotlin + Jetpack Compose + Media3，启用 R8 混淆和 ABI 拆分，内置 C++17 NDK USB 音频库；纯 Kotlin 模块 `:core-algo` 100% 通过与桌面共享的 11 组跨端黄金向量；底部音源悬浮栏采用单一可滑动玻璃焦点胶囊框（支持点击弹性滑动、翻页 1:1 联动与底栏直接横向拖滑吸附）；支持 SAF 本机导入 `.ttf / .otf / .ttc` 字体与 JPEG / PNG / WebP 自定义舞台背景图（带模糊度与对比度护栏遮罩调节）；全应用支持在「毛玻璃」与「液态玻璃」（Android 13+ AGSL 镜头折射与高光，低版本与省电低动效自动分级降级）之间自由切换。
- **五维本地无损曲库、全系防误触与全 6 格式标签/歌词写回**：本地曲库升级为 `歌曲 / 专辑封面墙 / 歌手 / 文件夹树 / Hi-Res` 五维切换与拼音缩写即时搜索；设置界面、PEQ 调音、标签编辑与播放列表统一采用仅顶部小灰条 1:1 跟手下滑关闭的防误触交互；内置纯 Kotlin 零重依赖原子写回器，完整支持 **FLAC / MP3 / M4A / OGG / OPUS / WAV** 标签/封面/内嵌歌词修改及同目录/SAF `.lrc` 导出（兼容 SAF 与系统 `MediaStore.createWriteRequest` 授权，不申请全局存储权限）。
- **Android 14+ USB 独占双引擎（对数感知控音 + 硬件/底层零字节真静音）、64 位 PEQ / AutoEQ、信号链路透视与在线边听边存**：优先使用 Android 14+ 官方 `MIXER_BEHAVIOR_BIT_PERFECT` 零重采样位完美直通，并在受限 ROM 上提供 NDK 用户态 USB Host（UAC1/UAC2）独占兜底；双引擎全面支持手机实体音量键与系统静音联动、`-60 dB .. 0 dB` 人耳感知曲线（硬件过推自动收敛至 `0 dB`、`0%`/静音走硬件 Mute + 底层零字节清零真静音、`100%` 未静音保持逐字节位完美直通）及首次接入防炸耳与拔线自动暂停；新增 Media3 64 位双精度 `PeqAudioProcessor` 与 `PeqSheet` 调音面板（实时频响曲线、AutoEQ `.txt` 导入导出、A/B 对比、防削波预警与按输出设备记忆预设）；音频输出浮层内置三阶段 **音频信号链路（Audio Path）** 卡片实时透视采样率/位深/处理/输出引擎；「设置 → 存储与备份」支持基于 Media3 `SimpleCache` 的在线音频边听边存（`512 MB / 1 GB / 2 GB` LRU 配额与一键清理），并提供零冗余依赖的 `4×1 / 4×2` 响应式桌面播控小组件。
- **曲库首页、大屏适配、连续形变舞台与全局桌面悬浮歌词**：首页按时段问候语、搜索栏、横排自建歌单与响应式多列（手机 2 列 / 折叠屏与平板 3–4 列）推荐歌单，左右滑动切换网易云 / QQ 音乐 / 哔哩哔哩 / 本地曲库；播放列表与歌单二级弹窗支持小灰条区域防误触 1:1 跟手下滑关闭、当前队列曲目上移/下移与移出、本地自建歌单重命名；底栏迷你播放器上滑进入播放舞台（带播放失败一键重试条）、左滑进入歌词页（逐帧单调无闪烁逐字高亮、单曲 `±0.1s` 歌词偏移微调与双语开关、上下栏位防误触保护、10 秒无操作渐隐控播栏及 `>3s` 动态间奏 `…`）；内置原生 `WindowManager` **全局桌面悬浮歌词**（默认 0% 透明底板、严格水平居中与按键下置、自定义已唱/未唱色板与 `#RRGGBB`、拖动定位、锁定穿透防误触与后台续播）。
- **PC ↔ 手机局域网无损串流、遥控接力与 Navidrome / WebDAV 私有曲库**：扫描或粘贴电脑端配对二维码后可直接浏览「我的电脑曲库」免拷贝无损串流、遥控电脑播放/音量/切歌并查看 WASAPI 独占信号链路，支持双向播放接力与接力预览；内置零新增依赖的 Navidrome（Subsonic 盐值 MD5）与 WebDAV（`PROPFIND` 递归扫描 + 同目录 `.lrc` / `cover.*` 配对）私有曲库面板，所有私有凭据与配对令牌仅存于 Android Keystore AES-GCM。
- **本地无损 CUE 分轨、灵活不可播策略与 Android 16 灵动岛**：支持 SAF 整轨 `.cue` 自动分轨裁剪播放、Media3 低延迟 PCM 音频输出分支及 Android 16 `Notification.ProgressStyle` Live Updates 进度通知；「不可播放曲目处理」支持在「切换其他音源播放」与「直接跳过下一首（内置防死循环护栏）」间自由切换；全来源「自动在线配词」+ 手动双源搜词预览与跨端同步持久化配词/偏移记忆；支持网易云音乐、QQ 音乐、哔哩哔哩官方扫码登录、账号切换与在线歌单写入；输出设备浮层内置媒体音量滑条与四档在线音质（含 Hi-Res FLAC）无缝热切，并支持睡眠定时、局域网二维码备份互传与 GitHub 应用内自动更新。

---

## 1. 环境要求

| 依赖 | 版本要求 | 说明 |
| --- | --- | --- |
| Windows | 10 / 11 x64 | 桌面端运行时与原生 WASAPI 引擎仅在 Windows 验证（`player/core/` 与 `accounts/` 单测跨平台可跑） |
| Node.js | **20 LTS 或 22+**（推荐 22.12+） | 安装依赖、编译 TypeScript 账号模块、运行桌面测试与打包 |
| JDK + Android SDK | **JDK 21** + API 35（可选） | **仅**在本地编译或调试 `android/` 原生客户端时需要 |
| Python | 3.8+（含 Pillow） | **仅**在重新生成应用图标时需要（`player/tools/make-ico.py`） |
| Visual Studio / MSVC | C++20 x64 工具链（可选） | **仅**在修改 `player/native-audio/nckik_audio.cpp` 时需要；仓库已附带编译好的 `player/bin/nckik-audio.exe` |

不需要全局安装 Electron：依赖装在 `player/node_modules/` 中。

---

## 2. 快速运行

### 2.1 Windows 桌面端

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

### 2.2 Android 客户端

```powershell
cd Nckik-music/android

# 运行跨端黄金向量与更新器单元测试
./gradlew :core-algo:test :app:testDebugUnitTest

# 构建 Debug APK 或 Release APK（正式签名读取环境变量或被 gitignore 的 keystore.properties）
./gradlew :app:assembleDebug
```

---

## 3. 测试与回归验证

### 3.1 桌面端纯 Node 测试（无需桌面窗口）

```powershell
cd player
npx tsc -p tsconfig.accounts.json --noEmit
npx tsc -p tsconfig.accounts.json
node tools/test-core.mjs                                                              # 共享核心零依赖边界与黄金向量（460 项）
node tools/test-accounts.mjs                                                          # 账号抽象与凭据存储（76 项）
node tools/test-sources.mjs                                                           # 四音源契约、Hi-Res 与依赖注入（23 项）
node tools/test-lan-transfer.mjs                                                      # 一次性二维码协议、脱敏和确认导入（11 项）
node tools/test-cue.mjs                                                               # CUE 解码、分轨、计时与目录同步
node tools/test-updater.mjs                                                           # GitHub 更新器 .exe 过滤与 Atom 回退（4 项）
node --test tools/test-playback-step.mjs tools/test-account-playlist.mjs tools/test-picker-ui.mjs  # 切歌游标、账号歌单写入与封面回归（21 项）
```

推送到 `main` 或提交面向 `main` 的 PR 时，GitHub Actions 会自动运行桌面端 JS 语法检查、TS 类型检查、上述 9 组纯 Node 测试（**595 项计数单测 + CUE 套件**），以及 Android `:core-algo:test`、`:app:testDebugUnitTest`、`:app:lintVitalRelease` 与 `arm64-v8a` Release APK 体积门禁。[CI 配置](.github/workflows/ci.yml)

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

> 运行探针前请确保没有残留的 `electron.exe` / `nckik-audio.exe` 进程，避免单实例锁或音频设备争用导致误报。

---

## 4. 目录结构

```text
Nckik-music/
├─ .github/workflows/
│  ├─ ci.yml                       GitHub Actions CI（桌面语法/TS/9 组纯 Node 测试 + Android 黄金向量/App 单测/Release Lint/体积门禁）
│  └─ release.yml                  双端 tag 自动打包与 GitHub Release 发布流水线（v* / android-v*）
├─ player/                         Windows 桌面端应用本体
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
│  ├─ sources/                     四音源适配器与 SourceProvider 注册表（含 Hi-Res 与账号歌单写入）
│  ├─ preload.js                   contextBridge 白名单接口（window.api）
│  ├─ storage.js                   配置与进度分离落盘、批量原子写入与缓存目录管理
│  ├─ updater.js                   GitHub Releases 双通道自动检查更新（严格过滤 .exe 资产）
│  ├─ desktop-lyric.js             置顶桌面悬浮歌词独立窗口与后台时钟同步
│  ├─ thumbar.js / tray.js         Windows 任务栏缩略图控播、进度条与系统托盘菜单
│  ├─ audio-exclusive.js           WASAPI 独占原生子进程桥接（懒启动 / RPC / 崩溃恢复）
│  ├─ exclusive-proxy.js           在线音源认证回环微代理（Range + 403 自动换链）
│  ├─ netease.js / bilibili.js / bilibili-qr.js
│  ├─ upstream-library.js / upstream-meta.js / stream-resolve.js
│  ├─ native-audio/                C++20 WASAPI Exclusive + Gapless 引擎源码（build.ps1）
│  ├─ bin/nckik-audio.exe          预编译原生音频引擎 v2.0.0
│  ├─ renderer/                    原生 JS 无框架渲染层（index.html / app.css / app.js / p2.js）
│  │  └─ modules/                  9 个渲染模块，涵盖状态、主题、歌词、曲库、歌单、音源、播放与设置
│  ├─ accounts/                    TypeScript 账号模块与 src/sourceContract.ts（src/ -> dist/）
│  ├─ tools/                       9 组纯 Node 自动化测试及图标生成脚本
│  ├─ demo/                        Electron 自动化回归探针（probe-*.js）与 mock 服务
│  └─ package.json                 依赖清单与 electron-builder 打包配置
├─ android/                        Android 原生客户端（Kotlin + Jetpack Compose + Media3）
│  ├─ core-algo/                   纯 Kotlin 跨端算法模块（100% 校验 player/core/fixtures/*.json）
│  └─ app/                         应用模块（曲库、播放/歌词舞台、音源登录与写歌单、局域网互传、应用内更新）
├─ promo/                          产品宣传片生成脚本、Apple Keynote WebGL2 渲染管线与说明文档（成品视频由 .gitignore 忽略）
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

## 6. 构建与自动发布

### 6.1 GitHub Actions 打 tag 自动发布（推荐）

仓库配置了双端自动发布流水线 [`.github/workflows/release.yml`](.github/workflows/release.yml)，推送标签后自动测试、构建、生成 `SHA256SUMS.txt` 并发布 GitHub Release：

- **发布 Windows 桌面端**：更新 `player/package.json` 版本号并推送 `main` 后，打 `v<version>` 标签（两端版本不同时仅构建 Windows）。
- **独立发布 Android 端**：更新 `android/app/build.gradle.kts` 中的 `versionCode` / `versionName` 并推送 `main` 后，打 `android-v<version>` 标签（版本号含 `-` 时自动标记为 Pre-release）。
- **双端同步大版本发布**：将 `player/package.json` 与 `android/app/build.gradle.kts` 的版本号对齐并打 `v<version>` 标签（如 `v2.0.0`），流水线会自动同时产出 `.exe` 与签名 `.apk` 并合并至同一个 Release。

### 6.2 本地手工打包 Windows 安装包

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

## 7. 运行时数据位置（Windows）

| 路径 | 内容 |
| --- | --- |
| `%APPDATA%\NckiksMusic\settings.json` | 主题、音量、音质、歌词偏移、全局快捷键、桌面歌词、监控目录、上游网关等设置 |
| `%APPDATA%\NckiksMusic\user-lists.json` | 跨源红心收藏、最近播放历史、跨源自定义歌单与换源映射（v2 结构） |
| `%APPDATA%\NckiksMusic\playpos.json` | 播放期间高频保存的当前曲目与进度锚点 |
| `%APPDATA%\NckiksMusic\library.json` | 本地曲库索引 |
| `%APPDATA%\NckiksMusic\accounts.bin` | 各平台登录凭据（经 Windows DPAPI / `safeStorage` 加密） |
| `%APPDATA%\NckiksMusic\identity.json` | 当前选中的音源账号标识 |
| `%APPDATA%\NckiksMusic\Cache\` | Chromium 媒体/网络缓存与更新安装包（可在设置页自定义目录） |
| `%APPDATA%\NckiksMusic\Partitions\<name>\` | 各平台官方网页扫码独立会话 |
| `%APPDATA%\NckiksMusic\crash.log` / `*.log` | 崩溃与功能诊断日志 |

---

## 附录：用户使用说明（Windows v2.0.0）

> 版本 **2.0.0** | Windows 10 / 11（64 位） | 本地无损整轨分轨 + Hi-Res 多音源 + 账号歌单写入 + WASAPI USB 独占直通 + 双玻璃材质与全源配词 + 局域网互传

### 1. 软件简介

Nckik′s music 是一款极简单界面的 Windows 桌面音乐播放器（同时提供 Android 原生客户端）：

- **本地无损与自动监控**：支持 MP3 / FLAC / WAV / M4A / AAC / OGG / OPUS 与整轨 `.cue` 分轨导入、关联扩展名双击直接播、自动读取内嵌封面/歌词/ReplayGain 与同目录旁挂 `.lrc`；可配置监控目录实现增量同步与失效曲目清理。
- **二级分栏设置、自定义主题、3D 封面与多特效音乐律动**：居中分栏设置页；支持 5 档主题预设、主色策略、圆角/光晕/模糊/字号缩放、导入本机字体、本机背景图、悬停 **3D 封面倾斜**与 `.nckik-theme.json` 分享，以及混音与独占均支持的三特效自由组合音乐律动。
- **多音源统一队列与账号/本地双歌单**：集成网易云音乐、QQ 音乐、哔哩哔哩（含多 P 合集）、酷狗音乐；播放列表与歌单列表均完整显示专辑/歌单封面，可将曲目同时加入本地跨源歌单或当前登录的网易云 / QQ 音乐 / 哔哩哔哩账号歌单，支持拖拽排序与 `.nckik-pl.json` / `.m3u8` 导入导出。
- **Hi-Res 音质与灰歌跨源换源**：支持最高 Hi-Res（24-bit FLAC）档位选择；开启「灰歌与试听自动跨源匹配」后，遇到平台下架灰歌或 30 秒试听片段会自动匹配其他音源完整版，也可在音质浮窗内手动搜源切换或还原原源。
- **USB 独占与无缝衔接**：开启「WASAPI 独占」后，本地与在线音源均按原始采样率/位深直通 DAC；100% 音量进入 Bit-Perfect 旁路直通，同规格曲目支持原生双缓冲 Gapless 零间隙衔接。
- **桌面悬浮歌词与轻量交互**：支持独立置顶透明桌面歌词（最小化/托盘后持续推进）、鼠标穿透锁定、紧凑迷你模式（`M`）、全局快捷键自定义、系统托盘与任务栏缩略图三键。
- **脱敏备份迁移**：在「设置 → 存储与备份 → 数据备份与迁移」选择数据备份或当前主题，点击「局域网发送」或「局域网接收」，与同一局域网内的桌面或 Android 设备扫码互传。

![图 1 启动后的主界面](docs/manual/fig1.jpg)

### 2. 安装与卸载

#### 安装版（推荐）
1. 前往 [GitHub Releases](https://github.com/AA1IMB/Nckik-music/releases) 下载对应版本的 `NckiksMusic-Setup-<版本号>.exe`。
2. 查看对应版本的 [Code signing policy](docs/code-signing.md) 和发布说明，核对文件来源及 SHA-256。已签名的版本还可在文件「属性 → 数字签名」检查签名。来源不明或校验不符时请停止安装。确认后以普通权限安装即可。
3. 可通过 Windows「设置 → 应用 → 已安装的应用」卸载，卸载不删除 `%APPDATA%\NckiksMusic` 中的歌单与曲库数据。

#### 免安装版
1. 下载 `NckiksMusic-Portable-<版本号>.exe`，按上方说明校验后放到独立目录运行。退出后删除程序文件即可卸载。

![图 2 安装向导与桌面快捷方式](docs/manual/fig2.jpg)

### 3. 界面、快捷键与设置概览

![图 3 主界面各区域标注](docs/manual/fig3.jpg)

- **常用窗口快捷键**：`Space` 播放/暂停、`←/→` 快退/快进 5 秒、`F` 红心收藏、`L` 显隐歌词、`M` 迷你模式、`R` 切换播放模式、`F11` 全屏、`Ctrl + O` 导入本地文件、`Esc` 关闭浮窗或抽屉。
- **全局快捷键**（可在「设置 → 播放 → 快捷键」自定义录制）：默认 `Ctrl+Alt+P` 播停、`Ctrl+Alt+←/→` 切歌、`Ctrl+Alt+↑/↓` 音量、`Ctrl+Alt+L` 桌面歌词鼠标穿透锁。
- **播放列表与歌单**：点击左下角列表按钮打开带封面显示的播放列表，支持拖拽排序与「选择歌单」整单载入；点击曲目行或播放列表行上的「加入歌单」图标，可直接添加到当前登录的在线账号歌单或本地自建歌单。
- **音质与输出设备浮窗**：点击底部音质按钮切换标准至 Hi-Res 档位及硬件直通实测信息，或展开「换源匹配」手动检索/还原原源；点击输出设备按钮可即时切换系统输出设备或 WASAPI 独占硬件端点。
- **设置二级界面分组**：左侧保留外观、账号、播放、存储、更新五类，右侧展示当前板块。「外观」包含主题预设、本机字体、背景图与音乐律动。「存储」包含缓存目录、监控目录、备份文件导入导出和局域网二维码互传。

![图 4 播放列表面板](docs/manual/fig4.jpg)

![图 5 账号下拉与曲库面板](docs/manual/fig5.jpg)

![图 6 设置页与功能选项](docs/manual/fig6.jpg)

### 4. 在线音源与使用须知

- **账号权限**：各平台通过官方网页/移动端扫码通道登录，凭据使用 Windows DPAPI 加密保存在本机；VIP / 版权限制由各平台账号权益决定，软件不提供任何绕过或破解。
- **酷狗上游网关**：如需增强酷狗在线解析，可在「设置 → 账号 → 酷狗卡片」配置合规自建上游网关地址。
- **问题排查与反馈**：提交 Issue 时请附带「设置 → 关于」中的版本号及 `%APPDATA%\NckiksMusic\crash.log`（请勿在公开 Issue 中粘贴任何个人 Cookie 或 Token）。

### 5. 免责与许可

- 本项目源码按 [MIT License](LICENSE) 开源，仅限个人学习与日常本地/合法在线音频播放使用，请勿用于商业分发或侵犯第三方版权/授权资产的行为。关于第三方依赖与字体授权限制详情见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
