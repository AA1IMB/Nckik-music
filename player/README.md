# Nckik′s music（`player/` 应用本体）

本目录为 Electron 桌面播放器本体源码与资源（当前版本见 [`package.json`](package.json)）。

旧版 `0.4.0` 工程说明已归档至 [`docs/archive/`](../docs/archive/)，请统一查阅仓库根目录的最新文档：

- **项目总览、运行方式、测试探针与用户手册**：[`../README.md`](../README.md)
- **开发环境搭建、CI 与提交规范**：[`../CONTRIBUTING.md`](../CONTRIBUTING.md)
- **版本更新日志**：[`../CHANGELOG.md`](../CHANGELOG.md)
- **安全与隐私架构说明**：[`../SECURITY.md`](../SECURITY.md)
- **第三方组件与字体许可说明**：[`../THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md)

## 常用开发命令

```powershell
# 安装依赖与编译 TypeScript 账号模块
npm ci
npx tsc -p tsconfig.accounts.json

# 启动桌面播放器
npm start

# 运行零依赖纯 Node 单测（共享核心 + 账号模块）
node tools/test-core.mjs
node tools/test-accounts.mjs
```
