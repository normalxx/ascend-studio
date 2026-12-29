# Third-party notices

The project license covers original Ascend Studio work. Software from other authors remains under its respective license.

| Distributed source | Origin and license |
| --- | --- |
| Workspace ignore rules | [ignore](https://github.com/kaelzhang/node-ignore) 5.3.2, [MIT](licenses/ignore-LICENSE.txt) |
| JavaScript scope checks | [Acorn](https://github.com/acornjs/acorn) 8.19.2, [MIT](licenses/acorn-LICENSE.txt) |
| Local JavaScript checks | [QuickJS WebAssembly](https://github.com/justjake/quickjs-emscripten) 0.32.0, [wrapper and engine](licenses/quickjs-LICENSE.txt), [core and FFI types](licenses/quickjs-core-LICENSE.txt), MIT |
| Icon geometry in `src/ui/vendor/icons.mjs` | [Lucide](https://github.com/lucide-icons/lucide) and Feather-derived artwork, [license and attribution](licenses/lucide.txt) |
| Bundled renderer in `src/ui/vendor/markdown.mjs` | [markdown-it](https://github.com/markdown-it/markdown-it) 15.0.3, [MIT](licenses/markdown-it-LICENSE.txt) |
| Windows object detection | [YOLOX-S 640](https://github.com/opencv/opencv_zoo/tree/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/object_detection_yolox) from OpenCV Zoo, [Apache-2.0](licenses/yolox-LICENSE.txt), unmodified ONNX weights in the Windows installer |
| TeX to MathML in `src/ui/vendor/katex.mjs` | [KaTeX](https://github.com/KaTeX/KaTeX) 0.19.1, [MIT](licenses/katex-LICENSE.txt) |
| URL and entity code in the renderer | [mdurl](licenses/mdurl-LICENSE.txt) and [entities](licenses/entities-LICENSE.txt) |
| Bundle helpers | [Rolldown](licenses/rolldown-LICENSE.txt) and [Oxc runtime](licenses/oxc-project-runtime-LICENSE.txt) |

The manifests and npm lockfiles identify dependencies installed separately. These include Electron, Playwright MCP, the Model Context Protocol libraries, pi-ai, Git and document utilities, tokenizers and ONNX Runtime. Their upstream licenses continue to apply. Model providers, CLI programs, inference binaries and model weights are separate products. Check their terms before use or redistribution. A compatibility reference does not imply endorsement.

The Qwen4 catalog links to [Unsloth GGUF weights](https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF)
and the [jesdga NVFP4 distribution](https://huggingface.co/jesdga/Qwen4-35B-A3B-Basalt).
Both model repositories list Apache-2.0. Studio downloads weights only on request.
The native CUDA implementation and benchmark files are separate dependencies.

## Native GGUF graph worker

The Vulkan and Metal worker builds link [llama.cpp and ggml](https://github.com/ggml-org/llama.cpp/tree/3cf03257f219afbe7334045ff7c6a06ac68c627d)
and include [JSON for Modern C++](https://github.com/nlohmann/json). The build
stages the upstream MIT notices in `llama.cpp-LICENSE.txt` and `json-LICENSE.txt`
beside the executable. Preserve both in any binary distribution. Studio generates
adapted vocabulary and GGUF loader sources in the build directory for Qwen4.

The optional Qwen3.5 downloads point to [Unsloth 4B](https://huggingface.co/unsloth/Qwen3.5-4B-GGUF)
and [Unsloth 9B](https://huggingface.co/unsloth/Qwen3.5-9B-GGUF). Refer to each
model card for the weight license. No chat model weights are included.
