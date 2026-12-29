# Local inference checks with llama.cpp 1.2.0

These are single-user results on Windows x64, Core Ultra 7 251HX, 32 GiB
RAM and an RTX 5060 Ti with 8 GiB. The first two tables use CUDA, SM 120,
MSVC Release and the same GGUF in both programs. An independent stock
server was built with no source modifications.

- [Source](https://github.com/ggml-org/llama.cpp/tree/7b923e60af99239b876f33c192b736623ab573cf) archive SHA-256
  `f9de435f3b356d0be32198a3db551c100dcf2f6a4c85afb9c0f69a986a422fc0`.
- Reference server SHA-256
  `404e2a37027ffb98b2beec5713d9949b930cfc119320ee979678fbec8d42ff79`.
- Studio worker used here SHA-256
  `176b503d10b14461abc66458639deb83c14c39ae94fa2873ac4e63740b5ee445`.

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
| 4B | none | 33→124, 31→112, 34→204 | 118.71 | 112.32 | 117.63 |
| 9B | none | 33→158, 31→80, 34→147 | 72.65 | 70.21 | 73.01 |
| 4B | `--revisions` | 405→368, 186→141 | 116.81 | 183.25 | 437.67 |
| 9B | `--revisions` | 405→368, 186→141 | 71.68 | 136.73 | 291.67 |
| 4B | `--records` | 639→588 | 116.81 | 174.29 | 598.94 |
| 9B | `--records` | 639→588 | 71.85 | 131.62 | 390.94 |
| 4B | `--holdout` | 413→372, 303→256 | 116.60 | 185.65 | 494.98 |
| 9B | `--holdout` | 413→372, 303→256 | 71.72 | 139.60 | 324.24 |

On these short general prompts the rates are close. A fast result on
repetitive records does not predict the speed of writing new code.

### Partially offloaded mixture of experts

Use `--moe`, `ASCEND_GRAPH_EXPERT_MIB=5632`, `ASCEND_GRAPH_LOOKAHEAD=8`
and the placement in the table. These are UD-Q4_K_M, with two shards for
Qwen4. The fixture combines a JavaScript rename with Chinese inventory
data. Each mode produces 794 visible tokens in four responses. The program
measures placement before the timed runs, passes the equivalent host expert
count or cache request to the reference and rejects placement drift.
The cache runs use CPU share zero.

| GGUF | Placement | Input→output per prompt | Stock device | Stock ngram | Studio |
| --- | --- | --- | ---: | ---: | ---: |
| Qwen4 35B | resident 5/40 | 186→141, 303→256 | 22.15 | 25.47 | 29.22 |
| Qwen3.6 35B | resident 7/40 | 186→141, 303→256 | 25.70 | 26.82 | 30.73 |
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

### 中文摘要

两张对照表统计 HTTP 请求到流式结束的总耗时，包含输入处理，排除首次加载。
把一段已有内容改名、改字段时可以复用候选片段，仍由主模型验证每个 token。
普通问答的差距小得多。显存不足时优先把共享计算和部分专家组放入独显，
保留原有逐层卸载作为回退。第三张表只测解码，不能和前两张表直接比较。
