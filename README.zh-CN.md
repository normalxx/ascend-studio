# Ascend Studio

[English](README.md) · [讨论区](https://github.com/normalxx/ascend-studio/discussions) · [参与维护](CONTRIBUTING.md)

Ascend Studio 是一款桌面编程助手。选一个项目文件夹，在对话里描述修改需求，就可以查看计划、审核改动、运行测试和预览网页。推理既可以走本机模型服务，也可以接云端 API，或通过已安装的命令行客户端生成文本。

## Windows 下载安装

[**下载 Ascend Studio 0.12.0-fly.2 安装包（Windows x64 EXE）**](https://github.com/normalxx/ascend-studio/releases/download/v0.12.0-fly.2/Ascend-Studio-0.12.0-fly.2-Setup-x64.exe) · [SHA-256 校验文件](https://github.com/normalxx/ascend-studio/releases/download/v0.12.0-fly.2/Ascend-Studio-0.12.0-fly.2-Setup-x64.exe.sha256)

本版修复了 Markdown 示例误触发工具、读取文件时行号越界，以及翻译和取消请求被误判为天气查询的问题。

下载后核对 SHA-256，双击 EXE 安装，再从开始菜单打开 **Ascend Studio**。
这个预览版尚未签名，按当前 Windows 用户安装。内含 CUDA、Vulkan、Qwen4 DFlash2、
MTP 转换组件、桌面工具和本地语义检索模型。大语言模型权重需另行下载，也可直接接入 API。

![中文版工作台中的 Markdown 库存报表](docs/zh/workspace.png)

## 从源码运行

准备带 npm 的 Node.js 24 和 Python 3.12。Windows x64 默认使用命令 `python` 和 Microsoft Edge。Apple 芯片 Mac 使用原生 arm64 Node.js、`python3.12` 和 Google Chrome。在有写入权限的目录执行以下命令。

```powershell
git clone --branch fly https://github.com/normalxx/ascend-studio.git
cd ascend-studio
npm ci --ignore-scripts
npm run setup
npm test
npm start
```

安装脚本会创建 Python 环境，按锁定版本安装模型接口、浏览器、工作区工具及语义检索依赖。首次启动会下载 Electron。如果 Python 没有加入系统路径，请先用环境变量 `ASCEND_PYTHON` 指定解释器完整路径。

**Apple 芯片 Mac** 支持本机和远程 API、客户端账户、项目工具与模型下载。运行 `npm run build:mac` 可以在 `dist/macos` 下创建本地临时签名的应用，打包需要可迁移的 Python 3.12。详见 [Mac 构建、验证和功能范围](src/platform/macos/README.md)。

**建议从 API 开始。** 点击「新建任务」，在输入框下方的模型菜单中选择「连接 API」。如果本机运行了兼容 OpenAI 的服务，可以填写类似 `http://127.0.0.1:8080/v1` 的地址。端口和模型 ID 以实际服务为准。选择 Chat Completions 即可试用。远程服务须使用 HTTPS。也支持 Responses、Anthropic Messages 和 Gemini。

![中文版模型与 API 管理](docs/zh/models.png)

| 连接方式 | 对话内的操作 |
| --- | --- |
| 本机或远程 API | 点「断开」清除本次对话的选择和授权，保留连接配置，服务继续运行。 |
| 通过 Ascend Core 加载 GGUF | 导入任意分片，自动检查整组文件并显示总大小。点「卸载」结束受管理的推理进程，保留模型文件。共享该进程的其他会话也会受影响。 |
| 已安装的命令行客户端 | 每轮确认后交给客户端生成文本。点「断开」不会退出客户端账户。 |

源码仓库包含桌面程序、推理适配器、协同调度和工具源码。原生 Ascend Core 发行文件、权重、凭据和便携程序未随仓库分发。没有原生运行时也可以在自己的电脑上启动兼容的 GGUF 推理服务，再通过本机 API 接入。详见[运行时说明](docs/runtime.md)。

### 客户端账户

请先安装并登录对应客户端。在「模型与 API → 客户端账户」查看检测结果。支持 [Codex](https://developers.openai.com/codex/noninteractive)、供 WorkBuddy 用户接入的 [CodeBuddy CLI](https://www.codebuddy.cn/docs/cli/reference)，以及 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)。部分桌面应用没有附带命令行程序。

Windows 会检查 PATH、常用安装目录、npm 全局目录以及 Codex 和 WorkBuddy 的版本目录。更新客户端后可点「重新检测」。自定义安装位置可点「指定 CLI」选择可信的命令行程序，点「自动查找」恢复自动检测。

客户端在临时目录处理文本任务，沿用自身的登录、权限和计费方式。Studio 不会将订阅转换成 API 密钥。检测到程序只表示已安装，实际可用额度和模型取决于客户端账户。需要结构化 MCP 工具调用时，请接入支持工具的模型 API。

### 用本地模型查天气

在对话中启用浏览器工具，在自动模式下问「上海今天会下雨吗？」。支持工具调用的模型可以请求查询。核对城市并允许后，Studio 将城市名发给地理编码服务，再用返回的城市坐标向 [Open-Meteo](https://open-meteo.com/) 查询天气。天气接口不会收到对话全文。没有指定城市时，请补充城市，不会通过 IP 定位。普通聊天模式不启用工具。免费公共接口适用 [Open-Meteo 非商用条款](https://open-meteo.com/en/terms)。

## 查看任务和成果

点击标题旁的「任务面板」或按 **Ctrl+J**（Mac 也可按 **⌘J**）。点击文件卡预览内容，点「变更」核对差异，确认后可撤销最近一次符合条件的修改。

- **成果**按文件合并多轮修改。Markdown、CSV、TSV 可切换排版和原文。HTML 使用隔离预览。
- **文件**按名称筛选，回车搜索工作区正文。选中片段可以引用到草稿。在对话输入框键入 **@** 也能选择文件，请在发送前核对引用内容。
- **过程**按轮展示计划、模型用量、工具参数和结果。
- **工具**按需列出已启用的内置工具。从文件打开工具可预填路径。核对参数后运行，结果可以插入草稿。

执行中按回车把补充要求加入当前会话队列。待发消息可以编辑、调整顺序、暂停和移除。停止任务、拒绝授权、任务失败或重启应用后队列暂停。请在继续前确认模型和权限。

协作模型、工具权限和指令统一在「… → 会话设置」中管理。同一菜单也可打开项目记忆、创建分支和导出 Markdown。

## 项目目录

`src/core`、`src/agents`、`src/models` 和 `src/tools` 存放共享逻辑。`src/desktop` 管理桌面进程，
通过受限接口连接 `src/ui`。支持 Windows x64 和 Apple 芯片 Mac。
详见[目录说明和测试命令](docs/architecture.md)。

## 下载 Qwen4

打开 **模型与 API → 下载模型**。Mac 版可下载两种 GGUF 主模型，显示统一内存和磁盘容量。校验完成后点「打开下载目录」，使用支持对应模型的本机服务加载分片，再通过「添加连接」接入。支持在同一目录续传。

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

启动时不会加载上次使用的本地模型。点对话下方的模型选择器，选择要加载的模型。使用完毕后，在选择器或「模型与 API」中点「卸载」。这会释放推理进程，保留文件。加载前无法向该模型发送新消息。

本地托管模型的自动输出预算默认取上下文的三分之一，最多 32,768 个 token。详细回答模式下的普通对话最多可用一半窗口，上限为 65,536。根据窗口大小，快捷选项可选到 32K、64K 或 96K。也可直接输入数值。普通 GGUF 初始窗口通常为 8K，可在模型支持、内存充足时调大。

点对话框下方的模型名，再点 GGUF 模型或 API 右侧的调节图标。参数按模型或连接保存，对使用它的所有会话生效。命令行客户端自行管理输出限制。

![中文版模型参数](docs/zh/limits.png)

- **上下文窗口**由输入、历史、工具和输出共用。调大窗口会增加内存占用，已加载的 GGUF 模型需要重载。
- **单次输出上限**留空为自动，也可以输入不小于 32 且小于窗口的整数。剩余空间和服务端限制可能降低实际额度。只改输出上限无需重载。
- **达到上限后自动续写**允许对未完成的正文追加最多两次请求。关闭后首次触顶即暂停，想继续时点「接着写」后发送。官方 DeepSeek Chat Completions 接口还支持调整推理强度。

请把所有 GGUF 分片放在同一目录。重复导入另一片或再次扫描同一目录时，Studio 会沿用原来的模型。不同量化版本仍分开列出。导入不会拼接或删除磁盘上的权重文件。

## 试一个小任务

可以在空项目里试试「做一个库存看板，支持 CSV 导入，测试空行、重复商品编号和低库存提醒」。在「… → 会话设置」里添加其他模型，查看拆分后的任务、代码差异和验证结果。确认写入后，点击 HTML 文件卡片即可操作页面。

![中文版 MCP 工具发现与 SQLite 检索](docs/zh/tools.png)

- 按 **Enter** 发送，**Shift+Enter** 换行。点右上角 **EN** 切换英文，输入中的草稿会保留。
- 模型明确返回长度上限且已有正文时，自动和详细模式会在剩余预算内最多续写两段，可能产生额外 API 费用。若仍未结束，可点「接着写」后发送。工具参数不完整时不会执行该调用。
- 敏感文件请放在工作区以外。远程授权可能涉及之前的消息、项目源码、工具结果和共享记忆。请核对发送目标，并谨慎选择能以本机用户权限运行的第三方工具。

## 欢迎一起维护

欢迎用不同显卡和模型做兼容性测试、改进翻译、复现接口问题，或贡献更好的交互设计。可以[提出想法](https://github.com/normalxx/ascend-studio/discussions)、[报告问题](https://github.com/normalxx/ascend-studio/issues/new/choose)，也可以提交一个带测试的小改动。请先阅读[参与指南](CONTRIBUTING.md)和[安全说明](SECURITY.md)。

自研部分按 [PolyForm Noncommercial 1.0.0](LICENSE) 非商用源码许可公开。商业使用需另行取得相关权利人的授权。[第三方组件](THIRD_PARTY_NOTICES.md)沿用各自许可。
