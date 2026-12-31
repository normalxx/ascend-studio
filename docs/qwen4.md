# Qwen4 on Windows / Windows 本地部署

The [Vulkan and Metal worker](local-inference.md) reads the main GGUF shards directly. The NVFP4 conversion, MTP and DFlash2 instructions below apply to the specialized CUDA runtime. GPU-specific results are listed in [verification](verification.md).

[Vulkan 和 Metal 模块](local-inference.md)直接读取 GGUF 主模型分片。下文的 NVFP4 转换、MTP 和 DFlash2 需要专用 CUDA 组件，各平台状态见[验证记录](verification.md)。

**Graph CUDA experiment.** A compatible two-shard GGUF can also use its
[embedded head](local-inference.md#qwen4-built-in-draft-on-the-graph-worker).
It is off by default. This mode is independent of the external draft below.

通用 CUDA 可以直接试用原始 GGUF 分片中的草稿层，默认关闭。下文的独立草稿、
转换缓存和 DFlash2 仍走各自的专用运行时。详见[同条件实测](gguf-verification.md)。

## Choose a download / 选择下载

| Qwen4-35B-A3B | Files | Download | Use |
| --- | ---: | ---: | --- |
| NVFP4 · DFlash2 | 1 | 34.38 GB | Complete model / 完整模型 |
| UD-Q4_K_M | 2 | 35.18 GB | Main model / 主模型 |
| Q8_0 | 2 | 59.99 GB | Larger main model / 较大规格 |
| MTP Q8_0 | 1 | 2.01 GB | Optional draft / 可选草稿 |

The [catalog](../src/models/catalog.mjs) pins a revision of
[Unsloth's Qwen4 GGUF repository](https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF)
and verifies each part against the same SHA-256 on both download sources. Select
Hugging Face or hf-mirror.com before starting. The selected service can redirect to a shared CDN, including
`cas-bridge.xethub.hf.co`. Studio rejects redirects between the two source sites
and destinations outside its CDN list. It verifies each file from disk before
import and allows only one writer per download folder on this machine. Review the upstream model license before use.

Studio keeps partial downloads in `.part` files. To resume, select the same folder.
Existing complete files are verified before import. When contents conflict, choose
another folder. Removing a model from the library leaves the files on disk.

模型清单固定上游版本及每个分片的 SHA-256。可在开始前选择 Hugging Face 或
hf-mirror.com。下载源可能跳转到共享 CDN（含 `cas-bridge.xethub.hf.co`）。
下载器拒绝两个主站互跳及清单外的目标，单个模型目录同一时间只允许一个进程写入。
请先确认模型许可。下载中断后，选择相同目录
继续。已有完整文件会重新校验，冲突时请更换目录。从列表移出模型会保留磁盘上的文件。

## CUDA selection in Auto / 自动选择 CUDA 路径

On Windows, Studio checks the compute capability reported by the driver. The bundled CUDA GGUF host contains SM 8.9 and SM 12.0 kernels. GeForce RTX 40 (Ada, 8.9) reads the original Qwen4-35B-A3B GGUF shards with the native Strata-derived engine. It skips NVFP4 conversion, the expert cache and the converted MTP head. Keep both shards in one folder. You only need to import one. On GeForce RTX 50 (Blackwell, 12.0), the complete NVFP4 pack supports DFlash2. This is distinct from loading a GGUF with an optional MTP head.

| Desktop GPU | VRAM | CUDA path for Qwen4-35B | Residency policy |
| --- | --- | --- | --- |
| [RTX 4060 family](https://www.nvidia.com/en-us/geforce/graphics-cards/40-series/rtx-4060-4060ti/) | 8 GB, also 16 GB on Ti | Ada · original GGUF | Native allocation, no NVFP4 or converted MTP |
| [RTX 5060 family](https://www.nvidia.com/en-us/geforce/graphics-cards/50-series/rtx-5060-family/) | 8 GB, also 16 GB on Ti | Blackwell · NVFP4 pack or GGUF | Free VRAM, requested context and native allocation |

The 16 GB configurations have selection tests only. More VRAM can hold more experts, but does not add hardware FP4 instructions. Studio samples the primary GPU at load time. It caps the requested context using available memory and an estimate of the model's working set. Reload to reclaim context after freeing other GPU allocations. For the full Qwen4 pack, short contexts can use segmented expert resizing between turns. Longer contexts use elastic INT8 KV and trade expert slots for KV as the sequence grows. The two modes are mutually exclusive. Direct GGUF uses the native placement planner. Discrete Vulkan uses its own adapter budget.

4060 Ti 与 5060 Ti 都有 8 GB 和 16 GB 两种规格。显存影响专家驻留空间，架构决定能否走硬件 FP4。加载时按当前空闲显存估算上下文上限，释放显存后重新加载可恢复更长窗口。完整包按预算选择短上下文的分段专家调整或长上下文的弹性 KV。GGUF 直读由原生服务调度，Vulkan 使用所选设备的显存。16 GB 两种配置均只做了选路回归，未在实卡上测速。

If Auto encounters a complete pack on an incompatible device, it can switch to a single registered compatible GGUF. With no match or more than one match, choose a main GGUF explicitly. The pack cannot be converted back to GGUF. Other known unsupported CUDA architectures use an available Vulkan backend in Auto. If device capability is unknown, Studio can try the GGUF route without FP4. Selecting CUDA explicitly never silently changes an NVFP4 pack into a different model.

Windows 版根据驱动返回的计算能力选择后端。RTX 40 系为 Ada，建议下载两片 UD-Q4_K_M，放在同一目录，导入其中一片即可。原生引擎直接读取 GGUF，不转 NVFP4，不使用转换后的专家缓存或 MTP。RTX 50 系可以另外下载完整的 NVFP4 模型使用 DFlash2。

自动模式下，若当前显卡不能运行完整包，且只登记了一个匹配的主模型，Studio 会切换到该 GGUF。没有匹配项或存在多个候选时，请手动选定。只有完整包无法还原出 GGUF。已识别的其他不兼容 CUDA 架构可在自动模式下尝试 Vulkan。

## DFlash2 on CUDA / CUDA 高速模式

Choose **NVFP4 · DFlash2** in Models & API, then start the model with Auto or CUDA.
The [complete model](https://huggingface.co/jesdga/Qwen4-35B-A3B-Basalt/tree/e986e975935d96b01f491dd9f9bf4ca9dce112d5)
downloads to `Qwen4-35B-A3B-NVFP4.ascend`. Studio verifies the pinned SHA-256
before publishing it. The original bytes contain the calibrated experts,
INT8 projections, tokenizer and five-layer DFlash2 draft. Existing compatible
v2 models can also be imported directly. Import checks the section layout and
metadata. Only use files from a trusted source.

The Windows installer includes the worker. For a source checkout, install the matching Windows x64 CUDA worker as
`runtime/ascend/cuda/qwen4/ascend-qwen4.exe` with its matching CUDA libraries
beside it. The tested build uses CUDA 13, cuBLAS and cuBLASLt on a Blackwell
RTX 5060 Ti 8 GB with 32 GB RAM. It is a separate dependency. The worker must
support the line protocol in [qwen4-worker.mjs](../src/models/qwen4-worker.mjs),
including text input with literal byte ranges, token input, cancellation,
readiness and generation counters. The GGUF server has a different protocol.

Startup uses one session, a default context of 66,661 tokens, INT8 KV,
an eight-token DFlash2 window, automatic prefill chunking and an automatic
expert budget. Experts are backed by resident host RAM. The GPU tier adjusts
to routing and KV growth. Startup checks the actual session, INT8 KV, NVFP4,
draft window, GPU slots and host residency. A failed check stops the launch.
This mode supports text, streaming and function tools. It disables prompt
and conversation caches and does not persist KV across restarts.

在「模型与 API」中下载 **NVFP4 · DFlash2**，使用自动或 CUDA 启动。
下载后保存为完整的 `Qwen4-35B-A3B-NVFP4.ascend`，校验通过后自动导入。
已有完整模型也可以直接导入。Windows 安装包已内置运行时。从源码运行时需要自行准备上述组件。
此模式默认使用 66,661 上下文、INT8 KV、8 词元草稿窗口和自动预填充分块。
专家常驻主机内存，显存驻留数量按可用空间和路由动态调整，长上下文会占用部分显存。
支持文本对话、流式输出和函数工具。关闭提示词及会话缓存，重启后不复用 KV。

The GGUF path remains independent. Its `experts.ascend` holds only converted
experts. It cannot supply the DFlash2 draft or replace a full model.
The optional MTP draft applies only to GGUF. Renaming a GGUF or an expert
cache cannot enable the fast path.

GGUF 仍可直接加载并复用 `experts.ascend`。这个文件只保存转换后的专家，
不含 DFlash2 草稿和完整模型。MTP 用于 GGUF 模式。仅修改文件后缀无法切换推理路径。

## GGUF hardware and cache / GGUF 硬件与缓存

The 8K estimate is a guide. A Windows system with 32 GB RAM and an 8 GB RTX 5060 Ti
has run the two-part UD-Q4_K_M with the matching CUDA runtime. Q8_0 is a larger
alternative with a conservative 64 GB system memory recommendation. Its speed has
not been validated here. Background applications, longer contexts and parallel
models change the available memory. Missing GPU information is shown as unknown.

Keep the original GGUF. On supported CUDA hardware, Ascend Core can convert the
routed experts at load time. The matching cache build creates `experts.ascend`
under the Studio data directory in `cache/qwen4-nvfp4/`. Reserve at least 17 GiB
per main model. Source identity and expert layout determine reuse. The runtime
may choose a different path when conversion is unavailable. This cache contains
expert weights only. It is separate from the chat history and KV cache.

Use **Import MTP** for a standalone Qwen4 draft or download it in the catalog.
When the compatible converter and GPU are detected, the draft is enabled on the
next load of Qwen4 GGUF. Disable MTP and reload for a baseline. Conversion requires
an NTFS data volume with about 2 GiB of temporary space. Under `cache/qwen4-mtp/`,
the draft has separate dense tensors and a 432 MiB NVFP4 expert payload.
`experts.bin` is the native draft reader's hard link to `experts.ascend`.
The two names refer to one allocation. No additional model container is required.
Verify actual speculative decoding using the server's draft counters.

当前按 8K 上下文估算。UD-Q4_K_M 在 32 GB 内存、RTX 5060 Ti 8 GB 和配套 CUDA
运行时上通过了本地验证。Q8_0 主模型的 64 GB 内存建议为保守估算，尚未实测速度。
长上下文、后台程序和并行加载都会改变占用。

请保留原始 GGUF。支持的 CUDA 运行时可在加载时转换路由专家。主模型缓存位于数据目录
`cache/qwen4-nvfp4/`，每份建议额外预留 17 GiB。引擎按源文件身份和专家布局校验复用。
`experts.ascend` 只包含专家权重，聊天记录和 KV 缓存另行管理。

可以下载或导入独立 MTP。检测到支持的显卡及转换组件后，下次加载 Qwen4 GGUF 主模型时启用。
关闭 MTP 后重新加载即可对照。转换时请在 NTFS 数据盘预留约 2 GiB。草稿模型缓存在
`cache/qwen4-mtp/` 下，稠密权重独立保存，256 个专家转换为约 432 MiB 的 NVFP4 数据。
`experts.bin` 与 `experts.ascend` 为同一份数据的两个硬链接。速度取决于任务和草稿接受率。

## Runtime maintainers / 运行时维护者

This repository contains Studio and integration code. Model weights, GPU libraries
and the separately distributed native runtime sources are not bundled. Building
Studio alone enables API mode and downloads. Local inference requires a matching
Ascend Core installation. MTP here targets the Windows CUDA Qwen4 35B adapter.

1. Run `python scripts/prepare-ascend-cache.py <native-source> <separate-overlay>`
   on the matching generated Qwen4 runtime tree. Compile its expert reader from
   the overlay and put the overlay include directory before native includes when
   compiling the generator. Relink the Qwen4 libraries into Core. The script
   stops on an unknown layout and leaves the original checkout unchanged.
2. Configure [the converter](../src/platform/windows/CMakeLists.txt) with
   `ASCEND_CORE_ADAPTER`, `GGML_INCLUDE_DIR` and `GGML_BASE_LIB` from the same
   Core build. With MSVC x64, build `ascend-mtp` in Release and place it beside
   the CUDA engine library in `runtime/ascend/cuda/engines/ascend/`.
3. Test with an empty Studio data folder and again after a full process restart.
   Confirm the main cache is reused, verify draft metadata and check the
   accepted token counter on real text. Test disabled MTP as a separate control.

仓库提供 Studio、通用 Vulkan 和 Metal 推理模块源码。权重、显卡驱动和单独分发的专用运行时需另行准备。
仅运行本仓库即可使用 API 与下载功能。直接推理需要配套的 Ascend Core。
本次 MTP 适配范围为 Windows CUDA 上的 Qwen4 35B。

## Optional hardware test / 可选硬件测试

Set `ASCEND_TEST_QWEN4` to the first main shard, `ASCEND_TEST_MTP` to the
standalone MTP GGUF and `ASCEND_TEST_CACHE` to a dedicated writable test folder.
Run `npm run test:qwen4` on an idle supported GPU. The test starts two successive
server processes, requires accepted draft tokens and checks cache file identity
and timestamps. Keep the test cache for subsequent runs.

指定主模型第一片、独立 MTP 和专用可写测试目录后，在显卡空闲时运行硬件测试。
测试启动两次独立服务，检查实际接受的草稿词元及缓存文件是否被重写。测试目录会保留。

## DFlash2 parity test / 高速模式复测

Set `ASCEND_TEST_NVFP4` to the complete model, `ASCEND_TEST_CACHE` to a
dedicated writable folder and `ASCEND_TEST_BENCH` to the external benchmark
directory containing `conv.ids`, `prefill.ids`, `struct.ids` and `prose.ids`.
Run `npm run test:dflash2` on an idle GPU. The harness checks the six original
prompt hashes, runs them in sequence in one fresh Studio worker and writes
`results.json`. The 16K and 64K rows use prompt tokens per second. The other
four use generated tokens per second. Both exclude loading and UI time.
The structured task checks 7,230 tokens and every field in 200 records.
Compare initial expert slots and output hashes before interpreting differences
in sampled text. For strict comparison, set `ASCEND_TEST_REFERENCE` to an
external folder of six matching output token arrays in JSON format
(`conv.ids`, `pp16.ids`, `pp64.ids`, `struct.ids`, `prose.ids`, `zh.ids`).

用完整权重、原题目录和独立测试目录设置上述环境变量，在 GPU 空闲时运行
`npm run test:dflash2`。测试按固定顺序核对六组原始输入并记录输出哈希、
草稿接受数、初始驻留槽数与推理计时。可指定原始输出目录逐个核对生成的词元。
预填充统计输入速度，生成题统计解码速度，均不计模型启动和界面耗时。

### Preview 0.13.0-fly.5

Windows x64, RTX 5060 Ti (8 GB), 32 GB system RAM, Qwen4-35B-A3B NVFP4, INT8 KV, DFlash2 window 8 and 66,661 context. Both runs use the same six input token arrays. Prompt caches off. Sampled tasks use temperature 0.6, top-p 0.95, top-k 20 and seed 121. Prefill and ordered JSON use greedy sampling. Rates exclude model load and UI time. Each column is one run on the same desktop. The long-context scheduler now applies up to 64 replacements every two decode windows.

| Task | Input tokens | Output tokens .4 / .5 | .4 tok/s | .5 tok/s | Earlier target |
|---|---:|---:|---:|---:|---:|
| Conversation | 38 | 784 / 1,025 | 101.87 | 94.19 | 110.54 |
| 16K prefill | 16,676 | 32 / 32 | 7,592.77 | 7,751.23 | 7,760.97 |
| 64K prefill | 66,617 | 1 / 1 | 8,481.60 | 8,528.18 | 8,746.75 |
| Ordered JSON | 98 | 7,230 / 7,230 | 236.33 | 239.06 | 254.56 |
| English | 19 | 1,200 / 890 | 102.94 | 106.91 | 107.19 |
| Chinese | 47 | 595 / 525 | 77.08 | 78.00 | 82.55 |

For both prefill rows and ordered JSON, output hashes match the earlier reference. The JSON validation checked all 200 records. The .4 English answer reached its limit. Sampled outputs differ across runs. The table does not establish a speedup on arbitrary tasks. Conversation was slower and all six results remain below the earlier target.

On the long run the native worker grew KV to 66,664 physical cells (including alignment), reducing 1,846 expert slots to 1,407. It returned to 1,818 slots by the end. A separate real CUDA allocation left 5,000 MiB free at startup. The worker reduced the requested 66,661 ceiling to 38,912 and served a short arithmetic query with 709 slots. We did not fill that entire reduced context. A separate 8,192-token test forced an increased reserve between requests. Slots fell from 1,829 to 1,668, then automatically returned to 1,829 without relaunch. Run `node tests/hardware/elastic.mjs 8192` with the same runtime and NVFP4 environment variables.

本轮对照使用同一台机器和六组原始输入，每种设置各跑一次。预填行按输入速度计算，其他行按生成速度计算。两项预填和结构化题的输出哈希与历史记录一致，抽样题输出长度和内容有变化。对话变慢，六项均未超过历史目标。显存压力测试使用真实 CUDA 分配，验证了启动时缩短上下文、短请求成功和进程内专家槽位回收恢复，未在受压状态下填满缩短后的窗口。

### Preview 0.13.0-fly.4

Qwen4-35B-A3B, complete NVFP4 model, Windows x64, RTX 5060 Ti 8 GB, 32 GB RAM. All four trials used a 66,661-token context, INT8 KV, DFlash2 window 8, automatic prefill and expert sizing. Both caches were disabled. The six input hashes were checked. The 200 ordered JSON records and all 7,230 output token IDs matched the reference. Conversation and prose used the same seed 121, temperature 0.6, top-p 0.95 and top-k 20. Their output lengths and token sequences can vary.

- A used the previous preview's desktop policy, reserving 256 MiB with 1,717 expert slots.
- B reduced the reserve to 192 MiB. C combined that change with a 64-expert adaptive replacement budget. D restored the 256 MiB reserve while keeping the budget at 64. B, C and D each selected 1,723 slots.
- In .4, D applied only to eligible 8 GiB desktop profiles. It retained the larger memory margin and improved the fixed JSON run. Conversation, Chinese and 64K prefill were slower than A. This is a single sample per setting, with other desktop allocations present.

Rates in tokens/s measure engine prefill for 16K and 64K and decode for the other cases. They exclude load time, speech, approvals and interaction. Historical values are from a separate reference session.

| Task | Input | Output A/B/C/D | A | B | C | D (release) | Historical | D vs A | D vs historical |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Conversation | 38 | 1082/832/1005/1005 | 94.01 | 92.18 | 93.11 | 93.21 | 110.54 | -0.8% | -15.7% |
| 16K prefill | 16676 | 32/32/32/32 | 7323.35 | 7764.22 | 7535.81 | 7660.79 | 7760.97 | +4.6% | -1.3% |
| 64K prefill | 66617 | 1/1/1/1 | 8351.45 | 8304.70 | 8284.77 | 8263.60 | 8746.75 | -1.1% | -5.5% |
| Ordered JSON | 98 | 7230/7230/7230/7230 | 220.91 | 224.55 | 228.98 | 229.01 | 254.56 | +3.7% | -10.0% |
| English prose | 19 | 931/863/1028/1028 | 99.77 | 98.71 | 104.56 | 104.52 | 107.19 | +4.8% | -2.5% |
| Chinese | 47 | 574/487/684/684 | 77.13 | 77.00 | 75.46 | 75.19 | 82.55 | -2.5% | -8.9% |

同一台机器、同一组原题分别测试四种配置。发布版 D 保留 256 MiB 显存预留，设定每轮最多换入 64 个专家，仅用于符合条件的 8 GiB 桌面卡。结构化结果完整一致，本次速度提高 3.7%。长上下文预填和生成分别计时。中文、对话和 64K 预填低于 A，全部六项仍低于历史对照。每种设置各跑一次，不代表常态性能。

**Direct GGUF test.** The release CUDA libraries ran the two original UD-Q4_K_M shards on a 5060 Ti. A test override presented capability 8.9 to the Studio selector only. The native server read the actual device. With an 8,192-token context, a B-tree question used 44 prompt and 147 output tokens at 33.79 decode tokens/s. No converted cache or draft was used. The workload differs from the NVFP4 comparison. This is not an Ada measurement. Run `node tests/hardware/direct-gguf.mjs` with `ASCEND_TEST_QWEN4` pointing at either main shard and `ASCEND_RUNTIME_ROOT` pointing at the runtime.

**Memory budgets.** Device selection tests cover 4, 6, 8, 10, 12, 16, 24 and 32 GiB, including partial offload, an exhausted device and disagreement between CUDA and Vulkan adapters. With 32 GiB RAM, enough disk and one GiB of VRAM in use, the 4 and 6 GiB fixtures prefer Qwen3.5-4B. On 8 GiB and up, the tested Ada fixtures prefer Qwen4 UD-Q4_K_M and the Blackwell fixtures prefer the complete pack. Availability, installed backends, disk and host RAM affect the recommendation. Automatic selection never adds up the capacities of different cards.

The catalog uses the Vulkan planner's 8K estimate for dense GGUFs. The actual loader checks free space and context again. Run `node tests/hardware/graph-budget.mjs <4B-Q4-GGUF>` with a Vulkan runtime. On one physical 5060 Ti, lowering the reported free budget from 7,123 to 3,072 MiB changed real GPU placement from 33 to 28 layers at 8K. Both runs answered 31 + 48 correctly. Only the input to the planner was capped. The test does not constrain the driver or certify a physical 4 GB card.

**不同显存的适配**　架构决定推理路径，空闲显存与上下文影响实际分配。原生 CUDA 保留自动专家预算。小显存机器可优先选择 4B，Vulkan 按可用空间分配模型层。本轮在同一块 8 GB 卡上改变规划器预算，实际加载了 28 层和 33 层。双分片 Qwen4 GGUF 直读也在这台机器验证，不能用该速度预测 4060 Ti。

### Preview 0.13.0-fly.3

The two desktop runs used the release worker with an 8 GB RTX 5060 Ti, 32 GB RAM, a 66,661-token context, INT8 KV, automatic prefill and expert replacement, and DFlash2 with an eight-token window. The complete NVFP4 model and the six input token hashes were unchanged. All runs disable prompt and conversation caches. Structured output used greedy decoding and passed the 200-item ordered JSON and 7,230-token hash checks. Sampled prompts used seed 121, temperature 0.6, top-p 0.95 and top-k 20. Their output lengths and hashes can differ. The second desktop conversation hit the 1,200-token cap.

The control used the original launch flags with the model default of 700 MiB reserved and selected 1,503 expert slots. When an 8 GB desktop card already has substantial graphics allocations and enough free space, Studio now adjusts the reserve down to a minimum of 256 MiB. The two runs selected 1,773 and 1,772 slots. Unknown devices, low free memory and other card sizes keep the runtime default. This tuning changes available memory and is reported separately from the original settings.

Rates are engine tokens per second, measured during prefill for the two long prompts and decode elsewhere. Output counts are control / A / B. The last column compares the mean of A and B to the historical target. The reported runs include normal desktop activity. Deployment, loading, tool execution and queue time are excluded.

| Workload | Input | Output | Target | Control | Desktop A | Desktop B | Change |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Conversation | 38 | 960 / 1014 / 1200 | 110.54 | 90.54 | 94.29 | 95.46 | -14.2% |
| 16K prefill | 16676 | 32 / 32 / 32 | 7,760.97 | 7,421.45 | 7,621.22 | 7,651.65 | -1.6% |
| 64K prefill | 66617 | 1 / 1 / 1 | 8,746.75 | 6,978.74 | 8,373.81 | 8,376.86 | -4.2% |
| Structured JSON | 98 | 7230 / 7230 / 7230 | 254.56 | 204.26 | 234.05 | 236.58 | -7.6% |
| English prose | 19 | 1123 / 762 / 958 | 107.19 | 96.02 | 100.63 | 100.06 | -6.4% |
| Chinese | 47 | 896 / 622 / 545 | 82.55 | 75.86 | 77.03 | 74.62 | -8.1% |

本次对照使用相同模型和六组输入。原参数使用默认 700 MiB 预留，两个桌面优化样本将预留调为 256 MiB，仍由引擎自行分配专家。输出列按原参数、优化 A、优化 B 排列。第二次对话达到 1,200 个输出词元的测试上限。结构化结果通过 200 条记录及完整词元摘要检查。采样文本与历史测试长度有差别，速度仍低于历史目标。

### Earlier Windows reference run / 历史对照数据

Qwen4-35B-A3B NVFP4 on RTX 5060 Ti 8 GB, Core Ultra 7 251HX and 32 GB RAM.
Studio used the same worker build and model bytes as the native reference.
An idle graphics allocation reproduced the reference desktop's memory use
(438 MiB). The engine automatically selected 1,898 slots in both runs.
No slot count was forced. One run imported the existing model, the other
used the verified `.ascend` download. All six input and output token hashes
matched the reference retest. Values are tokens per second.

| Workload | Input → output | Reference | Run 1 | Run 2 | Mean | Change |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 16K prefill | 16,676 → 32 | 7,760.97 | 7,785.97 | 7,764.95 | 7,775.46 | +0.19% |
| 64K prefill | 66,617 → 1 | 8,746.75 | 8,817.14 | 8,788.29 | 8,802.71 | +0.64% |
| Conversation | 38 → 1,168 | 110.54 | 109.12 | 110.22 | 109.67 | −0.78% |
| Structured JSON | 98 → 7,230 | 254.56 | 247.84 | 247.42 | 247.63 | −2.72% |
| Essay | 19 → 1,058 | 107.19 | 105.97 | 106.35 | 106.16 | −0.96% |
| Chinese | 47 → 740 | 82.55 | 81.33 | 81.68 | 81.50 | −1.27% |

With less desktop VRAM in use, the same command selected 1,919 slots.
Two runs averaged 7,759.89 and 8,809.51 for prefill and 105.64, 256.91,
105.59 and 80.16 for the four decode tasks. The sampled answers had different
lengths. These measurements apply only to the complete model and tested
runtime. They do not predict GGUF performance or end-to-end agent latency.

两轮都用少量空闲图形内存模拟原测试的桌面占用，保持引擎参数不变，自动得到
1,898 个驻留槽。六项输入、输出词元哈希与原始复测记录一致。JSON 的 200 条记录
逐字段通过，专家命中率为 82.2%。桌面占用较少时，自动分配到 1,919 个槽，
开放题的输出长度随之改变。表中为完整 NVFP4 模型的引擎速度，GGUF 和端到端
智能体响应速度需单独测试。
