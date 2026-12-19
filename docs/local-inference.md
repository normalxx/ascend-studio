# Local GGUF inference · 本地 GGUF 推理

Studio runs the graph worker as a private child process. It uses llama.cpp and
ggml for tensor execution. Studio owns device selection, model validation, the
Qwen4 loader adaptations, token and tool boundaries, generation, cancellation
and cache isolation. The worker never starts an upstream web server.

| Host | Build | Installed worker | Validation |
| --- | --- | --- | --- |
| Windows x64 | `npm run build:graph -- vulkan` | `runtime/ascend/vulkan/ascend-graph.exe` | [Hardware results](verification.md) |
| Apple Silicon, native arm64 | `npm run build:graph -- metal` | `runtime/ascend/metal/ascend-graph` | [Packaging and acceptance](../src/platform/macos/README.md) pending on a Mac |

## Build and run

1. Follow [source setup](../README.md) through `npm run setup`. Install CMake 3.22 or later. Windows needs the x64 MSVC C++ toolchain, a Windows SDK, Vulkan SDK including `glslc` and a Vulkan driver. Run from a developer shell. On a Mac use Xcode with the macOS SDK, native arm64 Node and the Metal toolchain.
2. Run the build command for the host above. CMake verifies the upstream archive against the SHA-256 pinned in [CMakeLists.txt](../src/models/native/CMakeLists.txt). The build writes adapted C++ files under the build directory and leaves the source archive unchanged. The Mac build embeds the shader library. Keep the two accompanying [license files](../THIRD_PARTY_NOTICES.md) with the worker.
3. Run the worker with `--probe`. Check for a device such as `Vulkan1` or `MTL0`. Device IDs depend on the host. A successful compile alone cannot verify offload. A missing device, the wrong backend or zero offloaded layers fails native acceptance.
4. Start Studio with `npm start`. Download a main model or import a GGUF shard. Choose a backend or GPU in the model settings, then select the model below the prompt. Unload releases the process and keeps the model files. Start with a small context if memory is tight.

The default build uses a pinned upstream archive. For offline builds set
`ASCEND_GRAPH_ARCHIVE` to an exact local copy of the tarball. For development
with an independently reviewed checkout set `ASCEND_GRAPH_SOURCE` instead.
The latter bypasses archive verification. Use a fresh `ASCEND_GRAPH_BUILD_DIR`
when changing checkout, compiler or generator. Keep Windows build paths short.

## Placement and models

The graph worker can offload some layers to a discrete GPU and leave others on
the CPU. Integrated graphics and Metal share memory with the OS. The memory
estimate does not add GPU and host capacities on those devices. Close other
models or reduce the context when allocation fails. A disconnected GPU must
be reselected.

For a typical dense model, automatic mode prefers a graph device. Windows may
also have independent CUDA and streamed-expert runtimes. The automatic choice
for MoE depends on model size, available memory and installed components.
Select a specific GPU when comparing devices. Use **Unload** before changing
files on disk.

The Qwen4 main model can use split GGUF files. The build adds support for
the Qwen4 pre-tokenizer and views over fused tensor rows. All shards must be
present and compatible. This path runs the main model only. NVFP4 expert
conversion, separate MTP drafts and DFlash2 require the matching [Windows
CUDA components](qwen4.md). An expert file and a prompt checkpoint serve
different purposes. A generic GGUF may still have an unsupported architecture,
quantization or conversation template.

## Prompt reuse

Within one process the worker checks token prefixes and retains model state.
For a hybrid Qwen model a checkpoint includes recurrent state. Studio can
recompute the final prompt token to obtain logits, so a repeated 26-token
prompt can show 25 reused tokens. When a follow-up extends the same Qwen
chat, the previous assistant turn keeps the generation prefix. The prompt
count includes both new and reused tokens. New sessions and changes to workspace,
permissions, tools or memory can prevent reuse.

