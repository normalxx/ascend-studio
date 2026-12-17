# Third-party notices

The project license covers original Ascend Studio work. Software from other authors remains under its respective license.

| Distributed source | Origin and license |
| --- | --- |
| Icon geometry in `src/ui/vendor/icons.mjs` | [Lucide](https://github.com/lucide-icons/lucide) and Feather-derived artwork, [license and attribution](licenses/lucide.txt) |
| Bundled renderer in `src/ui/vendor/markdown.mjs` | [markdown-it](https://github.com/markdown-it/markdown-it) 15.0.3, [MIT](licenses/markdown-it-LICENSE.txt) |
| URL and entity code in the renderer | [mdurl](licenses/mdurl-LICENSE.txt) and [entities](licenses/entities-LICENSE.txt) |
| Bundle helpers | [Rolldown](licenses/rolldown-LICENSE.txt) and [Oxc runtime](licenses/oxc-project-runtime-LICENSE.txt) |

The manifests and npm lockfiles identify dependencies installed separately. These include Electron, Playwright MCP, the Model Context Protocol libraries, pi-ai, Git and document utilities, tokenizers and ONNX Runtime. Their upstream licenses continue to apply. Model providers, CLI programs, inference binaries and model weights are separate products. Check their terms before use or redistribution. A compatibility reference does not imply endorsement.

The Qwen4 catalog links to [Unsloth GGUF weights](https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF)
and the [jesdga NVFP4 distribution](https://huggingface.co/jesdga/Qwen4-35B-A3B-Basalt).
Both model repositories list Apache-2.0. Studio downloads weights only on request.
The native CUDA implementation and benchmark files are separate dependencies.
