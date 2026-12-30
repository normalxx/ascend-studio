# Local GGUF inference · 本地 GGUF 推理

Studio runs the graph worker as a private child process. It uses llama.cpp and
ggml for tensor execution. Studio owns device selection, model validation, the
MoE placement, token and tool boundaries, generation, cancellation
and cache isolation. The worker never starts an upstream web server.

| Host | Build | Installed worker | Validation |
| --- | --- | --- | --- |
| Windows x64 | `npm run build:graph -- vulkan` | `runtime/ascend/vulkan/ascend-graph.exe` | [Hardware results](verification.md) |
| Apple Silicon, native arm64 | `npm run build:graph -- metal` | `runtime/ascend/metal/ascend-graph` | [Packaging and acceptance](../src/platform/macos/README.md) pending on a Mac |

## Graph backends and local API

For an optional image input, see [local vision](local-vision.md).

Build each worker separately on the target host with Node 24, CMake 3.22 or newer,
a C++17 compiler and the matching SDK. The build script checks the target before
installing the worker and its upstream license files. The GPU driver and any
vendor runtime libraries remain host requirements. For a headless build you can
run these scripts directly from a source checkout without installing Electron.

| ID | Target and toolchain | Verification for this change |
| --- | --- | --- |
| `cpu` | Windows x64, Linux x64/arm64, Apple Silicon, native C++ | Windows x64 AVX2 |
| `cuda` | Windows or Linux, CUDA toolkit with cuBLAS | Windows RTX 5060 Ti, CUDA 13.4 |
| `vulkan` | Windows or Linux, Vulkan SDK with glslc | Windows RTX 5060 Ti and Intel integrated graphics |
| `metal` | Apple Silicon, Xcode and Metal compiler | Protocol tests only |
| `hip` | ROCm on Windows or Linux | [Windows Radeon 8060S, standard and optimized gfx1151](hip.md) |
| `sycl` | Intel oneAPI on a supported Windows or Linux host | Experimental build target |
| `musa`, `cann` | Linux with a matching vendor SDK | Experimental build targets |
| `opencl` | Windows or Linux with OpenCL headers, loader and Python | Windows Intel integrated graphics |
| `openvino` | Windows or Linux with OpenVINO C++ SDK, oneTBB and OpenCL | [Windows CPU, iGPU and NPU checks](openvino.md) · explicit device only |

An experimental target still needs a successful vendor build, driver probe and
real generation test. Linux support here covers the engine and CLI. Desktop
packaging on Linux is outside this release. Only a valid device returned by a
worker is eligible for graph execution. Studio checks the loaded backend,
adapter name, context and actual offloaded layers. Explicit device selection
pins a graph worker. The native CUDA service handles separate MTP files. The
specialized packed runtime handles DFlash2. Choose automatic placement to allow
those routes. CPU mode requires an installed CPU build and reports zero GPU
layers. It comes last in automatic placement.

```sh
node scripts/build-graph.mjs cpu
node scripts/serve.mjs --list
node scripts/serve.mjs --model path/to/chat.gguf --backend cpu --context 8192
```

Use `--backend cuda --device CUDA0` to pin the first CUDA adapter shown by
`--list`. For NVIDIA builds, set the standard CMake `CUDAARCHS` environment
variable for your target before configuring a fresh build directory.
The service prints a JSON ready event with the actual base URL, context,
device and route. The default port is assigned by the OS. Use `--port 11440`
for a fixed port. Graph requests go to `GET /v1/models`,
`POST /v1/chat/completions` or `POST /v1/responses` using model `ascend-local`.
The server binds to IPv4 loopback only. Other local processes can access it.
Do not forward this unauthenticated listener to another machine. Ctrl+C
stops the worker. API tool calls are proposals for the client to execute.

