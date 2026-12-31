# Preview verification · 预览版验证

For the unified Windows installer, see [installed build checks](windows-unified.md#installed-build-checks).

Windows 统一安装包请查看[安装与验证说明](windows-unified.md#中文说明)。

These worker checks precede the earlier Windows preview and graph results. Bring your own local
models and run the [native acceptance tests](local-inference.md) before
relying on a new device or quantization.

See [the 1.2.0 comparison](gguf-verification.md) for the newer GGUF runtime,
including split mixture-of-experts weights. The historical graph tables below
used llama.cpp revision `3cf03257`. The specialized worker has a separate build.

## Device sampling and local inference checks

These measurements use Windows x64, a Core Ultra 7 251HX, 32 GiB RAM and a
GeForce RTX 5060 Ti with 8 GiB. They describe this host only. Do not compare
the GGUF and specialized model tables as if they used the same weights.

### Greedy token selection

Run `node tests/hardware/sampling.mjs <model.gguf>` with `ASCEND_BACKEND`
and `ASCEND_DEVICE` set. The script interleaves host, device, device, host
on fresh workers. Each leg warms the model, switches to stochastic sampling
and back, then runs the same English explanation, Chinese refund checklist and
JavaScript exercise. Context 8,192, temperature zero, no speculation, no prefix
hit. The script rejects different text hashes, token counts, placement or a
worker that never sampled on device. Rates are total output tokens divided
by worker decode seconds across both legs per mode. They exclude model load,
prefill, network and rendering.

| Device | GGUF | Output tokens per mode | Host tok/s | Device tok/s |
| --- | --- | ---: | ---: | ---: |
| CUDA | Qwen3 0.6B Q8_0 | 642 | 383.33 | 402.29 |
| CUDA | Qwen3.5 4B Q4_K_M | 890 | 112.53 | 115.50 |
| CUDA | Qwen3.5 9B Q4_K_M | 756 | 70.27 | 71.56 |
| Vulkan | Qwen3 0.6B Q8_0 | 646 | 374.59 | 306.82 |
| Vulkan | Qwen3.5 4B Q4_K_M | 866 | 107.88 | 98.84 |
| Vulkan | Qwen3.5 9B Q4_K_M | 798 | 66.54 | 63.17 |

Full-offload CUDA uses device greedy selection by default. Partial offload,
stochastic requests and other backends retain host selection. To compare,
set `ASCEND_GRAPH_SAMPLING=host` or `backend` before loading the worker.
A second CUDA 4B pair after changing the defaults measured 111.15 vs 114.09.
Agreement within one backend does not imply identical generations across GPUs.

Run `node tests/hardware/snapshots.mjs <model.gguf>` to compare restored
and cold follow-ups across new processes. CUDA and Vulkan 4B both restored
400/401 prompt tokens, answered the follow-up correctly and recovered from a
corrupted encrypted checkpoint. The Vulkan 0.6B control missed the arithmetic
assertion (72 instead of 92) with both 362/408 restored and zero restored.
It is not a passing correctness result.

### Independent server comparison

An unmodified llama.cpp server was built separately from the same pinned
source archive using MSVC, CUDA, SM 120 and release flags on this host. Run
`tests/hardware/compare.mjs` with the GGUF path and the absolute path of a
trusted binary in `ASCEND_STOCK_SERVER`. Set `ASCEND_GRAPH_LOOKAHEAD=0` to
reproduce this baseline. Run with `ASCEND_COMPARE_ROTATION`
set to 0, 1 and 2 to rotate the order of the three modes. No model or binary
is included. The server must support the listed switches.

Both sides used one slot, context 8,192, batch 512, microbatch 256,
greedy sampling and the same serialized Qwen prompt. We disabled prefix
reuse, prompt checkpoints and speculation. The server's default checkpoint
split had changed two generations in an earlier run, which failed the
comparison. Each mode ran the three prompts twice per rotation after a
warm-up. All 162 measured replies matched within their model and prompt
in the controlled run. The test checks input counts, offload, completion
and output hashes. Native counts can differ by the stop token.

| Model | Visible tokens per mode | Server host sampling | Server device sampling | Studio CUDA |
| --- | ---: | ---: | ---: | ---: |
| Qwen3 0.6B Q8_0 | 1,926 | 291.91 | 358.36 | 379.72 |
| Qwen3.5 4B Q4_K_M | 2,670 | 99.47 | 111.04 | 112.81 |
| Qwen3.5 9B Q4_K_M | 2,268 | 64.88 | 69.40 | 70.18 |

Values are visible tokens per wall second, measured from HTTP request to
stream completion and excluding model load. The server uses its completion
route with preformatted input. Studio uses Chat Completions including prompt
formatting. Differences from the device-sampling server on 4B and 9B are
small. These measurements cover short, warm, single-user requests only.

### Automatic placement in the desktop

Windows Electron, the same machine and Qwen3.5-4B Q4_K_M, context 8,192.
After a cancelled run, all five devices passed a 192-token prompt and two
identical 49-token answers. The numbers include prompt processing and the
worker round trip, exclude load time and do not use prefix hits or speculative
decoding. They measure one small extraction task.

| Device | Output tokens per second |
| --- | ---: |
| CUDA, discrete | 100.4 |
| Vulkan, discrete | 89.9 |
| CPU | 8.1 |
| Vulkan, integrated | 5.6 |
| OpenCL, integrated | 2.0 |

Saving chose the CUDA worker on the next launch. The test confirmed the
actual device ID and unloaded the model. It also checked that cancellation
did not persist a choice and that the backend rejected a forged receipt.

### Verified continuation comparison

The following run uses the same host, stock source revision, 8,192-token
context, GPU placement, greedy sampling, HTTP timing and cache controls as
above. Run `tests/hardware/compare.mjs` without extra arguments for short
writing and coding prompts. Add `--records` for 24 billing records or
`--holdout` for two more transformations, JavaScript edits and Chinese stock
data. Add `--revisions` to exercise variable-length edits and renames.
These last three suites compare with the stock server using device
sampling, both alone and with `ngram-simple` at N=4, M=8 and minimum hits 1.
Each suite ran in forward and reverse order with a warm-up per load. This
table uses **visible tokens per wall second** including prompt processing,
excluding model load. Each row compares the same text with the same token
denominator, ignoring the server's extra stop token.

| Qwen3.5 Q4_K_M | Task | Input → output per request | Stock device | Stock ngram | Studio CUDA |
| --- | --- | --- | ---: | ---: | ---: |
| 4B | Short prompts | 33→134, 31→107, 34→204 | 111.13 | — | 112.53 |
| 9B | Short prompts | 33→155, 31→76, 34→147 | 69.46 | — | 70.48 |
| 4B | Code + stock | 413→372, 303→256 | 109.49 | 141.59 | 404.58 |
| 9B | Code + stock | 413→372, 303→256 | 68.68 | 109.99 | 263.75 |
| 4B | Records | 639→588 | 109.71 | 132.52 | 491.11 |
| 9B | Records | 639→588 | 68.98 | 103.10 | 307.16 |
| 4B | Variable edits | 405→368, 186→141 | 108.89 | 141.67 | 360.84 |
| 9B | Variable edits | 405→368, 186→141 | 68.53 | 109.37 | 241.39 |

All 96 measured responses matched their corresponding prompt and model by
SHA-256 and finished naturally. The transformation cases also checked every
field or the requested source edit. The two ordinary prose tasks made **zero**
proposals. A speed gain on repeated structure does not predict the rate for
new prose or agent tool calls. First-token latency can increase. On the 4B
records input the median was 172.0 ms in Studio and 167.7 ms with stock ngram.

These cases are development regressions. The earlier implementation was
slower than stock ngram on variable edits (131.30 and 82.11 tok/s). Tracking
verified edit boundaries improved those cases but reduced the records result
from 514.03 and 320.98 tok/s. Proposed tokens always pass through target
verification. Batching can still change floating-point rounding, so test
additional models and workloads before drawing broader conclusions.

`tests/hardware/lookup.mjs <model.gguf> 0 auto auto 0` isolates the feature
within Studio. The table shows two-run mean **native decode** tokens/s for
the same records case with no prefix hit. Device numbers are local to the
test machine. The graph planner chose different widths on the two GPU APIs
for 9B because their reported memory budgets differed.

| Device | Model | Off | On | Actual width |
| --- | --- | ---: | ---: | ---: |
| CUDA | 4B | 114.6 | 574.8 | 8 |
| CUDA | 9B | 71.3 | 353.3 | 7 |
| Vulkan, discrete | 4B | 105.0 | 261.5 | 8 |
| Vulkan, discrete | 9B | 66.2 | 177.5 | 8 |
| CPU | 4B | 11.6 | 33.3 | 3 |

The standalone C++17 test `tests/native/continuation.cpp` replays fixed
and generated edits, rejections, tiny budgets and disabled proposals. On
Windows it passed under MSVC with checked iterators. In a developer shell
use `cl /EHsc /MTd /std:c++17 tests/native/continuation.cpp`, then run
`continuation.exe`. The test uses no GPU, external headers or weights.

`tests/hardware/lookup-safety.mjs` exercised Chat Completions and Responses
limits, cancellation during a stream, subsequent generation, session
isolation and the tool and sampling opt-outs on CPU, CUDA and discrete Vulkan.
A separate Windows OpenCL run loaded Qwen3 0.6B and Qwen3.5 4B on integrated
Intel graphics with 29 and 33 layers offloaded, context 4,096. Both passed
stream cancellation and recovery. An exact repeat reused 25 of 26 prompt
tokens. A different session reused zero. No other OpenCL device was tested.

The integrated device also ran `tests/hardware/throughput.mjs` three times
per model and API, context 8,192 and a 33-token prompt. With 4B both produced
the same 124 tokens (median 7.52 tok/s Vulkan, 2.60 OpenCL). On 0.6B the
outputs differed (92 vs 99 tokens), so we exclude it from this comparison.

### Specialized Qwen4 35B reference

Three fresh loads of an existing local NVFP4 distribution with the optional
DFlash2 worker, INT8 KV, draft window 8 and context 66,661. Use
`tests/hardware/dflash2.mjs` with the external model, runtime and matching
hashed prompts. No cache hits. Median load 12.71 s, excluded from rates.
These results validate routing to that worker. The graph worker does not
implement this specialized path.

| Case | Prompt | Output in run order | Median tok/s | Phase |
| --- | ---: | --- | ---: | --- |
| Conversation | 38 | 925 / 900 / 1,016 | 105.31 | Decode |
| Structured JSON | 98 | 7,230 in all runs | 263.48 | Decode |
| Prose | 19 | 1,015 / 840 / 1,200 | 112.08 | Decode |
| Chinese | 47 | 802 / 521 / 677 | 84.84 | Decode |
| Long input | 16,676 | 32 | 8,030.05 | Prefill |
| Long input | 66,617 | 1 | 8,887.60 | Prefill |

The structured output passed the fixed token hash and all 200 record checks
three times. The final prose run hit its output limit. The two prefill cases
intentionally cap generation. Free-form generations vary even with a fixed
seed, so these data alone establish neither quality parity nor a speedup over
another engine.

## Windows 0.13.0-fly.6

This update addresses independent review. The loopback integration tests exercise two API names resolving to one reported model, both streaming and JSON, plus removal of drafts before the final answer. These cases must remain partial. Provider-reported names are compared within the same service. If the service supplies no usable model name, Studio can only compare the configured names. Distinct underlying weights cannot be verified from API labels.

For an explicit independent review, the standalone HTML and multi-file workflows reserve a different reviewer and submit the generated HTML or combined diff. A cloud reviewer requires its own transfer approval. Failed or denied review leaves a partial result. A completed review can contain findings. The user still controls file approval.

Run `node tests/integration/test-unified.mjs` after setup. The examples use temporary workspaces, a loopback model service and a stubbed HTML preview. The prior [hardware measurements](qwen4.md#preview-0130-fly5) belong to .5. No changes to GPU kernels were made in .6.

本版复核测试覆盖同服务的模型别名、移除协作草稿、拒绝外发和中途切换本机模型。独立复核会检查最终网页或多文件补丁。若服务不返回实际模型名，Studio 只能依据配置判断，无法证明两套权重确实不同。下方历史性能数据来自上一版。

## Windows 0.13.0-fly.5

All inference used local models or loopback. The desktop had one RTX 5060 Ti with 8 GB VRAM and 32 GB system memory. No 16 GB or physical Ada result is implied. See [CUDA results and limits](qwen4.md#preview-0130-fly5) for the six original inputs, live memory counters and a second CUDA allocation. The suite includes 18 unit, nine integration and one end-to-end test files.

### CLI latency

A native Codex executable ran with a fresh home directory, no credentials, disabled tools and a temporary provider pointed at the local Qwen4 Responses endpoint. The control used direct Chat Completions with thinking disabled. Run `node tests/hardware/cli-loopback.mjs` on a dedicated Windows machine with `ASCEND_TEST_NVFP4` set. This isolates the two request paths, including their different templates. It does not measure a hosted provider or an authenticated session.

| Same question, three runs | Input / output tokens | Median first model text | Median total |
|---|---:|---:|---:|
| Direct local API | 41 / 3 | 328 ms | 383 ms |
| Codex → local API | 5,489 / 3 | 955 ms | 1,006 ms |

All six answers were 79. A repeat using the checked-in harness while packaging was in progress produced 388 ms vs 1,195 ms medians, with 41 vs 5,486 input tokens. Prompt size may vary with the temporary directory and CLI version. Excludes initial model load. Each CLI turn starts a process. The first event can be session setup. Studio's signed-in text adapter waits for final validation and process exit before delivering text. That time can include generation and cleanup. Do not interpret the first model delta as the time a user sees the answer.

### Vision and speech

The test guide is [here](windows-desktop.md). An isolated Chrome canvas exercises OCR, tracking, two differently colored moving dots and a moving photo with a dog and bicycle. Click acceptance uses only the dog's region. Ambiguous, missing and resized targets must block execution. On a different white-dog photo, an earlier detector incorrectly reported a cat. After adding confidence checks, five small views yielded no object. Five enlarged views yielded a dog. Small objects and similar classes remain error-prone. This is a fixed-vocabulary detector.

A single synthesized Mandarin recording went through Windows speech recognition, including interim text, two commands and a stop phrase. The Chrome panel replayed the SAPI phrases into a local Qwen4 session with a fixture bridge. One listen operation produced two successive plans and two status requests. The stop phrase closed the panel without an approved click. Session tests cover correction during planning, invalidation of an approval and refusal of voice-only execution. No physical microphone, ambient noise or acoustic echo test was performed.

同一台 Windows 电脑完成显存压力、CUDA、视觉和离线语音测试。直连和 Codex 本地回环均使用已加载的 Qwen4。表格比较不同请求路径的总耗时，包含客户端附加的输入，不代表云端账号速度。小图可能识别错误或直接没有候选，点击前请核对标注。语音为合成音频，未测试真实麦克风。

## Windows 0.13.0-fly.4

The tests use local inference, loopback services and disposable workspaces. No inference account or cloud CLI was used. See the [desktop guide](windows-desktop.md) and [CUDA results](qwen4.md#preview-0130-fly4) for the setup.

- **Real application** · Local Qwen4-35B-A3B selected the six Windows Calculator buttons for 27 × 13. The screen reader returned 351. OCR located CE and the bridge invoked the single accessible button under it. The display returned to zero.
- **Pixels and motion** · An isolated Google Chrome window displayed a local canvas without an accessible START button. OCR located START. A moving dot was identified by color and shape, tracked during guidance and reacquired at execution. Page state confirmed the click. Adding a second target, removing the original or resizing it after planning blocked all three clicks. The old approvals could not be replayed.
- **Speech** · Windows synthesized “点击红点” into a memory stream. The same offline recognizer used by the helper produced interim text and a final phrase. Qwen4 used that phrase to select the dot. A physical microphone, acoustic echo cancellation, live interruptions and general visual reasoning are outside this result.
- **Build and UI** · Node 24 passed 16 unit files, 9 integration files, bilingual Electron tests and a clean source run of the Windows workflow commands. A separate installed Electron test verified the two mode switches and window preview. It approved a 38 × 24 plan once, read 912 on a WinForms test window and unloaded the model.
- **GPU** · An RTX 5060 Ti 8 GB ran both the complete NVFP4 model and two original GGUF shards. Reading CUDA image headers confirmed SM 89 and SM 120 code in both the native CUDA core and the GGML CUDA library. The GGUF test overrides only the device selection input. Physical Ada hardware, Apple hardware and live accounts still need separate validation.

**本轮验证**　Windows 系统计算器实测 27 × 13 显示 351，随后按画面定位 CE 并读回 0。Chrome 在本地画布实测识别、跟踪和点击。语音采用 Windows 本机合成音频送入离线识别器。测试没有接入真实麦克风或云端账号。RTX 40 系使用了路由测试和二进制检查，还没有在该系列真机上测速。

## Windows 0.13.0-fly.3

On Windows x64, Node 24 ran 15 unit files, nine integration files and the Electron UI suite. A separate source-only checkout compiled the .NET helper and reran the Windows checks. No model account, real cloud inference or third-party CLI login was used. The CLI tests use disposable processes. An isolated Google Chrome session exercised page navigation, cross-turn snapshots, a click, a second chat and reset against a loopback site.

- **Desktop** · [Setup and boundaries](windows-desktop.md). A local Qwen4-35B-A3B NVFP4 model selected six controls on a real WinForms fixture for 27 × 13. The second button moved after the first action. The display showed 351. The instruction specified only the goal. Two planning samples took 706 and 708 ms with the model loaded, excluding approval and execution. A second instruction generated a Chinese field edit and checkbox change. Guidance left the form intact and execution verified both values. The installed Electron preview handled a different Chinese request for 38 × 24, showed six steps before approval and read 912 back. Its model took 19.1 s to load and 1.3 s to unload in this sample. The tests use a disposable window with accessible controls. Physical microphone recognition, arbitrary canvas controls and pixel-only applications have not been verified.
- **Parallel development** · Qwen3.5 4B and 9B GGUF used the Vulkan worker with 8,192 tokens each. The order exercise started at zero passing tests. The models split billing and inventory, corrected the billing failure after verification, and merged with approval. All 12 cases passed, including four held out.
- **Windows CUDA** · The two-part Qwen4 UD-Q4_K_M GGUF plus a Q8_0 MTP draft decoded 135 and 138 tokens at 36.46 and 36.31 tokens/s on a B-tree explanation. The second launch reused both expert caches without rewriting them. See the [separate complete-pack results](qwen4.md#preview-0130-fly3) for DFlash2.
- **Review routing** · The Electron suite sent short Chinese and English review requests to two loopback models. Integration tests keep a review partial when only one actual responder remains after a switch. The local standby can execute eligible tasks even when the original roster contains only remote providers. A roster update preserves disabled memory settings. The file-picker regression uses a stub on Windows. macOS still requires a native run.
- **Restart** · A Qwen3.5 4B Vulkan run returned 79 and 92 across a full desktop restart, with 477 of 515 input tokens restored on the second turn. In an earlier 0.6B smoke run, the cache hit but the model answered 72 instead of 92. Check generated answers independently of the cache counters.
- **Approvals** · A plan has a single-use execution ticket. A changed MCP definition blocks dispatch after approval. A pending text-only Codex process emitting an unexpected tool-start event was stopped in a fixture. Switching remaining inference to a loaded local model revokes pending remote inference grants. It does not recall data, stop third-party effects already in progress or grant tools additional rights.

在测试窗口只说出计算目标，Qwen4 自行选择六步操作。两次本机规划分别为 706 和 708 毫秒，均不计模型加载、审批及执行时间。安装版通过新题 38 × 24，六步执行后读回 912。该次加载模型约 19.1 秒，卸载约 1.3 秒。中英文短句复核均调用了两个回环模型。切到本机后只剩一名实际参与者时，明确标成部分完成。4B 桌面重启后复用 477/515 个输入词元并答对追问。早期 0.6B 对照即使命中也把 92 答成了 72。

本版在 Windows x64 上完成本地模型操作测试窗口、纯本地双模型订单开发、Chrome 回环测试和离线客户端协议回归。订单系统由 4B 和 9B 分别修改文件，计费逻辑首次失败后经模型修复再合并，最终通过 12 项测试，其中 4 项未提供给模型。未使用任何推理账号。麦克风真实识别、云端计费、第三方客户端真实账号、任意应用兼容性和 Apple 硬件仍待验证。

## Native GPU tests

The Windows host had 32 GB of RAM, an Intel integrated GPU and an NVIDIA
GeForce RTX 5060 Ti with 8 GB of VRAM. Each native graph test used a 4,096
token context. The execution path, selected device and positive layer count
are assertions in the test.

| GGUF | Device · Vulkan | Offloaded layers | Reused tokens for three requests |
| --- | --- | ---: | --- |
| Qwen3-0.6B Q8_0 | Intel Graphics | 29 | 0 → 25 → 0 |
| Qwen3-0.6B Q8_0 | RTX 5060 Ti | 29 | 0 → 25 → 0 |
| Qwen3.5-4B Q4_K_M | RTX 5060 Ti | 33 | 0 → 25 → 0 |
| Qwen3.5-9B Q4_K_M | RTX 5060 Ti | 33 | 0 → 25 → 0 |
| Qwen4-35B-A3B UD-Q4_K_M, two shards | RTX 5060 Ti | 7 | 0 → 25 → 0 |

The same 26-token question ran twice in one session and once in another.
All returned the correct sum. The suite also checks streaming, cancellation
and a subsequent request. The 4B, 9B and 35B runs included function calls
and follow-up answers using the tool result. Partial placement uses CPU
memory as well as VRAM.

## Encrypted checkpoint test

Each row used six worker processes on the discrete GPU. The initial
401-token prompt saved a checkpoint. A restart restored 400 tokens. On a
third start, a **new question in the same chat** reused 400 of 438 input
tokens and returned 92 after the first answer of 79. Editing the original
question matched zero tokens and returned 78. The test then corrupted the
file, checked cold recomputation and confirmed 400 tokens restored on the
last restart. It removed the session cache.

| Model | Cold · 401 tokens | Repeat · 400 reused | Follow-up · 400 reused |
| --- | ---: | ---: | ---: |
| 4B | 265.2 ms | 55.5 ms | 187.0 ms |
| 9B | 567.2 ms | 113.4 ms | 305.0 ms |
| 35B | 10,003.8 ms | 483.0 ms | 4,303.1 ms |

These are individual worker prompt-processing times. Both cold and follow-up
runs include checkpoint production. An exact repeat skips the write.
They exclude application startup, model loading and parent-side disk reads.
They cannot predict total response time or sustained decode speed. The
multi-process test uses a disposable test key. The desktop check exercises
the OS key store. It closes Electron, reopens the saved chat with no
model loaded, reloads the same model and asks a new question. We repeated
that desktop flow with 4B, 9B and the two-part 35B. Of 515 prompt tokens,
477 came from disk and 38 required computation in each run. The test
then unloads the model and turns off reuse to verify removal.

## Streaming measurements

Run `node tests/hardware/throughput.mjs <model.gguf>` with the device
and runtime configured as in the [hardware checks](local-inference.md).
Use the same quantizations as in the native GPU table. The script checks
GPU placement, absence of prompt reuse, a complete stream, a natural stop
and basic content. It prints JSON with the reply and separate load times.
The question asks for a B-tree explanation and an example. Input was 33
tokens in an 8,192-token context, temperature 0, maximum output 384 tokens.

| Device · Vulkan | Model | GPU layers | Output tokens per run | Decode tok/s, all runs | Median tok/s | Median first text | Median total |
| --- | --- | ---: | ---: | --- | ---: | ---: | ---: |
| RTX 5060 Ti | 4B | 33 | 124 | 108.03 / 108.26 / 108.35 | 108.26 | 69 ms | 1,210 ms |
| RTX 5060 Ti | 9B | 33 | 163 | 15.94 / 15.47 / 17.01 | 15.94 | 136 ms | 10,362 ms |
| RTX 5060 Ti | 35B | 7 | 126 | 7.28 / 7.38 / 8.54 | 7.38 | 3,733 ms | 21,042 ms |
| Intel Graphics | 4B | 33 | 124 | 6.33 / 6.59 / 6.61 | 6.59 | 791 ms | 19,586 ms |

The first two requests used separate worker starts. The last reused the
second worker. Decode speed comes from the worker. First text and total
time start at the client request and exclude model loading. With only
three samples these numbers describe one configuration. In particular,
the 35B setup uses host memory and can have a long first-token delay.

## Other checks

- The separate Windows CUDA runtime loaded the two-part Qwen4 GGUF with its
  Q8_0 MTP draft. The two starts accepted 76/201 and 69/174 draft tokens
  and reused the expert files. CUDA features are tested separately from the
  native Vulkan and Metal builds.
- Run `npm test` and `npm run test:e2e` for schema enforcement, network
  restrictions, transfer approvals, CLI fixtures, stream recovery, cache
  accounting and the bilingual desktop workflow.
- `node tests/hardware/agent.mjs <primary.gguf> <helper.gguf>` checks two
  real local models and a browser task. Set `ASCEND_DEVICE` and
  `ASCEND_HELPER_DEVICE` to the intended GPUs. The test uses disposable
  data, an installed browser and a loopback order page.
- `node tests/hardware/develop.mjs <primary.gguf> <helper.gguf>` starts
  with two broken order modules and tests automatic planning and repair.
  On the Windows host, 9B on the discrete GPU and 4B on integrated graphics
  worked concurrently. A failed billing assertion prompted a correction.
  All 12 checks, including four held-out cases, passed before and after merge.
- `node tests/hardware/conflict.mjs <primary.gguf> <helper.gguf>` forces
  two independent edits of one line. Both changes survived a model-assisted
  merge and four checks on the written files. The development tests run
  generated JavaScript in disposable directories. Use a trusted test machine.
- `node tests/hardware/github.mjs` checks a Markdown self-link with a Chrome
  preference, rejection before launch, and real public GitHub requests from
  an isolated Studio profile. It reads PR #5 by default. Set `ASCEND_TEST_PR`
  to select another PR in this repository. Its checks depend on network
  availability.
- Metal has platform tests and a simulated child process that exercises the local HTTP API, cancellation and unload. An Apple Silicon build, GPU inference,
  app signing and packaged macOS acceptance remain unverified. Paid remote
  generation and private GitHub account access were not tested live. Client
  version checks do not establish quota or model availability.

## 中文摘要

本轮同题测试中，Qwen3.5 4B、9B 在普通三题上的 CUDA 端到端吞吐分别为 112.53 和 70.48 tok/s，代码与库存转换为 404.58 和 263.75，批量账单替换为 491.11 和 307.16，变长改写为 360.84 和 241.39。四组数据都包含预填充和 HTTP 收发，不含模型加载。对照使用相同版本的原生服务，逐条核对输入和输出。批量替换具有高度重复结构，不能据此估计普通问答、随机采样、工具调用或其他机器的性能。

本轮在 Windows x64 上验证源码候选版。表中列出物理 GPU、实际卸载到显卡的层数和会话隔离结果。
Qwen4 以分片 GGUF 直接运行，7 层放入独显，其他部分仍使用主机内存。4B、9B 和 35B 均验证了
真实工具调用与结果回填。第二张表每行使用 6 个独立进程，覆盖首次保存、同题重启、原对话追问、
修改首轮内容后失效、损坏重建与再次命中。三个模型的桌面测试均完全退出后重开对话，显式加载模型再提新问题，
515 个输入 token 中从 SSD 复用 477 个，计算 38 个。耗时为单次工作进程内的提示处理时间，不包含桌面启动、加载模型和父进程读盘。
长回答表另用同一题测三轮，输入 33 个 token，上下文 8,192，输出上限 384，均自然结束。首段与总耗时从发出请求算起，不含加载。
9B 独显和 4B 核显还完成了订单计费与库存的并行改码、失败修复和合并前后 12 项验证。
同一行冲突另测，合并后 4 项通过。模拟 Metal 进程覆盖接口联调。CUDA 的 MTP 与专家缓存另行验证。Apple 芯片真机签名、推理和安装包验收，以及付费云端推理、
私有仓库账号实测仍未完成。
