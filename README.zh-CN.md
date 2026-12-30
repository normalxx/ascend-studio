# Ascend Studio

[English](README.md) · [讨论区](https://github.com/normalxx/ascend-studio/discussions) · [参与维护](CONTRIBUTING.md)

Ascend Studio 是一款桌面编程助手。选一个项目文件夹，在对话里描述需求、审核改动、运行测试和预览网页。可以直接加载本机 GGUF，连接本机或云端 API，也可以用已安装的命令行客户端生成文本。

## Windows 下载安装

[**下载 Ascend Studio 0.14.0-fly.1 安装包（Windows x64 EXE）**](https://github.com/normalxx/ascend-studio/releases/download/v0.14.0-fly.1/Ascend-Studio-0.14.0-fly.1-Setup-x64.exe) · [SHA-256 校验文件](https://github.com/normalxx/ascend-studio/releases/download/v0.14.0-fly.1/Ascend-Studio-0.14.0-fly.1-Setup-x64.exe.sha256)

在对话栏点击[桌面](docs/windows-desktop.md)，选择一个窗口，即可用本地模型规划操作，选择只标注或确认后执行。**看图定位** 可在本机识别文字、彩色圆点和常见物体。请先标注核对，再确认点击。**语音对话** 支持连续下达指令和说“停止”，语音不能代替审批。

**Windows x64 统一安装包**内含 CUDA、适用于 gfx1151 的 ROCm/HIP、Vulkan、OpenCL 和 CPU（AVX2）。在「模型与 API」中导入或下载模型，将「推理设备」保留为「自动」。每次加载都会重新识别模型和可用显存，启动失败时自动尝试兼容的本地后端。打开模型参数可查看当前设备、上下文和回退状态。详见[安装说明与实测范围](https://github.com/normalxx/ascend-studio/blob/v0.14.0-fly.1/docs/windows-unified.md)。

GGUF 无需草稿头即可直接加载。兼容的 NVIDIA 设备还可使用 Qwen4 NVFP4 完整包、DFlash2、INT8 KV 和专家动态驻留。安装包包含 MTP 转换组件、桌面工具和本地语义检索模型。大语言模型权重需另行下载，也可直接接入 API。

此预览版尚未签名，按当前 Windows 用户安装。下载后核对 SHA-256，双击 EXE 安装，再从开始菜单打开 **Ascend Studio**。

![中文版工作台中的 Markdown 库存报表](docs/zh/workspace.png)

## 从源码运行

准备带 npm 的 Node.js 24 和 Python 3.12。Windows x64 默认使用命令 `python` 和 Microsoft Edge。Apple 芯片 Mac 使用原生 arm64 Node.js、`python3.12` 和 Google Chrome。在有写入权限的目录执行以下命令。

```powershell
git clone https://github.com/normalxx/ascend-studio.git
cd ascend-studio
npm ci --ignore-scripts
npm run setup
npm test
npm start
```

安装脚本会创建 Python 环境，按锁定版本安装模型接口、浏览器、工作区工具及语义检索依赖。首次启动会下载 Electron。如果 Python 没有加入系统路径，请先用环境变量 `ASCEND_PYTHON` 指定解释器完整路径。

测试预览版请在 `npm ci` 前切到对应分支。Windows 桌面助手需安装 .NET Framework 4.8 和 Windows 10 或 11 SDK，然后运行 `npm run build:desktop`。Windows 运行 `npm run build:graph -- vulkan`，Apple 芯片 Mac 运行 `npm run build:graph -- metal`。请先阅读[构建要求](docs/local-inference.md)和 [Mac 打包说明](src/platform/macos/README.md)。Metal 尚待 Mac 真机验收。

**建议从 API 开始。** 点击「新建任务」，在输入框下方的模型菜单中选择「连接 API」。如果本机运行了兼容 OpenAI 的服务，可以填写类似 `http://127.0.0.1:8080/v1` 的地址。端口和模型 ID 以实际服务为准。选择 Chat Completions 即可试用。远程服务须使用 HTTPS。也支持 Responses、Anthropic Messages 和 Gemini。

![中文版模型与 API 管理](docs/zh/models.png)

| 连接方式 | 对话内的操作 |
| --- | --- |
| 本机或远程 API | 点「断开」清除本次对话的选择和授权，保留连接配置，服务继续运行。 |
| 通过 Ascend Core 加载 GGUF | 导入任意分片，自动检查整组文件并显示总大小。点「卸载」结束受管理的推理进程，保留模型文件。共享该进程的其他会话也会受影响。 |
| 已安装的命令行客户端 | 每轮确认后交给客户端生成文本。点「断开」不会退出客户端账户。 |

仓库包含桌面程序和原生推理模块源码，构建时引入固定版本的 llama.cpp。专用 CUDA、专家流式加载版 Vulkan、DFlash2 运行时及权重需另行准备。使用本机 API 可以跳过原生构建。详见[运行时说明](docs/runtime.md)。

### 从源码启动本地 API

先运行 `node scripts/build-graph.mjs cuda` 编译推理模块，也可把 `cuda` 换成
`vulkan`、`metal` 或 `cpu`。用 `node scripts/serve.mjs --list` 查看实际可用的设备，
再用 `node scripts/serve.mjs --model path/to/chat.gguf` 启动[本地服务](docs/local-inference.md)。
终端会显示本机 API 地址，支持 Chat Completions 和 Responses。

### 客户端账户

请先安装并登录对应客户端。在「模型与 API → 客户端账户」查看检测结果。支持 [Codex](https://developers.openai.com/codex/noninteractive)、供 WorkBuddy 用户接入的 [CodeBuddy CLI](https://www.codebuddy.cn/docs/cli/reference)，以及 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)。部分桌面应用没有附带命令行程序。

Windows 会检查 PATH、常用安装目录、npm 全局目录以及 Codex 和 WorkBuddy 的版本目录。更新客户端后可点「重新检测」。自定义安装位置可点「指定 CLI」选择可信的命令行程序，点「自动查找」恢复自动检测。

兼容性检查可区分「已找到程序」和「命令可用」。部分客户端无法报告登录状态。文本任务在临时目录执行，沿用客户端的登录、权限和计费方式。需要结构化 MCP 调用时，请使用支持工具的本地模型或模型 API。

### 接入本机服务和测试工具

[Ollama 耗时、取消测试和本地任务实测](docs/ollama-acceptance.md) · [连接本机 Ascend API 与会话前缀复用](docs/local-api.md)

在「模型与 API → 添加模型连接」选择预设，核对请求路径，再读取模型或手填 ID。「试推理」和「测试工具」各发送一次短推理请求，可能计费。后者只核对返回的函数和参数，不执行操作。能回复正文的模型不一定支持工具。保存时不会自动测试。

| 预设 | 默认根地址 | 接口 |
| --- | --- | --- |
| Ascend Studio | `http://127.0.0.1:11440/v1` | Chat Completions |
| Ollama | `http://127.0.0.1:11434` | 原生模型列表、元数据和流式对话 |
| Ollama · OpenAI | `http://127.0.0.1:11434/v1` | Chat Completions |
| LM Studio | `http://127.0.0.1:1234/v1` | Chat Completions |

先启动服务，以实际端口为准。Ollama 原生连接支持文本、工具及其结果，会传递上下文与输出上限。转发前会检查本机模型信息，服务端报告为远程的本地别名会被拒绝。回环地址本身无法保证离线。严格离线时请用本机权重，同时在服务端限制外连。

### 用本地模型查天气

在对话中启用浏览器工具，在自动模式下问「上海今天会下雨吗？」。支持工具调用的模型可以请求查询。核对城市并允许后，Studio 将城市名发给地理编码服务，再用返回的城市坐标向 [Open-Meteo](https://open-meteo.com/) 查询天气。天气接口不会收到对话全文。没有指定城市时，请补充城市，不会通过 IP 定位。普通聊天模式不启用工具。免费公共接口适用 [Open-Meteo 非商用条款](https://open-meteo.com/en/terms)。

## 查看任务和成果

点击标题旁的「任务面板」或按 **Ctrl+J**（Mac 也可按 **⌘J**）。点击文件卡预览内容，点「变更」核对差异，确认后可撤销最近一次符合条件的修改。

- **成果**按文件合并多轮修改。Markdown、CSV、TSV 可切换排版和原文。HTML 使用隔离预览。
- **文件**支持按全文、文件名或定义检索。选择当前目录或整个工作区，按回车搜索，点击结果直达对应行。详见[搜索和限定修改](docs/workspace-search.md)。选中片段后点击「引用到对话」，也可以输入 **@** 或点击回形针添加 UTF-8 文本文件。输入框左上角按添加顺序显示图标和文件名。Windows 优先使用系统关联图标。点击图标查看内容，悬停后点 × 移除。
- **大文件**每个最多 100 MiB（104,857,600 字节）。超过 100,000 字节时，默认引用首段，按约 8 KiB 分段并保留完整字符。点击图标，输入段号并按回车，确认内容后点「引用此段」。只有选定片段会随消息发送。原文件变更或重启应用后，可重新添加文件以切换片段。
- **过程**按轮展示计划、模型用量、工具参数和结果。
- **工具**按需列出已启用的内置工具。从文件打开工具可预填路径。核对参数后运行，结果可以插入草稿。

执行中按回车把补充要求加入当前会话队列。待发消息可以编辑、调整顺序、暂停和移除。停止任务、拒绝授权、任务失败或重启应用后队列暂停。请在继续前确认模型和权限。

协作模型、工具权限和指令统一在「… → 会话设置」中管理。同一菜单也可打开项目记忆、创建分支和导出 Markdown。

### 本地创建 React 项目

选择本机模型和空工作区，描述要创建的 React TypeScript 项目，以及点击按钮后
应该出现的文字。Studio 会先检查类型，在隔离浏览器里操作，出错时自动尝试修复。
确认写入后，点击 **App.tsx** 可以直接使用。[查看示例、适用范围和真模型实测](docs/react-projects.md)。

## 项目目录

`src/core`、`src/agents`、`src/models` 和 `src/tools` 存放共享逻辑。`src/desktop` 管理桌面进程，
通过受限接口连接 `src/ui`。支持 Windows x64 和 Apple 芯片 Mac。
详见[目录说明和测试命令](docs/architecture.md)。

## 下载本地模型

打开 **模型与 API → 下载模型**。可从较小的 Qwen3.5-4B、9B 开始。选择 Qwen4-35B-A3B 时请核对内存预算，保留全部分片。安装匹配的推理模块后，选择已校验的 GGUF 即可在 Studio 内加载。Mac 版显示 GGUF 主模型和统一内存估算。

Windows 版在「主模型」下载完整模型，在「草稿头」单独下载 MTP。
中文界面或上海时区默认使用第三方中国镜像 hf-mirror.com，可切换到 Hugging Face 官方源。
手动选择后会记住下载源。两者都可能通过共享的内容分发网络传输权重。

模型空间根据内存、显存、磁盘和本地运行时估算适配情况。
可更改目录和下载源，勾选「显示所有规格」查看其他版本。分片 GGUF 全部通过 SHA-256
校验后合并显示为一个模型。暂停或重启 Studio 后可在同一目录继续下载。

支持的 Blackwell 显卡可选择 **NVFP4 · DFlash2**。完整模型为 34.38 GB 的
`.ascend` 文件，配套 CUDA 运行时启用 INT8 KV 和专家动态驻留。
直接加载 GGUF 可先试 UD-Q4_K_M。可选的 Q8_0 MTP 是草稿模型，需要配套的
Windows CUDA 运行时和转换组件。详见[本地部署说明](docs/qwen4.md)。

![主模型下载](docs/zh/catalog.png)

<details>
<summary>查看 MTP 草稿头下载界面</summary>

![MTP 草稿头下载](docs/zh/drafts.png)

</details>

## 模型参数

启动时不会加载上次使用的本地模型。点对话下方的模型选择器加载模型。点「卸载」释放推理进程，保留模型文件。直接查询 GitHub 可以不加载模型。例如粘贴公开 PR 地址并要求检查 CI，或明确要求用 Google Chrome 打开链接，核对目标后批准。

本地托管模型的自动输出预算默认取上下文的三分之一，最多 32,768 个 token。详细回答模式下的普通对话最多可用一半窗口，上限为 65,536。根据窗口大小，快捷选项可选到 32K、64K 或 96K。也可直接输入数值。普通 GGUF 初始窗口通常为 8K，可在模型支持、内存充足时调大。

点对话框下方的模型名，再点 GGUF 模型或 API 右侧的调节图标。参数按模型或连接保存，对使用它的所有会话生效。命令行客户端自行管理输出限制。

![中文版模型参数](docs/zh/limits.png)

- **上下文窗口**由输入、历史、工具和输出共用。调大窗口会增加内存占用，已加载的 GGUF 模型需要重载。
- **单次输出上限**留空为自动，也可以输入不小于 32 且小于窗口的整数。剩余空间和服务端限制可能降低实际额度。只改输出上限无需重载。
- **达到上限后自动续写**允许对未完成的正文追加最多两次请求。关闭后首次触顶即暂停，想继续时点「接着写」后发送。官方 DeepSeek Chat Completions 接口还支持调整推理强度。

请把所有 GGUF 分片放在同一目录。重复导入另一片或再次扫描同一目录时，Studio 会沿用原来的模型。不同量化版本仍分开列出。导入不会拼接或删除磁盘上的权重文件。

## 在终端使用本地智能体

指定工作区后，可以直接加载 GGUF，也可以接本机模型 API。默认只读，支持逐次审核差异或允许工作区写入。详见[命令行与编辑器接入](docs/agent-cli.md)，包含取消和按检查点撤销的用法。

```sh
node scripts/agent.mjs --workspace ../orders --gguf ./models/chat.gguf --prompt "检查订单金额的计算逻辑"
```

## 试一个小任务

可以在空项目里试试「做一个库存看板，支持 CSV 导入，测试空行、重复商品编号和低库存提醒」。在「… → 会话设置」里添加其他模型，查看拆分后的任务、代码差异和验证结果。确认写入后，点击 HTML 文件卡片即可操作页面。

![中文版 MCP 工具发现与 SQLite 检索](docs/zh/tools.png)

- 按 **Enter** 发送，**Shift+Enter** 换行。点右上角 **EN** 切换英文，输入中的草稿会保留。
- 模型明确返回长度上限且已有正文时，自动和详细模式会在剩余预算内最多续写两段，可能产生额外 API 费用。若仍未结束，可点「接着写」后发送。工具参数不完整时不会执行该调用。
- 敏感文件请放在工作区以外。远程授权可能涉及之前的消息、项目源码、工具结果和共享记忆。请核对发送目标，并谨慎选择能以本机用户权限运行的第三方工具。

## 欢迎一起维护

欢迎用不同显卡和模型做兼容性测试、改进翻译、复现接口问题，或贡献更好的交互设计。可以[提出想法](https://github.com/normalxx/ascend-studio/discussions)、[报告问题](https://github.com/normalxx/ascend-studio/issues/new/choose)，也可以提交一个带测试的小改动。请先阅读[参与指南](CONTRIBUTING.md)和[安全说明](SECURITY.md)。

自研部分按 [PolyForm Noncommercial 1.0.0](LICENSE) 非商用源码许可公开。商业使用需另行取得相关权利人的授权。[第三方组件](THIRD_PARTY_NOTICES.md)沿用各自许可。
