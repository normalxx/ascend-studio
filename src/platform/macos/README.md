# Ascend Studio on Apple Silicon

Use native arm64 Node.js 24 with npm, Python 3.12 and Google Chrome for browser tests. For local inference install Xcode and CMake 3.22 or newer. Follow the [GPU guide](../../../docs/local-inference.md). Metal support in this preview is awaiting native acceptance.
Run these commands in the repository root. If Python is outside PATH, set
`ASCEND_PYTHON` to the absolute path of your Python 3.12 executable before setup.

```sh
npm ci --ignore-scripts
npm run setup
npm run build:graph -- metal
runtime/ascend/metal/ascend-graph --probe
npm test
npm run test:e2e
npm start
```

## Local package

Use a relocatable arm64 Python 3.12 distribution and a standalone Node.js binary.
The build compiles the Metal worker with embedded shaders, stages both upstream
licenses, and signs the worker and the app locally. Use the path printed by the
first command in the second command. Set `ASCEND_API_ONLY=1` for both commands
to omit native inference explicitly.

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

Choose a GGUF main model under **Models & API → Download models**. The catalog
uses a unified memory estimate. Resume in the same folder. After the SHA-256
checks, select the model in the chat picker. Verify that the worker lists a GPU
and that the running model reports Metal. Unload releases the process.
For the packaged GPU checks, put a small local chat GGUF in `ASCEND_GGUF` as an
absolute path and run `npm run test:mac` again with the app path. Without the
variable the test reports a skip for actual model inference. Set
`ASCEND_GRAPH_TOOLS=1` to include the function-call check with a suitable Qwen
model. No CUDA MTP, DFlash2, Windows ACP executable picker or bundled Codex MCP
OAuth login is included. Use an API if no Metal device is available.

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

本机推理请先安装 Xcode 和 CMake 3.22 或以上，按上文构建并确认探测到了 Metal。
在「模型与 API → 下载模型」查看统一内存估算，选择主模型并下载。可在同一目录续传，
每个分片都会校验 SHA-256。随后在对话下方选择并加载 GGUF，确认推理设备为 Metal。
可用「卸载」释放进程。Mac 不使用 CUDA MTP 或 DFlash2。

构建和测试均设置 `ASCEND_API_ONLY=1` 可跳过本地推理组件。完整验收需在 Apple 芯片
真机设置 `ASCEND_GGUF` 为本机聊天模型的绝对路径，配合 `npm run test:mac` 检查推理、
跨进程缓存和桌面交互。当前版本仍待真机验收，未设置模型时的测试仅覆盖基础功能。

![Mac 版模型下载中心](../../../docs/zh/catalog-macos.png)