**Reuse local KV after restarting** is off by default. When enabled for a
chat, Studio can save a checkpoint for a compatible graph worker. Disk
records are encrypted with AES-256-GCM. Electron safeStorage wraps the
random key. A record is bound to the session scope, worker hash, model file
identity for each shard, device configuration and context. File identity
uses path, size and modification time. Keep model files immutable while in
use. The worker must verify the actual token prefix after restoring the state.
A miss, unavailable secure storage or corrupt record permits normal inference.

The write policy requires at least 256 prefix tokens, limits one snapshot to
192 MiB, retains a 2 GiB disk budget and reserves 3 GiB of free space. Large
states can be skipped. Disable the option to clear the chat's saved records.
Account for the time and space of saving large checkpoints before enabling
them on a slow drive. The turn details distinguish in-memory reuse from
restored tokens and provider usage.

## Windows diagnostics

The Windows expert runtime can write local model paths in temporary logs
beside its binaries. Studio reserves new private logs at startup and removes
the ones it still owns when the last worker exits normally. Per-process
event logs move to `Ascend-data/logs/native-*` under the application data
directory. Existing files, locked files and logs from a crash can remain.
Review local logs for personal information before sharing any diagnostics.

## Hardware checks

Use a trusted Qwen chat model and a disposable test profile. From a Windows
developer shell with PowerShell, substitute the device from `--probe`.

```powershell
$env:ASCEND_DEVICE = "Vulkan1"
$env:ASCEND_GGUF = "C:\models\Qwen3.5-4B-Q4_K_M.gguf"
$env:ASCEND_GRAPH_TOOLS = "1"
npm run test:graph
npm run test:snapshots
npm run test:desktop
```

On Apple Silicon run the same npm tests with `ASCEND_GGUF` exported in the
shell. Leave `ASCEND_DEVICE` unset for the first Metal device. The [Mac
package test](../src/platform/macos/README.md) can exercise the worker inside
the app bundle. Record the GPU, model, context, actual token counts, route,
replies, cancel behavior and checkpoint hits after a process restart. Report
a skipped hardware check separately.

## 中文使用说明

1. 按[源码说明](../README.zh-CN.md)安装依赖。需要 CMake 3.22 或更新版。Windows 使用 MSVC x64、Windows SDK、含 `glslc` 的 Vulkan SDK 和可用驱动。Apple 芯片 Mac 需要原生 arm64 工具链、Xcode 与 Metal 编译环境。
2. 按表中命令构建，在生成的程序后加 `--probe` 确认设备。构建会校验固定版本的 llama.cpp 压缩包。离线可用 `ASCEND_GRAPH_ARCHIVE` 指定相同压缩包。Windows 路径过长可通过 `ASCEND_GRAPH_BUILD_DIR` 选择较短路径。
3. 启动 Studio，在模型空间导入任一 GGUF 分片或下载主模型。选择后端和 GPU，在对话里加载。请保留整组分片。独显可以只放部分层，核显和 Metal 统一内存不能重复计入。显存不足时先缩短上下文或更换较小的模型。
4. Vulkan 与 Metal 直接使用主模型。专用 CUDA 的 `.ascend` 专家权重、MTP、DFlash2 与会话 KV 各自独立。通用后端无需先转换为 NVFP4。具体模型架构、量化和模板仍要逐一验证。
5. 「重启后复用本机 KV」默认关闭。启用后，符合条件的会话可保存加密快照，关闭时清理该会话的快照。前缀至少 256 个 token，单份最多 192 MiB，保留预算 2 GiB，预留可用空间 3 GiB。模型、设备、工作区、授权或提示变化都可能使快照失效。缓存损坏时重新计算。
6. Windows 专用专家引擎的临时日志可能含本地模型路径。正常关闭最后一个进程时，Studio 清理本次创建且仍归它管理的私有日志，并把新的进程事件日志移入应用数据目录。旧文件、锁定文件和异常退出的日志可能保留。分享前请检查个人信息。
7. 运行上面的三项硬件测试，核实设备、实际放入 GPU 的层数、生成、工具调用、取消恢复、不同会话隔离和重启后命中。读取磁盘和加载模型耗时需另计。Mac 构建与真机测试请按[独立步骤](../src/platform/macos/README.md)执行。
