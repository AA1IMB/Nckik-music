# Windows 签名配置

仅在基金会批准申请并完成项目配置后启用。仓库变量 `SIGNPATH_ENABLED` 未设置或为 `false` 时，[发布工作流](../.github/workflows/release.yml) 不调用签名服务，Windows 发布说明标注未签名。

1. 为维护者启用多因素认证。按 [SignPath GitHub 集成指南](https://docs.signpath.io/trusted-build-systems/github) 将官方 GitHub App 的访问范围限制在本仓库。使用 GitHub 托管的 Windows 运行器，在 SignPath 中限制源仓库、发布工作流和允许的版本标签，保护仓库的发布标签。生产签名策略必须逐次人工审批。
2. 配置两份 GitHub 构建产物的 ZIP 规则。引擎配置只允许根目录的 `nckik-audio.exe`。发行包配置只允许根目录的 `NckiksMusic-Setup-*.exe` 和 `NckiksMusic-Portable-*.exe`。要求每种文件恰好一个，设置 Authenticode 签名和可信时间戳，保留文件名与目录结构，核对产品名 `Nckik's music` 和版本。不要递归签署包内第三方组件。
3. 在 GitHub Actions 的 Secrets 中保存仅有提交权限的 `SIGNPATH_API_TOKEN`。不要把令牌写进仓库、变量或构建日志。
4. 在 Actions Variables 中填写 `SIGNPATH_ORGANIZATION_ID`、`SIGNPATH_PROJECT_SLUG`、`SIGNPATH_SIGNING_POLICY_SLUG`、`SIGNPATH_ENGINE_CONFIG` 和 `SIGNPATH_PACKAGES_CONFIG`。后两项分别填写上述两份配置的 slug。将经可信渠道核对的签名证书 SHA-256 指纹填入 `SIGNPATH_CERT_SHA256`，共 64 位十六进制字符，不带分隔符。换证前重新核对。
5. 经维护者确认后，最后设置 `SIGNPATH_ENABLED=true`。仅从含此工作流的对应 `v<版本号>` 标签运行。手动运行时也必须选择同一标签。签名启用后需要两次批准，每次最多等待两小时。首次启用时安排审批者在线，核实申请的提交、文件名和版本。

工作流先从源码编译并签署引擎，再用验签后的引擎构建安装版和便携版，最后一次提交两个发行文件。每次都校验文件清单、签名、时间戳、证书指纹和版本。验证失败、超时或拒签时不会自动降级发布。仅从最终发行文件计算 SHA-256。Actions 中的 `unsigned-*` 是短期中间文件，请勿分发。

详见 [Code signing policy](code-signing.md) 和 [基金会条款](https://signpath.org/terms)。
