# Local vision with a Qwen3.5 GGUF

A compatible dense Qwen3.5 text model can read one static image per request.
Attach a separate vision projector trained for that exact model. A projector is
not a text model or an MTP head. The loader checks the GGUF architecture,
projector type, and projection width. Matching widths alone cannot prove that
two arbitrary files were trained together. Use a trusted matching pair.

```sh
node scripts/serve.mjs --model path/to/Qwen3.5-4B-Q4_K_M.gguf --projector path/to/mmproj-F16.gguf --backend cuda --device CUDA0 --context 8192
```

The loopback server starts on a free port by default. Use its printed base URL
for chat or Responses. The server never downloads a projector on startup.
Inspect `GET /props` for `capabilities.image_input`. If missing, send plain
text or load the matching vision pair. A text-only worker rejects image inputs.

```js
import {readFile} from 'node:fs/promises'

const bytes=await readFile('chart.png')
const url='data:image/png;base64,'+bytes.toString('base64')
const messages=[{role:'user',content:[
  {type:'image_url',image_url:{url}},
  {type:'text',text:'Which bar is highest?'}
]}]
const reply=await fetch(process.env.STUDIO_BASE_URL+'/chat/completions',{
  method:'POST',headers:{'content-type':'application/json'},
  body:JSON.stringify({model:'ascend-local',messages,temperature:0})
})
if(!reply.ok)throw Error('Could not analyze the image')
const {choices,timings}=await reply.json()
console.log(choices[0].message.content,timings.image_n)
```

For `POST /v1/responses`, pass an `input` array instead of `messages`, with
`{type:'input_image',image_url:url}` and `{type:'input_text',text:question}`.
Both support streaming. `POST /apply-template` counts the same text and
image tokens before generation. All endpoints accept a single inline PNG
or JPEG up to 5 MiB, 16–4096 pixels per edge, at most 3,145,728 pixels and
16:1 aspect ratio. The whole JSON request must fit 8 MiB. Flatten transparency
and rotate to the desired orientation before sending. Unsupported images,
URLs, filesystem references, multiple images and tool access in the same
request are rejected.

## Studio model settings

In **Model catalog → Vision projectors**, download the matching 4B or 9B
file. The source selector applies to both models and projectors. Studio pins
the same repository revision as the catalog model and verifies the digest.
In **Model settings → Image input**, select the projector or import a trusted
local file. Saving while the model is active reloads it. Select **Text only**
to release the projector. Session models are never silently opted in.
Changing a file in place may require importing it again.

## Ask about a picture in Studio

Pick or paste one still PNG or JPEG. The desktop composer accepts source
images without a fixed file size or pixel cutoff, subject to decoder and
memory capacity. It prepares a copy on this device for the image input
limits above. The thumbnail shows the original and prepared dimensions when
they differ. Fine details can be lost. The original file stays unchanged.

Choose **Analyze with** beside the thumbnail. A loaded native projector
takes precedence locally. Windows builds can also include an optional
Qwen3-VL-2B CPU reader. For that setup place a trusted CPU llama.cpp
`llama-server.exe`, `Qwen3VL-2B-Instruct-Q4_K_M.gguf` and
`mmproj-Qwen3VL-2B-Instruct-F16.gguf` together in `runtime/vision`
(`resources/runtime/vision` in a packaged app). Studio starts a fresh
loopback worker for each picture. The repository includes no weights.

![Choosing Codex CLI for a large image](en/picture-reader.png)

