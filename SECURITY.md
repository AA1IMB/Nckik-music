# 安全与隐私

## 隐私政策

本地播放使用所选媒体和本机曲库。应用在本机保存设置、播放记录、收藏和歌单。账号凭据、设备共享和导出文件的处理方式见下文。Windows 发布流水线向 SignPath 提交的是构建文件和来源信息，播放器无需向 SignPath 发送用户的曲库或账号资料。

- 检查更新和下载安装包会访问 [GitHub](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement)。服务端可收到 IP 地址、请求时间和请求的资源路径。
- 登录、搜索、在线播放、匹配歌词和获取封面等功能可能向相应平台发送搜索词、曲目信息、资源标识和必要的登录信息。启用跨源匹配后，也可能向其他音源查询歌曲。有关平台的数据处理方式请参阅 [网易云音乐](https://st.music.163.com/official-terms/privacy)、[QQ 音乐](https://privacy.qq.com/document/preview/d9a0c3c02e584a91a3d5f664d0dc6b42)、[哔哩哔哩](https://www.bilibili.com/blackboard/privacy-policy.html) 和 [酷狗音乐](https://activity.kugou.com/privacy/v-d4d14d30/index.html) 的隐私政策。
- 多源搜索在手动提交后向勾选的音源发送关键词。新版听歌记录的事件编号包含应用随机生成的本机标记，用于筛选本次安装的播放记录。同步或导出这些记录时会保留标记，不读取硬件序列号。
- 手动共享配色仅面向加密配对的设备，传递背景、面板、强调色以及确认所需的临时编号和过期时间。待确认的配色在电脑服务内存中保留，五分钟后失效。
- 连接自建服务时，请查看所选 Navidrome 或 WebDAV 服务提供方的政策。启用设备互联后，获授权的设备可按所选范围读取或同步曲库、播放状态、记录及文件。可在设备互联中撤销授权，已下载的副本需要在接收设备上另行删除。

## 报告漏洞

优先通过仓库的 GitHub Security Advisories 页面使用 **Report a vulnerability** 私下报告。请附上受影响的版本、操作系统、复现步骤和经脱敏的日志。 [GitHub Security Advisories](https://github.com/AA1IMB/Nckik-music/security/advisories)

若页面暂未开放私密报告，可在 Issues 中只请求一个私密联络渠道。请勿在公开 Issue、评论、截图或日志中贴出个人 Cookie、Token、账号凭据或可直接复现漏洞的敏感细节。 [GitHub Issues](https://github.com/AA1IMB/Nckik-music/issues)

## 账号凭据

Windows 桌面端通过 Electron `safeStorage` 调用 Windows DPAPI，在主进程加密多平台账号凭据后落盘。网易云音乐和哔哩哔哩分别使用 `ne-auth.bin` 和 `bil-auth.bin`，QQ 音乐和酷狗音乐的凭据写入 `accounts.bin` 的加密字段。系统密钥库不可用时，应用拒绝以明文保存凭据。`accounts.bin` 中的昵称、头像等展示信息按元数据保存，分享诊断材料前也应检查这些字段。

Android 端使用 Android Keystore 管理密钥，以 AES-GCM 加密并校验本地账号凭据（含在线平台 Cookie、Navidrome 密码、WebDAV 密码/令牌与局域网配对令牌）。Windows 端同样通过 Electron `safeStorage`（DPAPI）将 Navidrome 与 WebDAV 私有凭据加密保存至 `private-sources.bin`，并通过 `privaudio://` 主进程代理隔离认证头，禁止在渲染层 URL 或迁移备份中明文暴露。

## 局域网串流、遥控与私有曲库

- 电脑端局域网串流与遥控服务默认关闭，仅由用户在可信局域网手动启停，且仅监听私有 IPv4 网段、校验来访局域网地址；所有请求均需 192-bit 随机配对令牌（常量时间比对，连续 20 次失败自动熔断），曲库索引严格使用不透明哈希标识而不暴露本机真实文件路径。
- WebDAV XML 解析显式禁用 DTD / 外部实体（防 XXE）；Android 端私有音频流禁用 HTTP 重定向并绕过共享磁盘缓存，防止认证信息泄露。

## Android 可选授权

- 桌面悬浮歌词使用 `SYSTEM_ALERT_WINDOW`，需在系统设置中允许应用显示在其他应用上层。
- USB Host 独占输出需设备支持 USB Host，并由用户授权访问连接的 USB DAC。未授权时仍可使用系统混音。
- 局域网扫码接收使用 `CAMERA`，也可通过文件导入备份或主题。

## 备份与迁移

备份与主题文件均剥离本机字体（`customFont`）和背景图（`customBackdrop`）路径。换机后如需使用相同素材，请在目标设备重新导入。

`.nckik-backup.json` 采用字段和类型白名单，只导出允许迁移的设置和用户列表。导出时自动剥离登录凭据、设备 ID、本机音频和监控目录路径、封面 Base64 数据，以及远程封面地址的查询参数和片段。本地曲目以基于元数据的 `local:<sha256>` 标识迁移，可在目标曲库中按唯一匹配重新关联。

迁移包仍可能包含歌单名称、曲目元数据、收藏、最近播放记录及已设置的城市或坐标。把迁移包当作个人数据保存，分享前请检查其内容。目标设备上的各平台账号需要重新登录。
