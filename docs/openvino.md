# Explicit OpenVINO execution

Studio can drive the [OpenVINO graph backend](https://github.com/ggml-org/llama.cpp/blob/7b923e60af99239b876f33c192b736623ab573cf/docs/backend/OPENVINO.md) from its local GGUF worker.
Use this experimental path for hardware evaluation. It does not participate
in automatic selection or a device comparison. On the test machine, a small
NPU generation took over a minute. Leave the default backend on automatic
for normal work.

## Build and select a target

Start with the usual [graph build prerequisites](local-inference.md). Install
the Intel OpenVINO C++ runtime, oneTBB, OpenCL C and C++ headers, loader and
device drivers. Activate the SDK environment so CMake can locate
`OpenVINO_DIR` and `TBB_DIR` and the worker can load the plugins. On Windows
provide the vendor runtime through the activated PATH or the worker's
adjacent `runtime` directory. Follow the SDK redistribution terms for any
separately deployed libraries. A source build does not copy Intel's files.

```sh
node scripts/build-graph.mjs openvino
node scripts/serve.mjs --list
node scripts/serve.mjs --backend openvino --device OVGPU.0 --model path/to/chat.gguf --context 2048
```

Use the exact ID from the probe. `OVCPU`, `OVGPU.0` and `OVNPU` are examples.
A plugin that exposes a non-Intel graphics adapter is filtered out. Host
support for an instruction set or a visible NPU alone cannot prove a model
works. Try a small dense file first. Models must fit the host and device
budget without layer splitting. Model compilation can still exceed that
budget. The graph may place individual operations on the host.

The worker receives one explicit device, clears inherited
`GGML_OPENVINO_*` settings and disables stateful mode, prefix reuse, MTP and
lookahead. It does not inherit a compiled-model cache. The NPU configuration
uses the plugin compiler, four compilation threads and a 64-token prefill
chunk. `NPUW_FUNCALL_FOR_ALL` stays off. The build verifies the upstream
source digest before instrumenting a build-local copy. After each successful
inference the observer counts the call and checks each new compiled request's
`execution_devices`. A missing call or a different device aborts the request.
Check `timings.openvino_calls` and `timings.openvino_device` on a completed
non-streaming request. Calls count plugin invocations, not tokens or layers.

## Hardware check

Set `ASCEND_DEVICE` to the exact ID and run
`node tests/hardware/openvino.mjs path/to/chat.gguf`. The check requires a
numeric answer, cancels a streaming request, and verifies two more answers in
the same worker. Windows x64, Core Ultra 7 251HX, Intel integrated graphics,
Intel AI Boost, OpenVINO 2026.5.1, 2048-token context, greedy sampling.
The following single runs with a standalone runtime establish compatibility.
Times are wall seconds from request through response, excluding model load.
Each cell shows prompt and output tokens followed by elapsed time.

| Target | Model | Load | First answer | After cancellation | Last answer |
| --- | --- | ---: | ---: | ---: | ---: |
| CPU | Qwen3.5 4B Q4_K_M | 8.85 | 27 + 2 · 9.45 | 29 + 2 · 0.92 | 30 + 3 · 0.86 |
| GPU.0 | Qwen3.5 4B Q4_K_M | 8.83 | 27 + 2 · 15.41 | 29 + 2 · 0.98 | 30 + 3 · 0.93 |
| NPU | Qwen3 0.6B Q8_0 | 3.03 | 27 + 10 · 25.32 | 28 + 6 · 8.58 | 30 + 52 · 69.58 |

The NPU generated different lengths on a smaller model and cannot be ranked
against the other two rows. First requests include plugin compilation.
Linux and other device generations still need independent hardware checks.

## 使用说明

在设备列表中明确选择 OpenVINO 的 CPU、Intel 核显或 NPU。自动模式和
设备测速会跳过这条实验路径。首次请求包含图编译，等待时间较长。当前
NPU 验收只覆盖 Qwen3 0.6B。插件调用计数用于确认模型实际经过了所选
设备，部分算子仍可能在主机执行。
