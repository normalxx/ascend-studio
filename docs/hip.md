# AMD HIP inference · AMD 本地推理

Studio can run a standard HIP graph and a companion optimized for
`gfx1151`. Both are private child processes. Use the **ROCm** backend in
Studio or `--backend hip` from the CLI. The app manages the choice between
the two builds.

## Build on Windows x64

Use a VS x64 developer shell with Node 24, CMake, Ninja, a matching AMD
driver and the HIP SDK with clang, hipBLAS, rocSOLVER and rocBLAS.
Check [AMD's hardware list](https://rocm.docs.amd.com/projects/install-on-windows/en/latest/reference/system-requirements.html)
and set `ROCM_PATH` or `HIP_PATH` to the SDK root. The child looks for DLLs
under its own runtime directory first, then the SDK's `bin` and the caller's
`PATH`. Keep the rocBLAS libraries and architecture-specific data together.

```powershell
$env:GPU_TARGETS = "gfx1151"
node scripts/build-graph.mjs hip
node scripts/build-graph.mjs hip --gfx1151
node scripts/serve.mjs --list
node scripts/serve.mjs --model $env:ASCEND_GGUF --backend hip --device ROCm0 --context 8192
```

The example targets a single GPU architecture. For a different HIP device,
build only the standard worker with the appropriate `GPU_TARGETS`.
Use a short build path. The companion gets its own build directory with a
`-gfx1151` suffix. To build offline, set `ASCEND_GRAPH_ARCHIVE` and
`ASCEND_STRIX_ARCHIVE` to the two source archives pinned in
[CMake](../src/models/native/CMakeLists.txt). The companion requires its
pinned archive. For a build machine without the target driver, append
`--skip-probe` to each HIP build command and verify on the destination.

Keep these files together under `runtime/ascend/hip`.

| Worker | Notices |
| --- | --- |
| `ascend-graph.exe` | `llama.cpp-LICENSE.txt`, `json-LICENSE.txt`, `vision-LICENSE.txt` |
| `ascend-graph-gfx1151.exe` | `strix-LICENSE.txt`, `strix-json-LICENSE.txt` |

## Selection and memory

- Both probes must identify the same single device. The companion checks
  `gfx1151` and a wave size of 32 through HIP. A graphics product name alone
  cannot enable it.
- The tested model is a single Qwen3.6-35B-A3B UD-Q4_K_M GGUF. Studio
  checks the `qwen35moe` layout, 40 blocks, 2,048 embedding dimensions,
  256 experts with 8 active and 248,320 vocabulary entries. The native
  worker also verifies the quantization and 41 offloaded layers including
  the output. Split models, vision, MTP and explicit speculative decoding
  stay on their usual routes.
- Reserve the model size, 20,480 bytes of FP16 KV per context token
  (round the context up to a multiple of 256), 128 MiB for recurrent state
  and the larger of 2 GiB or 10% of free device memory. The worker checks the current free budget again
  before loading. There is no fixed VRAM tier.
- A real two-step warm-up verifies the sampling graph before readiness.
  A failed initialization is reaped before retrying the standard worker
  on the same device. Unload and cancellation stop the retry.
- The text worker uses batches of up to 4,096, microbatches of 1,024,
  Flash Attention and GPU greedy selection. Nonzero temperature uses the
  regular host sampler. A single vocabulary row uses a two-stage reduction
  with the lowest token ID winning ties. Other shapes use the upstream operation.
- `GET /props` on the local worker reports `hipProfile`, `allocatedContext`,
  `layers`, `batch`, `ubatch`, `gpuGreedy` and `hipReduction` for this build.
  `timings.backend_sampled_n` counts actual GPU selections returned to the
  caller. Session isolation, cancellation, in-memory prefixes and opt-in
  encrypted snapshots use the common Studio path. Snapshots include the
  worker binary's fingerprint.

Use `ASCEND_HIP_PROFILE=generic` for a control or `gfx1151` together with
`--backend hip` to reject fallback. Leave it unset for automatic selection.
To isolate the GPU reduction, set `ASCEND_HIP_REDUCE=off`. To test CPU
sampling on the same optimized graph, set `ASCEND_GRAPH_SAMPLING=host`.
Explicit HIP CLI contexts can reach 262,144 tokens when the model and
memory budget allow. Other backends and the desktop default are unchanged.

## Reproduce the checks

```powershell
$env:ASCEND_BACKEND = "hip"
$env:ASCEND_DEVICE = "ROCm0"
$env:ASCEND_HIP_PROFILE = "gfx1151"
$env:ASCEND_GRAPH_TOOLS = "1"
node tests/hardware/graph.mjs $env:ASCEND_GGUF
node tests/hardware/snapshots.mjs $env:ASCEND_GGUF
node tests/hardware/sampling.mjs $env:ASCEND_GGUF
node tests/hardware/serve.mjs $env:ASCEND_GGUF
node tests/hardware/hip-replay.mjs $env:ASCEND_GGUF $env:REPLAY_DIR
```

For an independent reduction check, build target `ascend-hip-selector`
in the companion build directory. Run the resulting test executable on a
compatible GPU with the SDK runtime on `PATH`. It checks ties, infinities,
repeated executions, the final token, fallback shapes and full and partial
buffer clears with guard regions.

The replay directory contains UTF-8 `NAME.txt`, comma-separated token IDs in
`NAME.ids` and a `manifest.json` array of objects with `case` (the name),
`n` (input token count), `text_sha256` and `ids_sha256` (lowercase file
hashes). Supply your own fixtures. The harness starts one worker per case,
verifies every token after normal tokenization and rejects cache hits,
early stops and speculative decoding. Only the offline process requests
token IDs. Its default output contains counts, digests and timings.
Keep optional `ASCEND_HIP_TRACE_DIR` outputs and verbose logs private.

## Windows hardware results

Radeon 8060S, one visible HIP adapter, Qwen3.6-35B-A3B UD-Q4_K_M
(single GGUF, 22,134,528,992 bytes), 41/41 layers on the GPU. The context
limit was 135,168 tokens with 12 CPU threads, temperature 0 and seed 3407.
Each case ran in a fresh worker and generated 128 tokens with no shared
prefix, disk restore, MTP or suffix speculation. Two prompts per length
were replayed in both orders for the optimized graph and once each for the
standard graph. All input token IDs were checked against a separate manifest.

| Graph | Input tokens | Runs | Prefill tok/s | Weighted prefill tok/s | Decode tok/s | Request s | Load s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Standard HIP | 1,024 | 2 | 758.96 | 758.95 | 57.22 | 3.57 | 9.35 |
| Optimized | 1,024 | 4 | 2,502.40 | 2,501.70 | 55.48 | 2.70 | 10.91 |
| Standard HIP | 8,192 | 2 | 1,182.86 | 1,182.84 | 53.97 | 9.28 | 9.37 |
| Optimized | 8,192 | 4 | 2,844.50 | 2,844.44 | 53.20 | 5.27 | 10.80 |

Values are arithmetic means except for weighted prefill, which divides
total input tokens by total prefill seconds. Decode uses 127 intervals
after the first prediction, including the final state reset. Request time
runs from the generate command to the completion frame. Load includes
worker initialization and warm-up and is reported separately.

The optimized graph reproduced the four reference output sequences on
both passes. The two builds use different upstream revisions and agreed
on one of four outputs. The standard worker decoded slightly faster on
these runs. The optimized worker spent less time processing the prompt,
especially at 8,192 tokens. Keeping a worker loaded avoids paying startup
time on every turn. Results apply to these inputs, this model and this GPU.

Both pinned Windows builds targeting only `gfx1151` use a vectorized
clear on the original HIP stream for aligned, whole-vector zero fills of
at least 4 KiB on the per-thread stream. All other fills keep the upstream
path. In a separate before/after check of the standard worker, the wait
between the final token and completion fell from 5,957–6,213 ms to
18–20 ms. All four output sequences were unchanged. The reset completes
before signaling completion.

The hardware checks also covered a real tool call with a returned result,
cancellation and recovery, scoped prefix reuse, encrypted snapshot reuse
across restarts and recovery from damaged cache data. With an
8,192-token limit, three chat prompts (database internals, refund tests
and JavaScript) completed at the natural stop token with identical text
and token counts in host/GPU/GPU/host order. Each sampler produced 848
tokens over six responses. The GPU sampler selected all 848 on device.

## 中文说明

在 Windows x64 开发者终端中，先安装对应显卡驱动、HIP SDK、Ninja 和
CMake，将 `ROCM_PATH` 或 `HIP_PATH` 指向 SDK 根目录。按上面的命令先构建
通用 HIP，再构建 `gfx1151` 优化版。两份程序和对应许可证放在同一目录。
如果探测程序无法启动，请检查 hipBLAS、rocSOLVER、rocBLAS 及配套内核文件。

界面里选 ROCm 即可。只有设备架构、模型结构和实际可用显存都匹配，且预热
成功，Studio 才会启用优化版。显存不足或初始化失败时会尝试同一设备的通用
HIP。切换到随机采样时保留本轮上下文，切回贪心采样后恢复 GPU 选词。可通过
本地 `/props` 的 `hipProfile` 和请求计时中的 `backend_sampled_n` 核对。

测试时将 `ASCEND_GGUF` 指向模型文件，`REPLAY_DIR` 指向本机的测试集。
测试集不随源码分发。默认每题启动独立进程，逐个核对输入 token，禁用草稿
和跨题缓存。输出目录中的 token ID 能还原内容，请勿公开上传。

在 Windows 的 Radeon 8060S 上，使用同一个 Qwen3.6-35B-A3B UD-Q4_K_M
文件和 135,168 token 上下文上限，每题都新启进程，固定生成 128 个 token。
上表的 Request 是模型就绪后从发起生成到收到完成通知的时间，包含清理缓存。
Load 单列启动和预热时间。通用版单看解码略快，优化版处理长输入更快。
输入 8,192 个 token 时，两者的平均请求耗时分别为 9.28 秒和 5.27 秒。
两版采用不同的上游版本，四道题中有三道输出不同。优化版正反两轮的输出
均与事先记录的参考序列一致。其他显卡、量化或模型需要单独验证。
