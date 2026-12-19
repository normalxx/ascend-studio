# Preview verification · 预览版验证

These results cover the 0.13 source candidate on Windows x64. They do not
describe the older installer linked in the README. Bring your own local
models and run the [native acceptance tests](local-inference.md) before
relying on a new device or quantization.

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

本轮在 Windows x64 上验证源码候选版。表中列出物理 GPU、实际卸载到显卡的层数和会话隔离结果。
Qwen4 以分片 GGUF 直接运行，7 层放入独显，其他部分仍使用主机内存。4B、9B 和 35B 均验证了
真实工具调用与结果回填。第二张表每行使用 6 个独立进程，覆盖首次保存、同题重启、原对话追问、
修改首轮内容后失效、损坏重建与再次命中。三个模型的桌面测试均完全退出后重开对话，显式加载模型再提新问题，
515 个输入 token 中从 SSD 复用 477 个，计算 38 个。耗时为单次工作进程内的提示处理时间，不包含桌面启动、加载模型和父进程读盘。
9B 独显和 4B 核显还完成了订单计费与库存的并行改码、失败修复和合并前后 12 项验证。
同一行冲突另测，合并后 4 项通过。模拟 Metal 进程覆盖接口联调。CUDA 的 MTP 与专家缓存另行验证。Apple 芯片真机签名、推理和安装包验收，以及付费云端推理、
私有仓库账号实测仍未完成。
