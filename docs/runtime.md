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

## Local inference and memory

The optional native adapter in `src/models/engine.mjs` expects an independently installed Ascend Core runtime, including its companion libraries and compatible GPU driver. It looks for `runtime/ascend/cuda/ascend-server.exe` or `runtime/ascend/vulkan/ascend-server.exe` and verifies the backend's protocol identifiers. The source checkout alone supports model APIs without this runtime. Do not replace the executable with a server that has a different launch contract.

For the complete Qwen4 NVFP4 model, install the separate [DFlash2 worker](qwen4.md)
under `runtime/ascend/cuda/qwen4/`. The catalog indicates when it is missing.

The optional semantic encoder expects [multilingual-e5-small](https://huggingface.co/Xenova/multilingual-e5-small/tree/761b726dd34fb83930e26aab4e9ac3899aa1fa78). To use it, review the model license and copy `config.json`, `tokenizer.json`, `tokenizer_config.json` and `onnx/model_quantized.onnx` into `runtime/semantic/model/` with no subdirectories. Run `node scripts/verify-memory.mjs` before use. Missing weights leave semantic search unavailable.

## Implementation map

- `src/desktop/main.mjs` and `src/desktop/preload.cjs` connect the desktop UI to the session manager.
- `src/agents/unified.mjs` and `src/agents/studio-agent.mjs` handle model selection, request budgets, continuation and tool calls.
- `src/agents/collaboration/integration.mjs`, `src/agents/collaboration/collab.py` and `src/agents/collaboration/` schedule file edits and validation.
- `src/tools/workbench.mjs`, `src/tools/mcp.mjs` and `src/desktop/web-preview.mjs` implement tool discovery, workspace operations and preview checks.

## 中文说明

从源码启动可以直接接本地或远程 API。直接加载 GGUF 需要完整的可选原生运行时，普通推理服务请走 API。上表列出了三个客户端的自定义路径变量，请指定可信程序。首次等待输出限时 90 秒，输出停顿限时 45 秒，心跳不算有效输出。语义检索模型需另行获取，将上文列出的四个文件放入指定目录后运行校验脚本。
