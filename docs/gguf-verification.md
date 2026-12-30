# Local inference checks with llama.cpp 1.2.0

These are single-user results on Windows x64, Core Ultra 7 251HX, 32 GiB
RAM and an RTX 5060 Ti with 8 GiB. The main comparisons use CUDA, SM 120,
MSVC Release and the same GGUF in both programs. An independent stock
server was built with no source modifications.

- [Source](https://github.com/ggml-org/llama.cpp/tree/7b923e60af99239b876f33c192b736623ab573cf) archive SHA-256
  `f9de435f3b356d0be32198a3db551c100dcf2f6a4c85afb9c0f69a986a422fc0`.
- Reference server SHA-256
  `404e2a37027ffb98b2beec5713d9949b930cfc119320ee979678fbec8d42ff79`.
- Studio worker used here SHA-256
  `0e853d53edef111f5af6ca77ce13bf9dacb275af09be35048f9b1f4510562f84`.

### Matched generation

Set `ASCEND_STOCK_SERVER` to the stock llama-server executable. Run
`node tests/hardware/compare.mjs <model.gguf>` with the flag in each row.
Every mode runs twice, in forward and reverse order. Each load has an
untimed warm-up. Context 8,192, single sequence, temperature 0, batch
512, microbatch 256, nine CPU threads, prompt cache off, no prior chat
history. We require equal serialized prompts, tokenized input lengths,
UTF-8 answer hashes and GPU layer counts. Text transformation cases also
check task-specific answers. The script allows a one-token difference in
the native counters for the end marker. Rates use the same visible output
count for all three modes and divide by the sum of HTTP streaming times.
This includes prefill and excludes loading. All results below are in token/s.

The ordinary workload covers database explanation, Chinese test design
and a small JavaScript function. Its two references are device and host
sampling. For the other rows the second reference switches to device
sampling plus ngram-simple (N=4, M=8, one hit). Studio uses a verified
continuation window of eight. It only emits tokens selected by the target.

| Qwen3.5 Q4_K_M | Flag | Input→output per prompt | Stock device | Stock host or ngram | Studio |
| --- | --- | --- | ---: | ---: | ---: |
| 4B | none | 33→124, 31→112, 34→204 | 118.54 | 112.29 | 117.90 |
| 9B | none | 33→158, 31→80, 34→147 | 72.84 | 70.23 | 73.02 |
| 4B | `--revisions` | 405→368, 186→141 | 116.23 | 185.72 | 443.55 |
| 9B | `--revisions` | 405→368, 186→141 | 71.66 | 137.77 | 291.61 |
| 4B | `--records` | 639→588 | 116.67 | 173.94 | 599.97 |
| 9B | `--records` | 639→588 | 71.86 | 130.79 | 390.18 |
| 4B | `--holdout` | 413→372, 303→256 | 116.63 | 184.79 | 496.43 |
| 9B | `--holdout` | 413→372, 303→256 | 71.78 | 139.36 | 324.57 |

On these short general prompts the rates are close. A fast result on
repetitive records does not predict the speed of writing new code.

### Wider verified edits and direct scalar replay

We repeated the matched streaming test above with the multi-architecture
CUDA worker SHA-256
`4ccc180f3aecb5ed98ac012d3bc1f8b884280e721a6e16dfdc0673b5a997bac7`.
Context, prompt and output lengths, matching rules, and timing boundaries
are unchanged. This time both sides can propose **32** tokens. Set
`ASCEND_COMPARE_DEPTH=32` for stock ngram-simple. Use
`ASCEND_GRAPH_LOOKAHEAD=auto` for Studio. Each row includes forward and
reverse runs. The rotation column selects the first mode with
`ASCEND_COMPARE_ROTATION`. Ordinary rows compare host sampling and device
sampling without stock speculation. Other rows compare device sampling
with and without stock ngram-simple. All answers matched in these runs.

| Dense model | Case | Rotation | Stock device | Stock host or ngram | Studio |
| --- | --- | ---: | ---: | ---: | ---: |
| 4B | ordinary | 2 | 119.26 | 112.23 | 119.02 |
| 4B | ordinary | 1 | 118.39 | 112.16 | 119.10 |
| 9B | ordinary | 0 | 72.62 | 70.23 | 73.59 |
| 9B | ordinary | 2 | 72.71 | 70.29 | 73.56 |
| 4B | revisions | 0 | 116.25 | 297.27 | 551.23 |
| 9B | revisions | 1 | 71.65 | 215.05 | 376.47 |
| 4B | records | 2 | 116.88 | 228.42 | 824.43 |
| 9B | records | 1 | 71.84 | 170.79 | 564.04 |
| 4B | holdout | 0 | 116.75 | 219.02 | 630.67 |
| 9B | holdout | 2 | 71.77 | 163.18 | 428.56 |

Most of the advantage appears when output overlaps strongly with the
input. In a width-only A/B run (`--span-pair` with
`ASCEND_GRAPH_LOOKAHEAD=32` and the copy path), 4B revisions improved
from 445.26 to 556.52 and 9B from 292.37 to 374.97. Ordinary work fell
slightly from 117.87 to 116.68 and 72.99 to 72.56. In a separate
`--replay-pair` on the worker above, direct scalar state reads recovered
ordinary throughput from 116.80 to 119.18 and 72.57 to 73.60. The stock
device sampler remains competitive on ordinary generation. First content
also often arrived earlier on stock, for example 68 ms vs 75 ms median
for 4B revisions. These rates include prefill and should not be used as
unconditional decode rates.

### Partially offloaded mixture of experts

Use `--moe`, `ASCEND_GRAPH_EXPERT_MIB=5632`, `ASCEND_GRAPH_LOOKAHEAD=8`
and the placement in the table. These are UD-Q4_K_M, with two shards for
Qwen4. The fixture combines a JavaScript rename with Chinese inventory
data. Each mode produces 794 visible tokens in four responses. The program
measures placement before the timed runs, passes the equivalent host expert
count or cache request to the reference and rejects placement drift.
Set `ASCEND_GRAPH_EXPERTS=resident`. The main comparisons use the persistent
CPU team (poll 50). Cache results below are earlier controls with CPU share
zero, before enabling that team (worker SHA-256
`176b503d10b14461abc66458639deb83c14c39ae94fa2873ac4e63740b5ee445`).

| GGUF | Placement | Input→output per prompt | Stock device | Stock ngram | Studio |
| --- | --- | --- | ---: | ---: | ---: |
| Qwen4 35B | resident 5/40 | 186→141, 303→256 | 23.19 | 25.66 | 33.47 |
| Qwen3.6 35B | resident 7/40 | 186→141, 303→256 | 25.64 | 26.76 | 34.90 |
| Qwen4 35B | cache 3,137 MiB | 186→141, 303→256 | 19.44 | 18.37 | 25.58 |
| Qwen3.6 35B | cache 3,661 MiB | 186→141, 303→256 | 20.98 | 18.76 | 24.70 |

The resident runs placed the shared compute tensors and the listed final
expert groups on the GPU. Remaining expert groups were on the host. The
loader reports 42 and 41 offloaded layers respectively, which by itself
does not measure expert residency. CUDA cache requests of 3,142 and 3,663
MiB resulted in 3,137 and 3,661 MiB of actual cache. Static placement won
these two paired workloads. On an earlier five-token window with static
placement, Qwen4 reached 25.68 against 27.55 with ngram, and Qwen3.6 reached
28.84 against 28.85. That iteration used the larger recurrent reserve.

### Qwen4 embedded head, two draft tokens

Use the two original GGUF shards, `ASCEND_GRAPH_MTP=2`, resident mode and
the same 5,632 MiB cap, context, sampler and nine threads as above. Reserving
room for the head leaves four expert groups on device and 36 on CPU in both
servers. Studio first tries verified continuation and uses the embedded head
when there is no match. Both servers ran the same order in reverse on a
second load. Each row compares equal prompt and output hashes.

| compare.mjs flags | Input→output | Visible total | Stock draft-mtp | Studio |
| --- | --- | ---: | ---: | ---: |
| `--mtp --mtp-pair` | 33→110, 31→206, 34→97 | 826 | **31.96** | 30.92 |
| `--mtp --moe` | 186→141, 303→256 | 794 | 28.71 | **32.56** |

The general run lost about 3.3%. Median first token was 944 ms in Studio
versus 844 ms in stock. A separate plain decode run gave different text
on two of three general prompts. That run is excluded. Changing batch
geometry can change greedy output. On the editing run, stock plain decode
gave the same answers at 22.58 tokens/s. The five-group configuration above
was faster than the four-group draft configuration on that task. Embedded
MTP stays opt-in.

### CPU expert scheduling follow-up

The first embedded-head results above predate the row queue. We then
changed only CPU dispatch, retaining complete row reductions. These runs
used the same machine, original GGUF, 8,192 context, resident cap, GPU
sampler, nine threads and warm-up protocol. The development build targeted
SM 120 and its SHA-256 was
`2f02bd6ef01a415fce5d5928f45d47c2148065bc5c9a0bd1d53e83f9bd818e3e`.

To isolate scheduling, run the same worker with `--rows-pair` and the
flags below. `--mtp` requires `ASCEND_GRAPH_MTP=2`. Remove this variable
for the other rows. The test disables and enables the row queue in opposite
orders and requires zero and positive dispatch counters respectively.
Each row has identical input lengths, output hashes and expert placements
across both modes. Times below include input processing.

| 35B model | Extra flags | Output total | Standard tok/s | Shared queue tok/s | Scheduled matrix operations |
| --- | --- | ---: | ---: | ---: | ---: |
| Qwen4 | `--mtp` | 826 | 30.70 | 33.83 | 38,232 |
| Qwen4 | `--mtp`, rotation 1 | 826 | 32.01 | 33.94 | 38,232 |
| Qwen4 | `--mtp --moe` | 794 | 32.88 | 33.15 | 4,320 |
| Qwen4 | `--moe --ordinary` | 864 | 27.53 | 28.26 | 89,880 |
| Qwen3.6 | `--moe --ordinary` | 860 | 31.73 | 31.98 | 80,586 |
| Qwen3.6 | `--moe` | 794 | 34.97 | 35.24 | 7,722 |

The ordinary runs without a draft used 33, 31 and 34 input tokens.
Outputs were 112, 223 and 97 for Qwen4, and 116, 155 and 159 for Qwen3.6.
Use `ASCEND_COMPARE_ROTATION=1` to change the starting order. Small differences
are within plausible run-to-run variation. Repetitive edits benefit mostly
from verified continuation. Do not compare across rows with different output.

### Multi-architecture CUDA build

The subsequent multi-architecture build had SHA-256
`80582e390843a76558cb0b4c80dfddf19f08692d2f829f215a41f9db119075f9`.
The table uses the same inputs, conditions and stock executable as above.
Each row covers two opposite-order trials. Output hashes matched for all
modes within that row. Rates include prompt processing.

| 35B model | Workload | Total output | Studio tok/s | Stock with drafts tok/s | Stock device sampling tok/s |
| --- | --- | ---: | ---: | ---: | ---: |
| Qwen4 | Ordinary, MTP 2 | 826 | 33.92 | 31.48 | |
| Qwen4 | Ordinary, MTP 2, rotation 1 | 826 | 33.79 | 31.70 | |
| Qwen4 | Edit, MTP 2 | 794 | 33.06 | 28.69 | 22.61 |
| Qwen4 | Edit, no MTP | 794 | 33.26 | 25.42 | 23.08 |
| Qwen3.6 | Edit, no MTP | 794 | 35.14 | 26.84 | 24.41 |

For ordinary questions the input → output pairs were 33 → 110,
31 → 206 and 34 → 97. For edits the pairs were 186 → 141 and
303 → 256. Stock with drafts used its own two-step MTP where enabled,
otherwise eight-token ngram-simple. The edit rows use two small,
highly repetitive transformations. The MTP gain on ordinary questions
over the corresponding stock MTP is about 6.6–7.8% on this configuration.
No speed benefit from enabling MTP for these edits is apparent.

### Adaptive head experiment

In a subsequent development build, compare
`--mtp --adaptive-pair` against fixed two-token offers with the same
worker, model and resident cap. Only a run of five fully verified
two-token predictions can widen the next offer. The width drops back
when at most two of four survive. Short final offers do not change it.

| Inputs | Output total | Fixed two tok/s | Adaptive tok/s |
| --- | ---: | ---: | ---: |
| Ordinary | 826 | 32.58 | 34.00 |
| Ordinary, rotation 1 | 826 | 33.75 | 34.19 |
| Two edits, rotation 1 | 794 | 32.86 | 33.23 |

All text hashes, token counts and actual placements agreed. Of the
ordinary inputs only the JavaScript request widened to four. It made
14 four-token offers, with 73 accepted tokens across 76 suggestions
in total. This is a small sample with order effects. A previous controller
that also narrowed to one after three misses scored 33.67 vs 32.74
and 33.93 vs 33.94. We removed that extra state. The option remains
opt-in. It does not affect stochastic sampling or tool requests.

### Prompt limits and switching clients

Run `node tests/hardware/context-window.mjs <file.gguf>` with
`ASCEND_BACKEND` and `ASCEND_DEVICE` for each target. Windows checks passed
on Qwen3.5 4B with CPU, CUDA, both Vulkan adapters and Intel OpenCL, and
on Qwen3.5 9B with CUDA. At 2,048 context a 2,047-token input produced
one token and advertised truncation. Full or oversized inputs failed
before generation. A subsequent request reused 2,046 prompt tokens.
Switching between two named clients reused 551 of 552 tokens per client,
with the changed final question producing the new answer. An anonymous
call cleared the parked prefixes. A zero bank budget prevented cross-switch
hits. These are memory hits while the service is running.

### Switching between local tasks

The following is an internal policy comparison on one GeForce RTX 5060 Ti
8 GiB in Windows, with dense Qwen3.5 Q4_K_M, one 8192-token context,
temperature zero, a generation ceiling of 800 tokens and no SSD reuse.
Each request streams through the Studio gateway, except two anonymous
requests to the direct API. A new gateway lease is used for each Studio
turn. The warm-up is excluded. No entries store generated answers.

In each direction the comparison used all three modes, model loads in
reverse order on the second pass. Baseline used a single host checkpoint,
host parking added an inactive bank, and auto enabled the default policy.
Each run had one warm-up and 19 measured calls. For each model and backend
the driver checked output validity, input and output token counts, and
the SHA-256 of each entire answer across all six runs. Totals are mean
sums of HTTP wall time from request to stream end. First-content times
are medians of the corresponding calls, including prompt processing.

| Backend | Model | Baseline, s | Host parking, s | Auto, s | Switch back, ms, baseline → auto | Rewrite suffix, ms, baseline → auto |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| CUDA | 4B | 12.09 | 12.20 | 10.38 | 110.0 → 20.6 | 558.5 → 155.6 |
| CUDA | 9B | 18.31 | 18.15 | 15.63 | 167.3 → 25.8 | 880.3 → 240.7 |

| Vulkan | 4B | 24.88 | 24.42 | 23.18 | 134.2 → 32.0 | 566.4 → 180.0 |
| Vulkan | 9B | 40.69 | 42.60 | 38.52 | 198.2 → 35.2 | 911.4 → 295.5 |

The switching calls edit 15 JavaScript functions (413 input, 372 output)
and 18 Chinese orders (405 input, 368 output). A follow-up asks for the
15 names (818 input, 75 output). A second sequence changes the entire
user turn after a common handbook (2707 or 2699 input). Each rewrite
resumed at token 2048 under auto. Changing the beginning of the handbook
or crossing the anonymous API boundary forced a miss. Two additional
runs forced the RAM path on CUDA 4B and Vulkan 9B. All three rewrites
per run resumed at token 2048 there too.

Auto restored 10 of 10 switches on device and 6 of 6 repeated handbook
prefixes per pair. This depends on available memory. Early builds missed
a rewind under memory pressure. The worker now evicts older inactive
entries before giving up on a RAM checkpoint. Unrelated prompts may
take longer. For example, Vulkan cold prompt medians were 134 → 157 ms
and 199 → 240 ms respectively. Host-only parking on Vulkan 9B had a
slow run (44.62 s, other run 40.58 s). Both runs are included.

Worker SHA-256 for this measurement was
`7e1131f0f8013052bfbe4e1886c1cfadf1ee9cc165e5334b8afd3219ebb10a39`
(CUDA) and
`e6eff5d2f9dc1d43e6a39ea426c47e1cb9cae178d769108b1d192dab0a033486`
(Vulkan). Set `ASCEND_GRAPH_RUNTIME` to choose the runtime root. Use
`ASCEND_REQUIRE_DEVICE_STATE=1` only to assert full device reuse on
a machine with sufficient headroom.

```powershell
$env:ASCEND_BACKEND = 'cuda'
$env:ASCEND_DEVICE = 'CUDA0'
node tests/hardware/exchange-pair.mjs MODEL.gguf
$env:ASCEND_BACKEND = 'vulkan'
$env:ASCEND_DEVICE = 'Vulkan1'
node tests/hardware/exchange-pair.mjs MODEL.gguf
```

The test measures time to receive new text and finish real edits. It
does not measure pure decode throughput or an advantage over another
engine. Each row covers 120 validated responses including six warm-ups.

切回旧任务时，CUDA 4B 和 9B 的首字中位数分别从 110、167 毫秒降至
21、26 毫秒。Vulkan 对应为 134、198 毫秒降至 32、35 毫秒。
这组数据包含切换任务、修改末尾指令和权限隔离检查。四组共 480 次响应，
每组内部逐条比对全文摘要和 token 数。首次提问有时会变慢，空闲显存
不足时会回退到内存或重新计算。表中总时长已包含这些请求。

### Smoke checks and limits

On Vulkan the same GPU ran a three-line discount calculation with the
result `{"net":[235,72,98],"total":405}`. Single run, greedy, 8,192 context.
These figures cover worker decode only and are unsuitable for ranking
servers. They were measured during placement development before the final
compact replay accounting.

| UD-Q4_K_M | Input→output | Layer offload | Resident groups | Resident tok/s |
| --- | --- | ---: | ---: | ---: |
| Qwen4 35B | 85→19 | 6.58 | 5 | 13.91 |
| Qwen3.6 35B | 85→19 | 10.14 | 7 | 16.55 |
| Gemma 4 26B | 88→19 | 7.81 | 3 | 14.74 |

Nemotron 3 Nano 30B Q4_K_M produced 401 instead of 405 on CUDA with
both layer offload and caching. That is a failed task. The default
planner leaves this architecture on layer placement.

Graph load, generate, cancel and reuse checks passed with Qwen3 0.6B
on CPU, CUDA, Intel Vulkan and Intel OpenCL, plus Qwen3.5 4B on CUDA,
NVIDIA Vulkan and Intel OpenCL. The 4B CUDA and NVIDIA Vulkan workers
also passed the loopback service, lookup isolation and encrypted
checkpoint tests. Each recovered 400 of 401 input tokens after a restart
and handled a damaged checkpoint. No Mac, AMD or other accelerator
hardware was used for this run. This is a comparison against one stock
revision on selected workloads. It does not establish a general speed lead.

## Offline Ollama comparison

This run compares two local **services**. Both used the same Qwen3.5
Q4_K_M GGUF bytes, one request at a time, 8,192 context, a 768-token
output cap, greedy sampling and seed 123. The two services never held
weights on the GPU at the same time. Both used the RTX 5060 Ti with
8 GiB on Windows. Studio used the multi-architecture CUDA build with
the shared row queue and an eight-token continuation limit. Ollama
0.40.26 reported its llama.cpp runner with the whole model in VRAM.

The driver hashes the GGUF and compares the digest with the local
Modelfile. It renders a single prompt and sends it through the two
services. Ollama receives the rendered bytes in raw mode, Studio
renders the same message in its Chat Completions adapter. One warm-up
per load is excluded. There are two trials per task and service, in
opposite orders, with fresh loads at every change of service. The 4B
started with Studio, the 9B with Ollama. No Studio prefix hit was
allowed. The driver rejects different input counts, response hashes,
output lengths differing by more than one token (EOS), limited answers
or invalid structured output.

Rounded rates include prompt processing, streaming and waiting for the first
visible text. They use the same count of visible output tokens for both
services divided by total request seconds. The first-text columns give
median milliseconds. This does not measure the isolated decode kernel.

| Model | Task | Input → output per pass | Studio tok/s | Ollama tok/s | Studio first | Ollama first |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| 4B | One JavaScript function | 34 → 204 | 118 | 113 | 25 | 68 |
| 4B | Edit two inputs | 405 → 368, 186 → 141 | 447 | 111 | 71 | 117 |
| 4B | Two additional edits | 413 → 372, 303 → 256 | 506 | 113 | 81 | 125 |
| 4B | Replace a field in 24 records | 639 → 588 | 620 | 113 | 125 | 179 |
| 9B | One JavaScript function | 34 → 147 | 74 | 70 | 34 | 87 |
| 9B | Edit two inputs | 405 → 368, 186 → 141 | 295 | 70 | 108 | 160 |
| 9B | Two additional edits | 413 → 372, 303 → 256 | 328 | 70 | 125 | 174 |
| 9B | Replace a field in 24 records | 639 → 588 | 396 | 71 | 206 | 262 |

Two more ordinary questions per model failed the equality gate. The
English B-tree answer had 124 vs 121 reported tokens for 4B and 158
vs 169 for 9B. The Chinese testing answer had 112 vs 106 and 80 vs
78 respectively. Neither pair of hashes matched. The driver exited
with code 2 for both models. The whole ordinary group remains
unranked. Its one matching code task is shown separately to account
for every input. Text equality does not check the function's behavior.
The edits and records have an additional independent content check.
Large gains on repetitive inputs should not be extrapolated to new
prose, stochastic generation, tool calling or unrelated hardware.

### Reproduce

Use a separate loopback Ollama instance with cloud disabled, a single
parallel slot and no loaded models. Import the exact GGUF locally
first. The comparison does not pull or download weights. The two
SHA-256 digests used here were
`00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4` and
`03b74727a860a56338e042c4420bb3f04b2fec5734175f4cb9fa853daf52b7e8`.

```powershell
$env:ASCEND_OLLAMA_BENCH = 'http://127.0.0.1:11439'
$env:ASCEND_OLLAMA_MODEL = 'ascend-check:4b'
node tests/hardware/compare-ollama.mjs MODEL-4B.gguf
$env:ASCEND_OLLAMA_MODEL = 'ascend-check:9b'
node tests/hardware/compare-ollama.mjs MODEL-9B.gguf --reverse
```

The driver uses the [raw generation API](https://docs.ollama.com/api/generate).
It unloads its model after each leg. Do not point it at a shared instance.

### 中文摘要

前三张对照表统计 HTTP 请求到流式结束的总耗时，包含输入处理，排除首次加载。
把一段已有内容改名、改字段时可以复用候选片段，仍由主模型验证每个 token。
普通问答的差距小得多。显存不足时优先把共享计算和部分专家组放入独显，
保留原有逐层卸载作为回退。第四张表只测解码，不能和前三张表直接比较。
早期版本中，Qwen4 使用原始分片内的两步草稿头时，普通问答慢约 3.3%，编辑任务快约 13.4%。
引入专家行调度后，多架构 CUDA 包在同样的普通问答中比对应的原版两步 MTP 快约 6.6% 至 7.8%。
和 Ollama 的对照使用相同 GGUF。重复编辑任务的输出一致，两个普通问答的输出不一致，未对整体排名。
保留默认关闭，按模型和任务单独测试。
