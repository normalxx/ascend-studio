# Ascend Studio on Apple Silicon

Use native arm64 Node.js 24 with npm, Python 3.12 and Google Chrome for browser tests.
Run these commands in the repository root. If Python is outside PATH, set
`ASCEND_PYTHON` to the absolute path of your Python 3.12 executable before setup.

```sh
npm ci --ignore-scripts
npm run setup
npm test
npm run test:e2e
npm start
```

## Local package

Use a relocatable arm64 Python 3.12 distribution and a standalone Node.js binary.
The build checks the copied Python environment and signs the app locally.
Use the path printed by the first command in the second command.

```sh
npm run build:mac
npm run test:mac -- "/full/path/to/Ascend Studio.app"
```

Each build creates a fresh folder under `dist/macos/`. The app is ad hoc signed for
local development and has no Apple notarization. Tests use temporary settings and a
loopback API. Source builds use `Ascend-data/`. Packaged builds keep projects,
settings and default downloads in `~/Library/Application Support/Ascend Studio/`.
Set `ASCEND_STUDIO_STATE` to use a separate data directory.

Connect a local or remote model via API, or use a supported installed CLI for text.
See [client paths](../../../docs/runtime.md). Command+N creates a task, Command+K
opens the command palette and Command+J toggles the task panel.

Under **Models & API → Download models**, choose a source and a folder. Enable
**All variants** to see both GGUF sizes. Resume in the same folder. Studio checks
the SHA-256 of each part. Select **Open download folder**, load the files in a
server supporting the model architecture and quantization, then use **Add connection**.
Check the server's memory requirements before downloading. This build provides
no managed Metal inference, CUDA MTP, DFlash2, Windows ACP executable picker
or bundled Codex MCP OAuth login.

![GGUF downloads on Apple Silicon](../../../docs/en/catalog-macos.png)

## 中文说明

使用原生 arm64 Node.js 24、npm 和 Python 3.12，浏览器测试使用 Google Chrome。
在仓库根目录按上面的命令安装、运行和测试。找不到 python3.12 时，在安装前将
`ASCEND_PYTHON` 设为 Python 3.12 程序的绝对路径。

本机打包需要可迁移的 arm64 Python 3.12 和独立的 Node.js 程序。
运行 `npm run build:mac` 后，把输出的应用路径交给 `npm run test:mac`。
每次打包都在 `dist/macos/` 生成新目录。应用使用本地临时签名，未经 Apple 公证。
测试使用临时配置和本机模拟 API。源码版使用项目目录下的 `Ascend-data/`，
打包版使用 `~/Library/Application Support/Ascend Studio/`。可用
`ASCEND_STUDIO_STATE` 指定独立的数据目录。

通过 API 接入本机或远程服务，也可使用已安装的客户端完成文本任务。
⌘N 新建任务，⌘K 打开命令面板，⌘J 切换任务面板。

在「模型与 API → 下载模型」选择来源和目录。勾选「显示所有规格」查看两种 GGUF 主模型。
可在同一目录续传，每个分片都会校验 SHA-256。下载前请确认服务支持对应模型、量化规格和内存需求。
完成后点「打开下载目录」，由兼容服务加载，再用「添加连接」接入。
当前尚未集成 Metal 推理、CUDA MTP、DFlash2、Windows ACP 程序选择器或内置 Codex MCP 授权登录。

![Mac 版模型下载中心](../../../docs/zh/catalog-macos.png)
