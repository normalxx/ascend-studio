# Project layout / 项目目录

| Path | Responsibility | 职责 |
| --- | --- | --- |
| `src/desktop/` | Electron lifecycle, IPC, preload and isolated previews | 桌面进程、受限接口和隔离预览 |
| `src/ui/` | Renderer, styles, translations and vendored UI assets | 界面、样式、翻译和第三方资源 |
| `src/core/` | Context, memory, privacy, project and process utilities | 上下文、记忆、隐私和进程管理 |
| `src/agents/` | Task planning, client adapters and collaborative execution | 任务规划、客户端适配和协作执行 |
| `src/models/` | Local runtimes, GGUF discovery, API protocols and settings | 推理服务、模型识别、API 和参数 |
| `src/tools/` | MCP, workspace tools and data processing | 工具接入与数据处理 |
| `src/platform/` | Platform selection, executable paths and GPU detection | 系统选择、可执行文件和硬件探测 |
| `runtime/` | Dependency manifests and locally installed dependencies | 依赖清单与本机运行环境 |
| `scripts/` | Setup, validation and test entry points | 环境安装、检查和测试入口 |
| `tests/` | Unit, integration and desktop UI checks | 单元、集成和桌面测试 |

## Platform boundaries / 平台边界

[Platform selection](../src/platform/index.mjs) enables Windows x64 and
[Apple Silicon macOS](../src/platform/macos/README.md). Platform modules handle
executable paths, native windows and device detection. Windows can run optional
Ascend Core backends. On Mac, verified GGUF downloads are for external servers.
The pull request workflow runs on Windows.

支持 Windows x64 和 Apple 芯片 Mac。平台层负责程序路径、窗口和设备探测。
Windows 可选装本地推理组件。Mac 可下载校验 GGUF，再通过外部模型服务接入。
当前 PR 自动检查运行在 Windows。

## Checks / 验证

After [setup](../README.md), run these commands at the repository root.
按[中文说明](../README.zh-CN.md)安装后，在仓库根目录执行。

| Command | Scope |
| --- | --- |
| `python scripts/check.py` | Source layout and syntax / 目录与语法 |
| `npm run test:unit` | Isolated modules / 单元测试 |
| `npm run test:integration` | Service and workflow integration / 服务与任务集成 |
| `npm test` | Both suites above / 单元与集成测试 |
| `npm run test:e2e` | Electron UI with Playwright / 桌面交互 |

Add `test-*.mjs` under `tests/unit/`, `tests/integration/` or `tests/e2e/`.
The [test runner](../scripts/test.mjs) discovers these files automatically.
