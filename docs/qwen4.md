# Qwen4 on Windows / Windows 本地部署

## Choose a download / 选择下载

| Qwen4-35B-A3B | Files | Download | Use |
| --- | ---: | ---: | --- |
| UD-Q4_K_M | 2 | 35.18 GB | Main model / 主模型 |
| Q8_0 | 2 | 59.99 GB | Larger main model / 较大规格 |
| MTP Q8_0 | 1 | 2.01 GB | Optional draft / 可选草稿 |

The [catalog](../src/models/catalog.mjs) pins a revision of
[Unsloth's Qwen4 GGUF repository](https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF)
and verifies each part against the same SHA-256 on both download sources. Select
Hugging Face or hf-mirror.com before starting. Only the chosen service and its CDN
receive the download requests. Review the upstream model license before use.

Studio keeps partial downloads in `.part` files. To resume, select the same folder.
Existing complete files are verified before import. When contents conflict, choose
another folder. Removing a model from the library leaves the files on disk.

模型清单固定上游版本及每个分片的 SHA-256。可在开始前选择 Hugging Face 或
hf-mirror.com。下载会访问所选服务及其 CDN，请先确认模型许可。下载中断后，选择相同目录
继续。已有完整文件会重新校验，冲突时请更换目录。从列表移出模型会保留磁盘上的文件。

## Hardware and cache / 硬件与缓存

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
next load of Qwen4. Disable MTP and reload for a baseline. Conversion requires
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

可以下载或导入独立 MTP。检测到支持的显卡及转换组件后，下次加载 Qwen4 主模型时启用。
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
   the CUDA engine library in `runtime/ascend/cuda/engines/infflow/`.
3. Test with an empty Studio data folder and again after a full process restart.
   Confirm the main cache is reused, verify draft metadata and check the
   accepted token counter on real text. Test disabled MTP as a separate control.

仓库提供 Studio 与接入代码。模型、显卡库及单独分发的原生运行时源码需另行准备。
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