You can select an installed [Codex CLI](https://developers.openai.com/codex/cli/reference/)
or a saved image-capable API connection without loading a local model.
With no local reader, explicitly choose a destination before sending.
Offline and local-only chats disable external destinations. Studio asks for
confirmation every time before sending a prepared image and question to a
client or API. Codex uses a temporary copy in an isolated working directory
that Studio cleans up after the call. The provider's retention policy applies.

Leave the question empty for a description and transcription. Image turns
cannot be queued or combined with tool execution. The local transcript
contains the question, reply and ordinary activity metadata. Image bytes
stay out of chat history and these turns are excluded from future prompts
and automatic memory. Changing chat or reloading the model clears the draft.

For a page already open in this chat's **isolated Studio browser**, enable its
browser tools and ask “Read the current page screenshot. What color is the
header?” The default access setting asks permission before capture. Full access
can skip this prompt for a direct request. Offline, read-only, chat-only and
disabled browser settings prevent capture. Playwright MCP also saves its
screenshot in the chat's browser output directory. The agent uses the inline
image returned by that same tool call. It does not open a screenshot path,
a desktop window, or a personal browser profile. A text-only model can only
inspect the accessibility tree and will report a partial result.

Use `node tests/hardware/vision-browser.mjs MODEL PROJECTOR` to test two real
isolated Chrome sessions on loopback. Select the device with `ASCEND_BACKEND`
and `ASCEND_DEVICE`. With the same Windows hardware below, three 4B CUDA runs
and three 9B Vulkan runs each read two distinct 640 × 320 canvas-only pages
in A–B–A order. All 18 answers matched. Each used 280 input tokens including
200 image tokens, five generated tokens and no cached tokens. Each run also
checked denial, an empty accessibility tree and a solid-color page. Chrome
under Windows SSH had intermittently returned blank images. Studio disables
accelerated Canvas 2D for that environment and retries only the specific
transient screenshot protocol error, up to twice. This test exercises a
controlled chart, not general screen operation.

## Execution and isolation

The worker uses [mtmd](https://github.com/ggml-org/llama.cpp/tree/7b923e60af99239b876f33c192b736623ab573cf/tools/mtmd)
and Wuffs from the pinned source. There is no video subprocess. The parent
checks the declared size and type. The worker checks dimensions again before
decoding from memory. Separate text and bitmap parts keep user text literal.
Timings include `image_n` (visual tokens), `image_width`, `image_height` and
`prompt_n` (total input tokens). The image request skips speculative decoding
and saved text prefixes. The worker does not save the image or its KV state.
Do not grant a tool access based solely on a model's interpretation of
instructions inside an image.

With a fully resident CUDA or Vulkan graph on a discrete adapter the worker
queries free memory **after** loading the main model and reserving its context.
It compares that amount to the larger of the projected device usage and the
projector file size plus 384 MiB for scratch. When necessary and host memory
allows, the CPU encodes the image while the existing text model stays on its
chosen device. Check `projectorDevice` and `projectorBudget` in `/props`.
OpenVINO is excluded from this path. Rebuild graph workers when upgrading.
The build includes a separate `vision-LICENSE.txt` for vendor dependencies.

## Acceptance

Set `ASCEND_BACKEND` and `ASCEND_DEVICE` from the device list and run
`node tests/hardware/vision.mjs MODEL.gguf PROJECTOR.gguf`. Requires the
browser runtime and Chrome on Windows. The test renders two different cards
in a blank local browser canvas without network access. Only raster bytes and
the same question go to the worker. It checks numbers and colors, count
parity, both protocols, JPEG and PNG, streamed and ordinary responses,
cancellation, refusal of invalid requests and a subsequent text-only query.

On Windows x64, Core Ultra 7 251HX, 32 GiB RAM, RTX 5060 Ti 8 GiB, both Q4_K_M
pairs passed. Context 8192, greedy sampling, input 259 tokens including 200
visual tokens, output 5 tokens. Wall milliseconds for each request, excluding
load and separate token-count calls. The first request can include driver
compilation. These are five short observations per row.

| Model | Backend | First PNG | Second PNG | Stream JPEG | Stream PNG | After cancel and text |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 4B | CUDA | 312 | 150 | 151 | 152 | 157 |
| 9B | CUDA | 376 | 225 | 225 | 220 | 229 |
| 4B | Vulkan | 1248 | 198 | 182 | 182 | 180 |
| 9B | Vulkan | 1555 | 377 | 380 | 380 | 410 |

The same checks passed on CPU and Intel integrated graphics (Vulkan)
with the 4B model. The five calls above took 4177, 3988, 4006, 4038 and
4053 ms on CPU and 6839, 5971, 6022, 6026 and 6002 ms on Intel graphics.
These two compatibility tests overlapped other system work.

A separate exploratory test used a custom 5×7 bitmap font. The 9B model
recognized both colors but misread both digit strings. Verify important
numbers against original data. These checks do not establish general OCR
accuracy or reliability on arbitrary websites.

## 中文说明

主模型和视觉权重要匹配。在「模型空间 → 视觉权重」分别下载，再到「模型参数 → 图片输入」选择。也可直接导入本地文件，选择「仅文字」即可关闭。服务可通过 `--projector` 指定权重。每次只能提交
一张本地编码的 PNG 或 JPEG，图片不会触发工具调用。查看 `/props` 确认
视觉能力，查看 `timings.image_n` 确认本次实际处理的图片 token 数。
桌面版支持用回形针或粘贴添加一张静态 PNG 或 JPEG。原图没有固定的大小和像素上限，
仍受解码器和可用内存影响。程序在本机生成符合模型输入要求的副本，缩放时显示原图和副本尺寸。
在缩略图旁的「图片分析」中选择本机模型、Codex CLI 或已配置且支持图片的 API。
未加载本机视觉模型时也可手动选择外部服务。发送前需逐次确认，离线和仅本机模式禁止外发。
外发内容限本轮图片副本和问题，服务商的数据留存规则适用。Codex CLI 会使用临时图片文件，
程序在调用结束后清理。切换会话或重载模型会清除附件。对话记录保留文字和调用信息，不保存附件字节。

![在图片旁选择本轮识别模型](zh/picture-reader.png)

已在本会话内置浏览器打开页面后，可输入「识别当前网页截图，顶栏是什么颜色？」。
默认权限会先询问，浏览器会在本会话的输出目录留下截图。没有画面或只能读到页面文字时会说明限制。
显存不足时可以由 CPU 编码图片。点阵小字有识别错误，关键数据请对照原文。
