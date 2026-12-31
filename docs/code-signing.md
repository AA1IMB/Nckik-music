# Code signing policy

Windows 签名流程默认关闭。v2.9.3 的安装版和便携版未签名。每个版本的签名状态以该版本的发布说明和文件属性为准。Android APK 使用独立的签名流程。

获批并启用后，Windows 签名采用以下服务。

Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org/).

## 维护与审批

- 作者与提交者（Authors / Committers）为 [AA1IMB](https://github.com/AA1IMB)。
- 审查者（Reviewers）为 [AA1IMB](https://github.com/AA1IMB)，在合并前审查外部贡献。
- 审批者（Approvers）为 [AA1IMB](https://github.com/AA1IMB)，核对每次请求的版本、源代码、工作流和文件清单后决定是否批准。机器人仅可提交请求。

参与人员须为 GitHub 和 SignPath 启用多因素认证。仅对本仓库经审查的发布标签在 GitHub 托管环境中构建的本项目产物申请签名。禁止提交外部二进制文件或使用本项目的签名流程为其他项目签名。

## 下载与验证

从 [GitHub Releases](https://github.com/AA1IMB/Nckik-music/releases) 下载并对照同一版本的 `SHA256SUMS.txt`。在 Windows 中运行 `Get-FileHash -Algorithm SHA256 文件路径` 可查看校验值。对声明已签名的版本，还请检查「属性 → 数字签名」中的签名者及有效性。签名不符或缺失时请停止运行并[报告问题](../SECURITY.md#报告漏洞)。

签名范围为 x64 音频引擎、安装版和便携版的外层可执行文件。此声明不涵盖 Electron 主程序、卸载程序或随包分发的第三方组件。

[Privacy policy / 隐私政策](../SECURITY.md#隐私政策) · [维护者配置](signpath-setup.md)
