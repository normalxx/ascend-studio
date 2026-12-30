# Ascend Studio

[简体中文](README.zh-CN.md) · [Discussions](https://github.com/normalxx/ascend-studio/discussions) · [Contribute](CONTRIBUTING.md)

Ascend Studio is a desktop coding agent. Pick a folder, describe a change and review the result in one conversation. Run GGUF files locally, connect a model API or use an installed CLI for a text task.

## Install on Windows

[**Download Ascend Studio 0.14.0-fly.1 for Windows x64 (.exe)**](https://github.com/normalxx/ascend-studio/releases/download/v0.14.0-fly.1/Ascend-Studio-0.14.0-fly.1-Setup-x64.exe) · [SHA-256](https://github.com/normalxx/ascend-studio/releases/download/v0.14.0-fly.1/Ascend-Studio-0.14.0-fly.1-Setup-x64.exe.sha256)

In a chat, choose [Desktop](docs/windows-desktop.md) to guide or control one Windows window with a local model. **Use pixels** tracks text, colored dots and common objects locally. Check the highlight before approving a click. **Live voice** keeps listening across requests until you stop it. Speech cannot approve actions.

**One Windows x64 installer** includes CUDA, ROCm/HIP for gfx1151, Vulkan, OpenCL and CPU (AVX2). In **Models & API**, import or download a model and leave **Inference device** on **Auto**. Studio checks the model and available memory each time you load it. If a backend fails to start, Studio tries a compatible local alternative. Check the active device and context in model settings. See the [Windows setup and hardware checks](https://github.com/normalxx/ascend-studio/blob/v0.14.0-fly.1/docs/windows-unified.md).

Direct GGUF loading works without an optional draft. Compatible NVIDIA systems can also use the Qwen4 NVFP4 pack with DFlash2, INT8 KV and dynamic expert placement. The installer includes the MTP converter, desktop tools and local semantic encoder. Download language model weights separately or connect a model API.

This per-user preview is unsigned. Check the SHA-256 before running the installer, then start **Ascend Studio** from the Start menu.

![English workspace with a Markdown inventory report](docs/en/workspace.png)

## Run from source

Use Node.js 24 with npm and Python 3.12. Windows x64 uses `python` and Microsoft Edge. Apple Silicon Macs use native arm64 Node.js, `python3.12` and Google Chrome. Run these commands in a writable folder.

```powershell
git clone https://github.com/normalxx/ascend-studio.git
cd ascend-studio
npm ci --ignore-scripts
npm run setup
npm test
npm start
```

Setup creates a Python environment and installs the locked dependencies for the model clients, browser, workspace tools and optional semantic retrieval. The first launch downloads Electron. If your Python executable is elsewhere, set `ASCEND_PYTHON` to its full path before setup.

For a source preview, check out its branch before running `npm ci`. Install .NET Framework 4.8 and the Windows 10 or 11 SDK. Compile the Windows helper with `npm run build:desktop`. Build a local worker with `npm run build:graph -- vulkan` on Windows or `npm run build:graph -- metal` on Apple Silicon. See [native prerequisites](docs/local-inference.md) and the [Mac package guide](src/platform/macos/README.md). Metal hardware acceptance is pending.

**Start with an API.** Click **New task**, select the model under the prompt, then choose **Connect API**. For an OpenAI-compatible local server, use its actual port, for example `http://127.0.0.1:8080/v1`. Choose Chat Completions and enter the model ID reported by your server. Use HTTPS for a remote provider. Studio also supports Responses, Anthropic Messages and Gemini.

![English model and API settings](docs/en/models.png)

| Connection | What happens in the chat |
| --- | --- |
| Local or hosted API | The selected service receives model requests. **Disconnect** clears the selection and grants for this chat. Saved settings and the service remain available. |
| GGUF with Ascend Core | Select any shard. Studio verifies the entire set and displays the combined size once. **Unload** stops the managed inference process and keeps the weights. This affects other chats using the same process. |
| Installed CLI | Studio requests approval each turn, sends text to the client and displays its answer. **Disconnect** leaves the client signed in. |

The repository includes Studio and its native graph worker source. The build uses a pinned llama.cpp revision. The specialized CUDA, streamed Vulkan and DFlash2 runtimes, model weights and credentials are separate. You can connect a local API without a native build. See [runtime notes](docs/runtime.md).

### Local API from source

Build a graph worker once with `node scripts/build-graph.mjs cuda` or replace
`cuda` with `vulkan`, `metal` or `cpu`. Run `node scripts/serve.mjs --list` to
check available devices. Start the [loopback API](docs/local-inference.md)
with `node scripts/serve.mjs --model path/to/chat.gguf`. The printed base URL
works with Chat Completions and Responses clients.

### CLI accounts

Configure and sign in to the official client first. Studio can detect [Codex](https://developers.openai.com/codex/noninteractive), [CodeBuddy CLI](https://www.codebuddy.cn/docs/cli/reference) for WorkBuddy users and [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). Use **Models & API → CLI accounts** to see what is installed. Some desktop apps do not include a CLI.

On Windows, discovery checks PATH, common installation folders, global npm locations and versioned Codex and WorkBuddy folders. Click **Refresh** after an update. For a custom install, use **Locate CLI** to pick a trusted program. **Auto-detect** clears the override.

Run the compatibility check to distinguish a detected executable from a compatible command. Some clients cannot report login status. CLI tasks run in a temporary folder under the client’s own authentication, permissions and billing. Use a tool-capable API or local model for structured MCP requests.

### Local APIs and tool checks

[Ollama timings, cancellation and a reproducible local agent check](docs/ollama-acceptance.md) · [Using a local Ascend API and conversation prefix reuse](docs/local-api.md)

In **Models & API → Add model connection**, select a preset, check the
request path, then fetch models or type an ID. The two tests are optional.
Each makes one short inference request that may be billed. **Test tools**
checks for a specific structured call and argument, without executing any
operation. A successful plain reply alone does not establish tool support.

| Preset | Default base URL | Interface |
| --- | --- | --- |
| Ascend Studio | `http://127.0.0.1:11440/v1` | Chat Completions |
| Ollama | `http://127.0.0.1:11434` | Native tags, show and streaming chat |
| Ollama · OpenAI | `http://127.0.0.1:11434/v1` | Chat Completions |
| LM Studio | `http://127.0.0.1:1234/v1` | Chat Completions |

Use the port your server actually prints. Start the server separately.
Native Ollama carries text, tool definitions and tool results. It applies the
configured context and output ceilings. Studio checks local model metadata
before forwarding a native request and rejects a remote model reported under
a local alias. A loopback URL by itself cannot guarantee offline operation.
Use locally stored weights and disable outbound access on the serving side
when required. No test runs automatically on save.

### Check the weather with a local model

Enable the browser tool in the conversation and ask “Will it rain in Shanghai today?” in Auto mode. A tool-capable model can request a lookup. Review the city before approving. Studio sends the city name to the geocoder and the resulting city coordinates to [Open-Meteo](https://open-meteo.com/) for the forecast. The weather service never receives the full conversation. Supply a city if asked. Studio does not infer your location from your IP. Chat mode disables tools. The public endpoint is subject to [Open-Meteo’s noncommercial terms](https://open-meteo.com/en/terms).

## Review a task

Click **Task panel** beside the chat title or press **Ctrl+J** (**⌘J** on Mac). A file card opens a preview. **Changes** shows the edits and lets you undo the most recent eligible change after confirmation.

- **Results** groups edits to the same file. Read Markdown, CSV and TSV as formatted content or source. HTML opens in an isolated preview.
- **Files** searches text, file names or symbol definitions. Choose a folder or the workspace, press Enter, then open a matching line. See [search and scoped edits](docs/workspace-search.md). Select an excerpt and click **Add to chat**, type **@** to choose a workspace file, or use the paperclip to attach UTF-8 text files. Icons and file names appear in order at the top left of the composer. Windows uses the associated system icon when available. Click an icon to preview its contents or hover and click × to remove it.
- **Large files** can be up to 100 MiB (104,857,600 bytes) each. Files over 100,000 bytes default to the first section. Sections are about 8 KiB each and preserve UTF-8 characters. Click the icon, enter a section number, press Enter, then click **Use this section**. Only the chosen section is sent. After restarting Studio or changing the original file, reattach it to browse other sections.
- **Activity** groups the plan, model usage and tool inputs and outputs by turn.
- **Tools** lists enabled built-in tools on demand. Open a file first to fill in its path. Review the arguments before running a tool. Add its output to your draft if needed.

While Studio is working, press Enter to queue another message. Edit, reorder, pause or remove pending messages. Stopping a task, denying approval, a failed turn or restarting the app pauses the queue. Check the model and permissions before resuming.

Open **… → Chat settings** for collaborators, tool permissions and instructions. The same menu offers project memory, branching and Markdown export.

### Local React projects

In an empty workspace, ask a local model to create a React TypeScript
project and describe the button clicks you expect. Studio checks types
and runs an isolated browser before offering the changes. Click
**App.tsx** to use the result. [Example, limits and real-model checks](docs/react-projects.md).

## Project layout

Shared logic lives in `src/core`, `src/agents`, `src/models` and `src/tools`. The Electron process
in `src/desktop` exposes a small API to `src/ui`. The app supports Windows x64 and Apple Silicon Macs.
See the [directory guide and test commands](docs/architecture.md).

## Download local models

Open **Models & API → Download models**. Start with Qwen3.5-4B or 9B for a smaller download. For Qwen4-35B-A3B, check the memory estimate and leave all shards together. With the matching worker installed, select a verified file to load the model in Studio. macOS lists GGUF main models and estimates unified memory.

On Windows, choose **Primary model** for the
model itself or **Draft heads** for a separate MTP draft. Choose the official
Hugging Face service or the third-party China mirror at hf-mirror.com.
Studio remembers your choice. Both can use shared download servers. The catalog estimates fit using available memory,
GPU, storage and local runtime detection. Choose a destination and source. Use **All variants**
to see larger downloads. A split GGUF appears once after all parts pass SHA-256 checks.
Pause and resume in the same folder, including after restarting Studio.

For Qwen4-35B-A3B on a supported Blackwell GPU, **NVFP4 · DFlash2** uses
a full 34.38 GB `.ascend` model with INT8 KV and adaptive expert residency.
It requires the separate CUDA worker. For direct GGUF loading, start with UD-Q4_K_M. The optional Q8_0 MTP download is a draft
model. It requires a matching Windows CUDA runtime and converter. See
[local model setup](docs/qwen4.md) for storage, runtime requirements and limitations.

![Qwen4 primary models](docs/en/catalog.png)

<details>
<summary>Optional MTP draft</summary>

![Qwen4 MTP draft download](docs/en/drafts.png)

</details>

## Model settings

Studio starts with local models unloaded. Select one under the prompt to load it. **Unload** releases the managed process and retains its files. A direct GitHub lookup can run without a model. For instance, paste a public PR URL and ask for its checks. To open the link in Google Chrome, request Chrome explicitly. Review the destination before approving.

Managed local models automatically budget one third of the context window for output, up to 32,768 tokens. Detailed chat replies can use half the window, up to 65,536 tokens. Larger windows unlock 32K, 64K and 96K shortcuts. You can also type a custom limit. Regular GGUF models typically start with an 8K window. Increase it if the model and available memory allow.

Click the sliders beside a GGUF model or API in the chat picker. Settings are saved per model or connection across chats. CLI clients control their own limits.

![English model settings](docs/en/limits.png)

- **Context window** includes input, history, tools and output. Increasing it uses more memory. An active GGUF model reloads when its window changes.
- **Max output tokens** applies to each request. Leave it blank for automatic sizing or type a whole number from 32 up to one less than the window. Remaining context and provider limits can reduce the actual allowance. Changing only the output limit leaves the model loaded.
- **Continue automatically** permits up to two additional requests for a partial text reply. Turn it off to pause at the first limit. You can resume with **Continue writing**. The official DeepSeek Chat Completions endpoint also offers reasoning effort controls.

Keep all GGUF shards together. Reimporting another shard or scanning the same folder reuses the existing model. Different quantizations remain separate. No model files are concatenated or deleted.

## Run a local agent in a terminal

Use a GGUF worker or a loopback model API on a chosen project. Start read-only,
review each patch, or allow workspace edits. The [agent CLI guide](docs/agent-cli.md)
includes editor integration, cancellation and checkpoint recovery.

## Try a small task

Start with a disposable project. Ask Studio to add CSV import to an inventory dashboard and test empty rows, duplicate product IDs and low stock. Review the plan, approve the changes you want, and open the HTML file card to try the result. You can choose partners in **… → Chat settings**, inspect proposed edits and review validation results before keeping a change.

![English MCP tool discovery filtered to SQLite](docs/en/tools.png)

- Press **Enter** to send or **Shift+Enter** to add a line. Use **中** to switch to Chinese. The chat draft is retained.
- When a compatible model ends a text response at its output limit, Auto and Detailed can request up to two more segments within the remaining turn budget. Additional API charges may apply. Use **Continue writing** to load a follow-up if needed. Incomplete tool arguments are never executed.
- Keep sensitive files out of the workspace. Review the destination before enabling a remote model. Approved requests may include earlier messages, relevant code, tool results or shared memories. Treat third-party tools as programs running with your permissions.

## Help improve Ascend Studio

We welcome contributors, especially people testing local models on different GPUs, improving translations, or reproducing a provider issue. [Share an idea](https://github.com/normalxx/ascend-studio/discussions), [report a bug](https://github.com/normalxx/ascend-studio/issues/new/choose), or send a small pull request with a test. Please follow the [contribution guide](CONTRIBUTING.md) and [security policy](SECURITY.md).

Original project code is source-available under [PolyForm Noncommercial 1.0.0](LICENSE). Commercial use requires separate permission from the applicable rights holders. [Third-party components](THIRD_PARTY_NOTICES.md) retain their own licenses.
