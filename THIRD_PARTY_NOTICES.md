# 第三方组件与许可证

本项目自身代码使用 [MIT 许可证](LICENSE)。第三方组件及资产分别适用其各自的授权条款。

| 组件 | 用途 | 许可证 |
| --- | --- | --- |
| [Kyant0/AndroidLiquidGlass (Backdrop)](https://github.com/Kyant0/AndroidLiquidGlass) | Android 端 `LiquidGlass.kt` 参考并改写了圆角距离场、镜头折射、七段色散和镜面高光算法。Copyright 2025 Kyant | [Apache License 2.0](android/app/src/main/assets/licenses/AndroidLiquidGlass.txt) |
| [node-forge](https://github.com/digitalbazaar/forge) | Windows 设备互联生成本地 TLS 证书 | [BSD-3-Clause](https://github.com/digitalbazaar/forge/blob/main/LICENSE) |
| `electron` | Electron 33 桌面运行时，在 `devDependencies` 中声明，打包时随应用提供 | MIT |
| Chromium | 随 Electron 提供的浏览器引擎 | BSD-3-Clause。所含第三方组件适用各自的许可证。 |
| `music-metadata` | 读取本地音频的元数据 | MIT |
| `ws` | WebSocket 通信 | MIT |
| `qrcode-generator` | 生成登录二维码 | MIT |
| `jsqr` | 开发与探针用二维码识别，`devDependency` | Apache-2.0 |
| `typescript` | 账号模块编译与类型检查，`devDependency` | Apache-2.0 |
| `electron-builder` | 生成 Windows 安装包和便携版，`devDependency` | MIT |
| `@types/node` | Node.js 类型声明，`devDependency` | MIT |
| Windows WASAPI / Media Foundation | 原生音频引擎动态链接调用的 Windows 系统 API，由操作系统提供 | 按 Windows 系统许可条款提供 |

依赖版本与传递依赖见 [`player/package-lock.json`](player/package-lock.json)。分发时请保留相应依赖的许可证和版权声明。Electron 发行物随附 `LICENSE` 和 `LICENSES.chromium.html`，后者收录 Chromium 所含组件的授权信息。

## 字体

项目已移除过渡用的苹方字体。应用界面与桌面歌词默认使用 Microsoft YaHei UI、Segoe UI 等系统字体。安装包不再随包分发受限的第三方字体文件。