For hardware checks set `ASCEND_BACKEND`, `ASCEND_DEVICE` and `ASCEND_GGUF`.
Run `node tests/hardware/serve.mjs` for the service lifecycle,
`node tests/hardware/graph.mjs` for cancellation and scoped cache checks,
and `node tests/hardware/throughput.mjs` for three streaming requests on a
local Qwen chat model at an 8192-token context. Compare response correctness
and actual token counts alongside latency and throughput.

### Compare local devices

For an unloaded dense GGUF, open its model settings, select **Auto** and
choose **Compare devices**. Two or more probed graph devices are required.
The test uses synthetic order amounts and two warm greedy replies per device.
It counts prompt processing, excludes loading and disables continuation
proposals. It never samples a conversation or starts an API service.
Only correct, complete outputs with matching text and token counts are
comparable. If the largest group is tied or has fewer than two devices the
test leaves the choice unchanged. When devices differ by at most 3% Studio
respects the existing preference order. Loading time and other workloads
may favor a different device.

Stop at any time. **Save** applies the recommendation for this model and
context. A manual selection takes priority. A changed file, worker, adapter
or memory placement invalidates the preference. Automatic selection can try
another adapter after a failed load. An explicitly selected adapter stays
pinned. Use **Reset** and **Save** to clear the recommendation.

Run `node tests/hardware/device-comparison.mjs <model.gguf>` from a Windows
desktop build with its graph workers installed. The test exercises stopping,
rejecting a concurrent load, saving, tampered receipts, starting the selected
worker and unloading. See [device measurements](verification.md).

### Verified prompt reuse within a reply

The graph worker builds a private index of token suffixes for one request.
It proposes a short continuation from the prompt or already accepted text.
It also tracks bounded changes in alignment after insertions and deletions.
A verified replacement can be proposed again only if its source span and
adjacent token IDs agree. Every proposed token still needs verification.
The loaded model checks all candidates in a batch. At the first mismatch the
worker discards the rest and rewinds both attention and recurrent state. If
rewinding fails, it clears the sequence, replays accepted tokens and switches
to single-token decoding. Only confirmed tokens enter the stream. The
pinned release implements recurrent replay for these hybrids. As with any
change in floating-point batch shape, check output parity
for new models and drivers.

This path needs a compatible Qwen hybrid architecture, known state geometry,
greedy generation and no tools. The default upper bound is three on CPU and
eight on a discrete CUDA or Vulkan device with full GPU layers. Expert tensors
may still reside on the host. Fully resident dense Qwen3.5 on CUDA can use 32
when the model has known compact recurrent replay geometry. Even then the
worker starts narrow. It widens only while following an aligned prompt span
after at least six confirmed tokens. New replacements stay bounded at eight.
Use the confirmed and offered counters to assess each workload.

The planner accounts for current free memory, prompt capacity, model size,
allocator reserve and bytes per recurrent state. It reduces the width or
selects ordinary decoding if memory is tight. Failed context allocation
retries without rollback rows. This needs no extra draft weights and is
independent of MTP, DFlash2 and saved prompt checkpoints.

Use `ASCEND_GRAPH_LOOKAHEAD=0` at worker startup for the baseline. An integer
from 2 to 8 requests a cap. Fully resident dense CUDA and Vulkan also accept
12, 16, 24 and 32, subject to the same capacity checks. `timings.lookup_max`
reports the eligible budget and `lookup_peak` the largest actual proposal.
`lookup_trials`, `lookup_offered`, `lookup_accepted` and `lookup_resets`
describe the current reply.

For the pinned CUDA sources the single-slot Qwen3.5 graph can also read
pending recurrent state directly when committing a scalar step. This avoids
copying the only available row and storing a step that cannot be rolled back.
Multi-token verification retains the regular state path. The build checks
four upstream file digests before applying the optimization to build-local
copies. Set `ASCEND_GRAPH_REPLAY=copy` before loading for an A/B check.
`direct_replay_graph` says whether the worker has constructed this graph.
It does not count kernel launches. See [matched runs](gguf-verification.md).

