# 安全与隐私

## 报告漏洞

优先通过仓库的 GitHub Security Advisories 页面使用 **Report a vulnerability** 私下报告。请附上受影响的版本、操作系统、复现步骤和经脱敏的日志。 [GitHub Security Advisories](https://github.com/AA1IMB/Nckik-music/security/advisories)

若页面暂未开放私密报告，可在 Issues 中只请求一个私密联络渠道。请勿在公开 Issue、评论、截图或日志中贴出个人 Cookie、Token、账号凭据或可直接复现漏洞的敏感细节。 [GitHub Issues](https://github.com/AA1IMB/Nckik-music/issues)

## 账号凭据

Windows 桌面端通过 Electron `safeStorage` 调用 Windows DPAPI，在主进程加密多平台账号凭据后落盘。网易云音乐和哔哩哔哩分别使用 `ne-auth.bin` 和 `bil-auth.bin`，QQ 音乐和酷狗音乐的凭据写入 `accounts.bin` 的加密字段。系统密钥库不可用时，应用拒绝以明文保存凭据。`accounts.bin` 中的昵称、头像等展示信息按元数据保存，分享诊断材料前也应检查这些字段。

Android 端使用 Android Keystore 管理密钥，以 AES-GCM 加密并校验本地账号凭据。迁移备份不携带密钥或登录凭据。

## Android 可选授权

- 桌面悬浮歌词使用 `SYSTEM_ALERT_WINDOW`，需在系统设置中允许应用显示在其他应用上层。
- USB Host 独占输出需设备支持 USB Host，并由用户授权访问连接的 USB DAC。未授权时仍可使用系统混音。
- 局域网扫码接收使用 `CAMERA`，也可通过文件导入备份或主题。

## 备份与迁移

备份与主题文件均剥离本机字体（`customFont`）和背景图（`customBackdrop`）路径。换机后如需使用相同素材，请在目标设备重新导入。

`.nckik-backup.json` 采用字段和类型白名单，只导出允许迁移的设置和用户列表。导出时自动剥离登录凭据、设备 ID、本机音频和监控目录路径、封面 Base64 数据，以及远程封面地址的查询参数和片段。本地曲目以基于元数据的 `local:<sha256>` 标识迁移，可在目标曲库中按唯一匹配重新关联。

迁移包仍可能包含歌单名称、曲目元数据、收藏、最近播放记录及已设置的城市或坐标。把迁移包当作个人数据保存，分享前请检查其内容。目标设备上的各平台账号需要重新登录。
