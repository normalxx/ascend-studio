# Runtime notes

## Connection paths

`src/models/connections.mjs` validates endpoints and forwards requests through a short-lived local relay. The client accepts explicit API paths. For a loopback Chat Completions or Responses endpoint with only an origin, Studio adds `/v1`. A local Chat Completions server may advertise its per-sequence context in `/props`. The probe sends no credentials and can only reduce the saved budget for that request.

For streaming replies, the relay times out after 90 seconds without initial output or 45 seconds without progress. A heartbeat is insufficient. Reasoning tokens count as progress. The overall request timeout is 15 minutes. Compatible JSON chat replies are converted into streamed messages when necessary.

`src/agents/clients/cloud-worker.mjs` detects installed CLI programs. For a nonstandard installation, set an absolute path to the relevant executable or Node entry point before starting Studio. Shell wrappers are unsupported.

| Program | Override |
| --- | --- |
| codex | `ASCEND_CODEX_PATH` |
| codebuddy | `ASCEND_CODEBUDDY_PATH` |
| dsh | `ASCEND_DSH_PATH` |

A detected CLI can still require login, configuration, or a paid account. Studio does not read session cookies. The test suite uses isolated offline CLI fixtures.

## Permissions and handoff

**Local inference only** permits managed models and local loopback APIs. An
external server on a local port may still forward requests. **Block external
access for this chat** is stricter. Use a loaded model and built-in file tools.
The restriction covers Studio-controlled paths. It does not firewall other apps.

When a model API or CLI needs approval, review the recipient, purpose, size and
redacted body. In the initial final-answer request, remove optional chat history,
shared memories or team drafts as needed. Each removal rebuilds the request
before dispatch. It has no effect on earlier requests. Select local inference to
avoid subsequent remote steps. Full workspace access expires after the next task
and grants no blanket external approval.

## Local inference and memory

For the Windows [desktop assistant](windows-desktop.md), run `npm run build:desktop` from the repository root. It compiles the UI Automation and offline dictation helper against Windows .NET Framework. This preview also changes the specialized Windows runtime directory to `engines/ascend`. Upgrade the server, adapter, shared libraries and converter together. Do not mix components from previous previews.

For managed GGUF, [build the native worker](local-inference.md) for your platform. `src/models/engine.mjs` starts a private child process and connects it to the local API. GPU selection, cancellation, prefix reuse and unload share one contract. Windows also recognizes separate `runtime/ascend/cuda/ascend-server.exe` and `runtime/ascend/vulkan/ascend-server.exe` distributions with matching libraries and protocol identifiers. An arbitrary OpenAI-compatible server belongs in the API connection picker.

For the complete Qwen4 NVFP4 model, install the separate [DFlash2 worker](qwen4.md)
under `runtime/ascend/cuda/qwen4/`. The catalog indicates when it is missing.

The optional semantic encoder expects [multilingual-e5-small](https://huggingface.co/Xenova/multilingual-e5-small/tree/761b726dd34fb83930e26aab4e9ac3899aa1fa78). To use it, review the model license and copy `config.json`, `tokenizer.json`, `tokenizer_config.json` and `onnx/model_quantized.onnx` into `runtime/semantic/model/` with no subdirectories. Run `node scripts/verify-memory.mjs` before use. Missing weights leave semantic search unavailable.

## Implementation map

- `src/desktop/main.mjs` and `src/desktop/preload.cjs` connect the desktop UI to the session manager.
- `src/agents/unified.mjs` and `src/agents/studio-agent.mjs` handle model selection, request budgets, continuation and tool calls.
- `src/agents/collaboration/integration.mjs`, `src/agents/collaboration/collab.py` and `src/agents/collaboration/` schedule file edits and validation.
- `src/tools/workbench.mjs`, `src/tools/mcp.mjs` and `src/desktop/web-preview.mjs` implement tool discovery, workspace operations and preview checks.

## 中文说明

「仅本机推理」允许加载的本地模型和回环 API。回环服务可能再向外发送请求。「关闭本对话外部访问」要求使用已加载的本机模型和内置文件工具。它约束 Studio 管理的执行路径，无法阻止其他程序联网。工作区完全访问只覆盖下一条任务，向外发送仍需审批。

汇总前可展开预览，移除往轮历史、共享记忆或协作草稿，再确认重建的请求。移除仅作用于待发送的请求。已经发出的请求无法撤回。选择「余下全在本机」可停止使用外部模型。

从源码启动可以连接本机或远程 API。直接加载 GGUF 请先[构建对应的推理模块](local-inference.md)。上表列出三个客户端的路径变量，请指定可信程序。模型 API 首次等待输出限时 90 秒，输出停顿限时 45 秒，心跳不算有效输出。语义检索模型需另行获取，将上文列出的四个文件放入指定目录后运行校验脚本。