### Integrated Intel graphics

The desktop OpenCL build embeds kernels. Install the vendor's OpenCL driver
and the matching headers and loader for compilation. By default the worker
selects an Intel platform. It honors explicit `GGML_OPENCL_PLATFORM` or
`GGML_OPENCL_DEVICE` values. Set `ASCEND_OPENCL_ADRENO=1` **when building**
to select the separate, unverified Adreno configuration. On shared memory
devices Studio limits placement by available host RAM and a reserve. First
use can take substantially longer while the driver compiles kernels. Compare
Vulkan and OpenCL locally before selecting a default for a new PC.

## Build and run

1. Follow [source setup](../README.md) through `npm run setup`. Install CMake 3.22 or later. Windows needs the x64 MSVC C++ toolchain, a Windows SDK, Vulkan SDK including `glslc` and a Vulkan driver. Run from a developer shell. On a Mac use Xcode with the macOS SDK, native arm64 Node and the Metal toolchain.
2. Run the build command for the host above. CMake verifies the upstream archive against the SHA-256 pinned in [CMakeLists.txt](../src/models/native/CMakeLists.txt). The build links the pinned library without rewriting its source. The Mac build embeds the shader library. Keep the two accompanying [license files](../THIRD_PARTY_NOTICES.md) with the worker.
3. Run the worker with `--probe`. Check for a device such as `Vulkan1` or `MTL0`. Device IDs depend on the host. A successful compile alone cannot verify offload. A missing device, the wrong backend or zero offloaded layers fails native acceptance.
4. Start Studio with `npm start`. Download a main model or import a GGUF shard. Choose a backend or GPU in the model settings, then select the model below the prompt. Unload releases the process and keeps the model files. Start with a small context if memory is tight.

The default build uses a pinned upstream archive. For offline builds set
`ASCEND_GRAPH_ARCHIVE` to an exact local copy of the tarball. For development
with an independently reviewed checkout set `ASCEND_GRAPH_SOURCE` instead.
The latter bypasses archive verification. Use a fresh `ASCEND_GRAPH_BUILD_DIR`
when changing checkout, compiler or generator. Keep Windows build paths short.

## Expert placement

The graph worker can place attention and shared weights on the GPU while
keeping some routed experts in host memory. The model still decides which
experts run for each token. The planner never skips an expert to save time.

For partially offloaded, supported MoE models the worker reads each shard's
tensor table. It budgets the actual tensor byte sizes after reserving memory
for KV, backend buffers and recurrent replay. Token lookup matrices assigned
to CPU and unused next-token heads do not occupy the GPU budget. Static
placement fills a contiguous suffix of expert groups. A CUDA alternative
keeps routed weights on the host and caches active experts on the device.
An unsupported layout or a failed placement retries ordinary layers on the
same adapter. If there is no working allocation, loading fails.

Power users can set these process options **before** launching Studio.

| Variable | Choices |
| --- | --- |
| `ASCEND_GRAPH_EXPERTS` | `auto` (default), `layers`, `host`, `resident`, or CUDA `cache` |
| `ASCEND_GRAPH_EXPERT_MIB` | Optional positive ceiling for the shared weight and expert budget in MiB, still limited by current free memory |
| `ASCEND_GRAPH_CPU_SHARE` | Fraction from 0 through 1 for CPU processing of CUDA cache misses, default 0 |

The ready event reports the applied plan, host and device group counts,
planned device weight MiB and observed cache MiB. A layer count alone does
not show expert residency. CPU memory still matters. File mapping may page
fault on a cold or overcommitted host. This is independent of the separate
packed CUDA engine. See [measurements and scope](verification.md).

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

