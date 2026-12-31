# Windows x64 · One installer for local inference

[简体中文](#中文说明) · [Local inference](local-inference.md) · [AMD HIP](hip.md) · [Qwen4](qwen4.md)

## Install and check the device

1. Get the [Windows preview](https://github.com/normalxx/ascend-studio/releases/tag/v0.14.0-fly.1) and its matching `.exe.sha256`. The per-user EXE is unsigned. Verify it before opening it. Use Windows x64 with AVX2 and BMI2, a current graphics driver and at least 3 GiB of free installation space in addition to the installer, weights and cache.
2. Close any running Studio window, run the EXE and open **Ascend Studio** from Start. The installation includes the inference libraries. The GPU driver and language model weights are separate.
3. In **Models & API**, import or download a main GGUF. Keep all shards together and select one part. Leave **Model settings → Inference device** on **Auto** and load the model. A selector may be hidden when there is only one choice.
4. Open **Model settings** again. The running device, actual context and any **Fallback** indicator describe this load. Unload and reload after freeing memory or changing drivers. The model list also shows the active backend.

From the download folder in PowerShell, check that the result is `True`.

```powershell
$file = 'Ascend-Studio-0.14.0-fly.1-Setup-x64.exe'
$expected = ((Get-Content -LiteralPath "$file.sha256" -Raw).Trim() -split '\s+')[0]
(Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -eq $expected
```

## How Auto decides

Studio probes the installed workers and reads the model metadata at load time. It considers the architecture, quantization, shards, optional draft or image projector, remaining device memory, KV cost and requested context. It estimates how much can stay on each device independently. A valid local device comparison can refine the order. Selection is a fit estimate, without a benchmark on each launch.

| Available hardware | Usable paths in this build |
| --- | --- |
| NVIDIA | CUDA graph or a compatible specialized worker. The graph was built for SM 75, 80, 86, 89, 90 and 120. The Qwen4 NVFP4 path requires compatible hardware and weights. |
| AMD gfx1151 | Standard HIP plus an optimized worker for the supported single-file Q4_K_M text layout. A matching device probe, sufficient free memory and successful warm-up are required. |
| Other AMD, Intel and compatible graphics devices | Vulkan or OpenCL when the driver exposes a usable device. OpenCL can take longer during first-time kernel compilation. |
| CPU | The CPU worker uses host memory with zero GPU layers. Sufficient RAM and a supported model are still required. |

Auto can shorten the context, place only some layers on a discrete GPU or stream supported experts. It never pools unrelated GPUs. A worker that cannot initialize is closed before the next attempt. A failed optimized HIP start can retry standard HIP, then another compatible path. A failing optional MTP head can be omitted. A Qwen4 DFlash2 pack needs a separate, unambiguous registered main GGUF for automatic recovery. For a fresh expert cache, low free disk space favors direct GGUF.

Explicit device pins are respected. Cancelling a load or encountering a busy API port stops the attempt. Startup recovery stays local. It does not switch to a paid API or replay an interrupted generation or tool action.

## Installed build checks

The tests below use an isolated per-user installation and only local models. A 4,096-token context is the test setting unless noted. It is a capacity, not the number of tokens in the prompts. The inventory check requires exactly one structured `get_stock` call for `BK42`, a local lookup, and a final answer containing `137`. The arithmetic control expects `79` and a normal stop.

The installer on Windows x64 completed with exit code 0. The test used a new installation directory without changing the existing registration. All 8,037 payload files matched the manifest. The CUDA processes loaded the packaged cuBLAS libraries. The test host had an RTX 5060 Ti (8 GiB), integrated Intel graphics, a Core Ultra 7 251HX and 32 GiB of RAM.

| Main weights | Startup condition | Observed device or path | Inventory and unload |
| --- | --- | --- | --- |
| Qwen3.5-4B Q4_K_M | Auto | CUDA, 33 GPU layers | Pass |
| Same 4B | CUDA unavailable | Vulkan on NVIDIA, 33 GPU layers | Pass |
| Same 4B | CUDA and Vulkan unavailable | OpenCL on Intel, 33 GPU layers | Pass |
| Same 4B | All GPU programs unavailable | CPU, 0 GPU layers | Pass |
| Qwen4-35B-A3B UD-Q4_K_M | Two GGUF shards, low cache space | Native CUDA, direct GGUF | Pass |
| Qwen4-35B-A3B NVFP4 | Complete pack | CUDA, DFlash2, INT8 KV | Pass |
| Same pack and a registered main GGUF | DFlash2 program unavailable | CUDA, direct GGUF from both shards | Pass |
| Qwen3.5-9B Q4_K_M | 16,384 requested | CUDA, 33 GPU layers, 16,384 active | Pass |
| Qwen4-35B-A3B UD-Q4_K_M | 131,072 requested | Native CUDA, 105,472 active on this run | Pass |

The installed desktop test saw the NVIDIA device and 4,096-token window, submitted a chat message with Enter, checked the answer and unloaded. The generic desktop regression suite also ran against the installed EXE. These are functional checks. The short prompts do not measure long-context quality or sustained generation speed.

### Comparing devices on the same model

The installed comparison tool warmed up Qwen3.5-4B Q4_K_M on each device with a 4,096-token context, then extracted 16 order amounts twice. Every result matched exactly (192 input and 49 output tokens per run). Mean wall time per request includes prompt evaluation and generation, excluding model load and warm-up. These values apply only to this host and workload.

| Path | Mean request time |
| --- | ---: |
| NVIDIA CUDA | 468 ms |
| NVIDIA Vulkan | 592 ms |
| Intel CPU | 5,289 ms |
| Intel graphics Vulkan | 8,186 ms |
| Intel graphics OpenCL | 24,453 ms |

The recommended device was CUDA. Reloading with the comparison record selected CUDA on the same adapter. An integrated GPU can be slower than the CPU. Use a local comparison for supported dense models when the default order does not suit a particular machine.

The AMD gfx1151 path is bundled. Post-install AMD verification is pending. The earlier standalone [HIP results](hip.md) cover the worker separately.

## Reproduce with the installed application

Use the same tag as the downloaded EXE. For an isolated test, install silently with `/S /NOREGISTER /D=<new absolute path>`, putting `/D=` last. This skips shortcuts and preserves the user's registered installation. Use a fresh directory on a trusted local volume. Run the following in the source checkout. Set `STUDIO_TEST_DIR` to that installation and `ASCEND_GGUF` to an actual local 4B GGUF. Adjust `cuda` to the expected backend.

```powershell
$dir = $env:STUDIO_TEST_DIR
$node = Join-Path $dir 'resources/runtime/node/node.exe'
$check = 'tests/hardware/windows-installed.mjs'
& $node $check --install $dir --verify --model $env:ASCEND_GGUF --expect cuda --tools
& $node tests/hardware/windows-ui.mjs $dir $env:ASCEND_GGUF cuda
```

The first script checks every file listed in the bundled SHA-256 manifest, loads the model in **Auto**, inspects the active worker and checks generation through the local gateway. The tool test uses a fixed, offline two-item inventory. The second script launches the installed desktop application with a fresh temporary profile, opens a model, checks the running device, sends a prompt with Enter and unloads. Each test owns its profile. No account or external API is needed.

For recovery tests only, use an idle disposable installation. Append a fault option to the first command and **replace** the expected backend. A temporary exclusive handle prevents the selected executables from starting after device discovery. No installed file is edited. Examples for a system with NVIDIA CUDA, Vulkan and Intel OpenCL follow.

| Fault option | Expected backend | Purpose |
| --- | --- | --- |
| `--fault cuda` | `vulkan` | No CUDA worker starts |
| `--fault cuda,vulkan` | `opencl` | Two GPU paths fail in succession |
| `--fault gpu` | `cpu` | All GPU executables are locked |
| `--fault pack --backup <main.gguf>` | `cuda` | With a compatible Qwen4 pack as `--model`, recover using the paired main GGUF |

On gfx1151 with a compatible model and adequate free GPU memory, the corresponding checks are `--expect hip --expect-profile gfx1151`, `--fault companion --expect hip` and `--fault hip --expect vulkan`. These are instructions for a separate AMD acceptance run.

## Packaging

Use a reviewed, standalone Windows x64 staging tree. Build the [graph workers](local-inference.md) and [HIP companion](hip.md), supply licensed runtime libraries and the separate specialized components, and refresh the desktop helper. With Python 3.12 and NSIS available, run the following from the source root.

```powershell
python scripts/package-windows.py $env:STUDIO_STAGE $env:STUDIO_OUTPUT --icon $env:STUDIO_ICON --unified
```

The output directory must be outside staging. The unified build checks all five backend directories, both HIP workers, architecture-specific kernel data, required libraries and notices. It writes relative file hashes to `resources/backend-manifest.json` and emits a sibling `.exe.sha256` for the complete installer. The manifest excludes itself and the uninstaller created by NSIS on the destination.

## 中文说明

1. 下载同一版本的 EXE 和 SHA-256 校验文件，按页首命令核对，结果应为 `True`。这是未签名的 Windows x64 用户版。CPU 需支持 AVX2、BMI2。请更新显卡驱动，除安装包、模型和缓存外，为程序另留至少 3 GiB 空间。
2. 在「模型与 API」导入或下载主模型，分片 GGUF 放在同一目录，选择其中一片即可。进入「模型参数」，将「推理设备」保留为「自动」。加载后可查看实际使用的后端、设备、上下文和回退提示。释放显存后可卸载再加载。
3. 自动模式会结合模型结构、量化、草稿头、视觉权重、可用显存和 KV 预算选择设备。每张卡单独估算。兼容的 NVIDIA 机器可用 CUDA，AMD gfx1151 可用 HIP，其他设备按驱动和模型支持情况尝试 Vulkan、OpenCL，最后可用 CPU。需要足够的主机内存。安装包不含大语言模型权重。
4. 启动失败时先清理失败的进程，再尝试可用的本地路径。独立草稿头不可用时可改用主模型。Qwen4 DFlash2 完整包需要另有一份可唯一匹配的 GGUF 才能回退。手动指定设备、用户取消或端口占用时不会擅自改选。生成中断后不会自动重放工具操作，也不会转到云端。
5. 上表记录已安装版本的实际验证。AMD 安装后验收待补，早期单独运行 HIP 程序的结果不能代替本版安装验收。
