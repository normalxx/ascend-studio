# Windows desktop assistant

Use **Desktop** in the chat toolbar. Pick one visible window and connect it. Load a local model in Studio to generate actions. A cloud API, forwarded port or account CLI cannot be selected as the planner. A typical instruction is “Click the Quantity field’s plus button twice, then check Reviewed”. Inspect the labels and values before approving. When learning a workflow, choose **Guide only**. Stop with **Ctrl + Alt + Esc** during playback or close the panel. Stopping cannot undo an action already delivered.

## How it works

1. A per-panel Windows process finds same-session top-level windows and binds an opaque choice to the handle, process and start time. Some system, terminal and password manager processes are excluded. Minimized windows and applications at higher integrity levels may be unavailable.
2. Optional dictation uses the Windows desktop speech recognizer matching the UI language. Install its offline language pack and grant microphone access. While listening, the helper refreshes the accessibility tree at most eight times per second, with a single read in flight. Dictation does not approve or execute anything. Stop dictation and edit the transcript before planning.
3. The local text model receives the task and available action labels. A manual preview is a single window image, kept in the panel, not supplied to the model. The assistant requires accessible controls. A canvas, a video or a remote desktop that exposes only pixels cannot be operated this way.
4. The planner must return a complete array of up to 16 commands. Supported operations are Invoke, SetValue and Toggle. An ambiguous label, wrong operation or truncated response rejects the whole plan. One approval binds to one batch for up to 60 seconds. Read-only and offline sessions allow guidance only. Ask mode limits execution to one action per approval.
5. The helper inspects the window and target again at each step, highlights it without moving the hardware pointer and checks identity, label, type and prior value before dispatch. A moved button can still be invoked. A changed document title, disappearing target or a detected private control stops the operation. After a batch it reads back changed text and toggles. An invocation receipt alone cannot confirm what a third-party application did.

Do not select sensitive applications. UI Automation depends on the application reporting accessibility and password fields correctly. A selected application can write files or use the network when invoked. Review operations such as sending, deleting and purchasing carefully. Studio has no transaction rollback for other applications.

## Build and test

From a Windows x64 source checkout with .NET Framework 4.8 and Node 24, run `npm run build:desktop`. In a signed-in interactive Windows desktop, `npm run test:window` creates a disposable calculation form, moves a button after the first click and verifies the answer, a text field and a checkbox. By default the test supplies deterministic actions. Set `ASCEND_TEST_NVFP4` to a full local Qwen4 DFlash2 pack for model planning. To test the installed Electron UI, pass its executable to `node tests/hardware/window-ui.mjs` with that same environment variable set. The tests use a temporary Studio profile. Do not use a service session.

## Design references

[OpenSkydive](https://github.com/ramitbuilds/OpenSkydive) illustrates separating guidance from actions and keeping the person in control. [openSkydive for Windows](https://github.com/ThinkFlowLab/openSkydive) demonstrates window-scoped interaction. The [Qwen4 demo](https://www.xiaohongshu.com/explore/6b27422f0000000026012f6e) motivated overlapping observation with speech and batching local actions. Studio uses an independently written Windows UI Automation helper. No binaries, branding or source from the demos are bundled.

## Windows 桌面助手

在模型空间加载本地模型，进入对话，点击 **桌面**，选择一个可见窗口并连接。输入操作目标，或点 **本机听写**，结束听写后校对文字。点击 **本机规划**，核对每一步的控件、原值和新值。**只标注** 会按顺序提示操作位置。**确认并执行** 只允许当前批次执行一次。执行时按 **Ctrl + Alt + Esc** 或关掉面板可停止后续动作，已提交给外部程序的动作无法撤回。

窗口预览使用单窗口截图，只有指令和支持的动作标签交给 Studio 在本机启动的模型。听写需要当前界面语言的 Windows 桌面语音识别组件及麦克风权限。听写期间每秒最多刷新八次控件树。每批最多 16 步，60 秒失效。只读或离线对话仅可标注，逐次审批每次只允许一步。窗口标题、控件身份或原值变化时会停止。遇到重名、受保护输入或残缺的计划会拒绝执行。

请避开含敏感信息的窗口。辅助功能依赖目标程序准确标记控件。纯画布、视频、远程桌面和未公开控件的自绘界面暂不支持。按钮触发的外部写入和联网由目标程序完成，请自行核对结果。