The Qwen4 main model can use split GGUF files. The upstream loader supports
the pre-tokenizer and fused tensor layout. All shards must be
present and compatible. The main model works without a draft. NVFP4 expert
conversion, separate MTP drafts and DFlash2 require the matching [Windows
CUDA components](qwen4.md). An expert file and a prompt checkpoint serve
different purposes. A generic GGUF may still have an unsupported architecture,
quantization or conversation template.

### Qwen4 built-in draft on the graph worker

Set `ASCEND_GRAPH_MTP=2` to try two speculative tokens (range 1–4).
With `ASCEND_GRAPH_MTP=adaptive` the Qwen4 embedded head starts at two,
tries four after five fully accepted two-token offers and returns to
two when a four-token offer keeps at most two. Each answer resets this
state. A small rollback budget limits the head to a fixed two. The
`mtp_widths` array counts actual offers of one to four draft tokens
including short end-of-window batches. Lookups do not train this policy.
Use `--mtp --adaptive-pair` with the hardware comparison to check fixed
two versus adaptive on a given machine. The option is off by default.

Use the CUDA graph worker, for example `--backend cuda --device CUDA0`.
This is optional and separate from the **Import MTP** control. It reads
the extra block already in a Qwen4 35B GGUF. There is no conversion, new
model file or download. It requires the compatible 41-block layout, one
next-token block, partial resident expert placement, sufficient lookahead
and memory, and context at most 32,768. Check `mtpDepth` in `/props`
before interpreting the timing fields. Unsupported layouts run without
the draft. Failed initialization can retry with the target alone.

The target verifies each suggestion. Verified continuation has priority,
then the draft head. The draft is disabled on sampling, tool turns and
the first request after restoring a parked or on-disk state. Watch
`mtp_rounds`, `mtp_offered`, `mtp_accepted`, `mtp_fused`, `mtp_device_rows`
and `mtp_failures` to distinguish actual drafting from model availability.
The head consumes memory that could otherwise hold experts. See the
[matched tests](gguf-verification.md) before choosing a depth.

The CPU backend and split graphs reuse a CPU thread team where available.
`ASCEND_GRAPH_POOL=off` disables it. Values 0–100 select the poll setting.
`ASCEND_GRAPH_THREADS` requests up to 32 threads within the host limit.
Compare with the defaults on the target device, especially on laptops.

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

### Loopback API keys and request limits

The API serves one generation at a time. Up to eight calls can wait per
worker. A full queue returns HTTP 429 and `local_busy`. Cancelling a waiter
releases its slot immediately. An active cancellation drains the worker
before the next response. The graph worker preserves the entire input and
limits only generation to the remaining space. A full context is an error.
When generation reaches that limit, inspect `finish_reason: "length"` in
Chat or `status: "incomplete"` in Responses.

If `/props` advertises `prompt_cache_key: "memory-v1"`, either endpoint
accepts an optional opaque `prompt_cache_key` of up to 256 UTF-8 bytes.
Use distinct random keys per conversation, tool set and trust boundary.
Treat the loopback endpoint as accessible to other software on this machine.
Keys select a cache, never authorize a request. Studio derives a service-local
identifier and still checks the actual prefix. Reuse can skip prompt work,
not generation. Anonymous requests do not opt in.

For alternating clients the service can park up to four inactive prefixes
of at least 256 tokens. On a new generation it drops entries parked for
ten minutes. The bank uses at most a quarter of the memory available beyond
3 GiB of free RAM, capped at 256 MiB. Set `ASCEND_GRAPH_PREFIX_MIB=0` to
disable this bank, or select a lower MiB ceiling. `timings.memory_n` counts
tokens restored from the bank, `disk_n` counts disk restores and `cache_n`
includes all reused tokens. Client keys never enable the desktop disk cache.
Restarting the service clears the bank.

### Conversational checkpoints

For a fully offloaded dense Qwen3.5 model on a discrete CUDA or Vulkan
device, the worker can keep the recurrent checkpoint on that same device.
It validates the token prefix, sequence and complete tensor layout on
restore. The optional fast path requires an exact match with the reviewed
upstream sources at build time. A different layout uses the host serializer.
No device pointers are saved to disk.

A separate rewind point at a 512-token batch boundary can retain a long
system prompt or reference document when you change the final request.
There must be at least 128 prompt tokens after that boundary, plus the
final token used to recover logits. The worker can keep this point in RAM
when GPU memory is tight. It uses at most 128 MiB for this point and
reserves 1/8 of reported VRAM, clamped to 768–2048 MiB, before allocating
optional GPU copies. If free VRAM falls below two thirds of the reserve,
the next request releases optional device copies. The context in use
stays loaded. A host rewind counts against the inactive budget below,
evicting an older entry when needed. When the budget is insufficient,
a missing checkpoint costs more prompt work. It does not reduce the
input window. Rewind is disabled for disk checkpoint requests and when
a vision projector is attached.

Both Studio and keyed API clients can resume inactive conversations.
An in-process gateway uses an opaque, temporary session handle. Only the
gateway can request this handle. A public cache key cannot select a
private chat or enable disk storage. Switching namespaces, using an
anonymous request or starting a disk-backed turn drops the inactive bank.
Keep local processes trusted. These handles are not user authentication.

For diagnostics, `ASCEND_GRAPH_CHECKPOINT=host` retains the regular host
checkpoint and disables rewind. Use `ram` for host checkpoints including
rewind or `active` for just the active device checkpoint with host parking.
Automatic selection is the default. `ASCEND_GRAPH_PREFIX_MIB=0` disables
inactive parking and the RAM budget for rewind. Combine it with `host`
to run the previous single-conversation policy. The encrypted SSD option
is independent.

| Timing field | Meaning |
| --- | --- |
| `cache_n` | All prompt tokens reused on this request |
| `memory_n` | Tokens restored from a parked conversation |
| `device_cache_n` | Portion of `memory_n` restored on the device |
| `anchor_n` | Tokens actually reused from the earlier batch boundary |
| `anchor_position`, `anchor_mib`, `anchor_device` | Saved rewind point, rounded size and location |
| `checkpoint_mib`, `checkpoint_device` | Active recurrent checkpoint only, rounded size and location |
| `state_trimmed`, `reparked` | Optional device state discarded, or an already verified prefix parked without copying it again |

See [measured session switches and prompt revisions](gguf-verification.md#switching-between-local-tasks).

## Windows diagnostics

The Windows expert runtime can write local model paths in temporary logs
beside its binaries. Studio reserves new private logs at startup and removes
the ones it still owns when the last worker exits normally. Per-process
event logs move to `Ascend-data/logs/native-*` under the application data
directory. Existing files, locked files and logs from a crash can remain.
Review local logs for personal information before sharing any diagnostics.

Windows packaging screens each graph executable for checkout and user
paths. CUDA can embed compiler paths even when C++ path remapping is on.
Point `ASCEND_GRAPH_BUILD_DIR` to a clean, short build directory outside
user profiles before a distributable build. Run
`python -B tests/native/package-paths.py` to exercise this guard.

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

稠密 GGUF 卸载后，在模型参数里选「自动」，有两个及以上可用设备时可以点「本机测速」。逐个加载，使用固定测试题，核对两次结果和 token 数。显示含输入处理的热运行速度，加载时间单独排除。测速不读取会话，随时可停。点保存后推荐才生效，恢复默认并保存可清除。设备、模型、运行时或可用内存导致的分配方案变化时会重新检查。手动指定设备优先。


Qwen3.5 稠密模型在 CPU、独显全量加载的 CUDA 和 Vulkan 上自动评估多 token 验证预算。它仅在确定性生成且没有工具定义时尝试复用重复片段，每个 token 经主模型验证才会发出。自动模式按实时余量缩小窗口，分配失败回退。设定环境变量 `ASCEND_GRAPH_LOOKAHEAD=0` 后重启模型即可做对照。桌面 OpenCL 已验证 Intel 共享显存核显，首次运行可能需要等待驱动编译。

1. 按[源码说明](../README.zh-CN.md)安装依赖。需要 CMake 3.22 或更新版。Windows 使用 MSVC x64、Windows SDK、含 `glslc` 的 Vulkan SDK 和可用驱动。Apple 芯片 Mac 需要原生 arm64 工具链、Xcode 与 Metal 编译环境。
2. AMD 设备请参考 [HIP 构建与验收](hip.md)。按表中命令构建，在生成的程序后加 `--probe` 确认设备。构建会校验固定版本的 llama.cpp 压缩包。离线可用 `ASCEND_GRAPH_ARCHIVE` 指定相同压缩包。Windows 路径过长可通过 `ASCEND_GRAPH_BUILD_DIR` 选择较短路径。
3. 启动 Studio，在模型空间导入任一 GGUF 分片或下载主模型。选择后端和 GPU，在对话里加载。请保留整组分片。独显可以只放部分层，核显和 Metal 统一内存不能重复计入。显存不足时先缩短上下文或更换较小的模型。
4. Vulkan 与 Metal 直接使用主模型。专用 CUDA 的 `.ascend` 专家权重、MTP、DFlash2 与会话 KV 各自独立。通用后端无需先转换为 NVFP4。若 Qwen4 原始分片含完整草稿层，通用 CUDA 可用 `ASCEND_GRAPH_MTP=2` 试用两步预测。此选项默认关闭，不需要另选草稿文件。具体模型架构、量化和模板仍要逐一验证。
5. 「重启后复用本机 KV」默认关闭。启用后，符合条件的会话可保存加密快照，关闭时清理该会话的快照。前缀至少 256 个 token，单份最多 192 MiB，保留预算 2 GiB，预留可用空间 3 GiB。模型、设备、工作区、授权或提示变化都可能使快照失效。缓存损坏时重新计算。
6. Windows 专用专家引擎的临时日志可能含本地模型路径。正常关闭最后一个进程时，Studio 清理本次创建且仍归它管理的私有日志，并把新的进程事件日志移入应用数据目录。旧文件、锁定文件和异常退出的日志可能保留。分享前请检查个人信息。
7. 运行上面的三项硬件测试，核实设备、实际放入 GPU 的层数、生成、工具调用、取消恢复、不同会话隔离和重启后命中。读取磁盘和加载模型耗时需另计。Mac 构建与真机测试请按[独立步骤](../src/platform/macos/README.md)执行。

## Small expert batches

The CPU worker shares a row queue across active experts. A job owns
complete dot products for a contiguous range of output rows. The original
function still computes each dot and applies scales. The scheduler skips
NUMA, fewer than two active experts or threads, more than 128 active
experts, and batches with eight or more positions. It also defers to the
original dispatcher when the upstream tiled implementation is forced.

`ASCEND_GRAPH_ROWS=auto` starts at 256 rows per job and halves the span
for small workloads. A power of two between 16 and 1024 sets another
ceiling. Use `off` for the original dispatch. The graph worker reports the
ceiling in `/props` as `rowSpan` (0 auto, -1 off). The per-request
`timings.expert_row_ops` counts actual matrix dispatches, not tokens.
The CMake integration checks the CPU file digest before generating a local
build copy. An unrecognized source uses its original CPU dispatch.
`-DASCEND_EXPERT_ROWS=OFF` also disables the adaptation at build time.

多专家混合推理时，CPU 线程可以一起处理当前激活的专家。单个输出行不会拆给不同线程。
默认按任务量调整每批行数。可用 `ASCEND_GRAPH_ROWS=off` 做同程序对照，检查
`timings.expert_row_ops` 确认本次请求是否实际使用。见[同条件实测](gguf-verification.md)。
