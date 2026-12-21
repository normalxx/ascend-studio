# Windows desktop assistant

Choose **Desktop** in a chat and connect one visible test window. Load a model in Studio for local planning. An API connection and a signed-in agent CLI cannot act as the desktop planner. Ask for a result such as “Calculate 27 times 13”. Read the proposed steps and use **Guide only** before **Approve & run**. **Ctrl + Alt + Esc** or closing the panel cancels pending steps. Delivered actions cannot be rolled back.

## Three ways to give instructions

- By default, Studio lists accessible button, edit and checkbox labels. The model proposes up to 16 actions. The helper checks process lifetime, window title, runtime ID, label and prior value again before acting. It reads back written fields and toggles. An Invoke receipt alone cannot prove that a program processed a click.
- **Use pixels** captures the selected window's client image locally. Windows OCR supplies short text labels. A connected-component detector finds solid red, green and blue dots. YOLOX-S runs locally on the CPU with 80 object classes. The helper checks a second scale for a small candidate and drops conflicting labels. Small or unclear objects may disappear or be misclassified. Enlarge the subject, then check its highlight. Only labels and the task reach the text model. A plan selects one unique target. **Guide only** follows it for about 1.25 seconds. Execution locates it again in two fresh frames, then uses window-local input. Hosted Windows Calculator needs a unique matching accessible button under the OCR box. Chrome canvas testing uses only the pixels to locate each target. An ambiguous label, missing target, incompatible size or large jump between consecutive observations stops execution.
- **Live voice** starts when you press **Dictate**. Install the Windows recognition and speech components for the selected language. Partial text appears while you speak. A 400 ms pause after a final phrase requests a plan. A correction cancels pending planning and revokes the old approval. Listening continues through successive requests. The helper suppresses ordinary input during spoken status feedback to reduce echo. Say “stop” or “cancel” to end the session. Use the close button or shortcut if recognition fails. Speech never approves an action. Without live voice, dictation is for editing text.

## Limits and safety

A plan expires in 60 seconds and can execute once. Read-only and offline sessions permit only guidance. Ask mode permits one action per approval. The pointer is an overlay, independent of your mouse. While listening, the helper reads the accessibility tree up to eight times a second, with one read in flight. Pixel recognition runs at planning, guidance and execution, without sending screenshots to any provider. Close the panel to end the helper process.

Use test windows without secrets. Detection of protected fields relies on the application and can miss canvas content. OCR can misread icons and words. Object labels are limited to the detector vocabulary. Tracking rechecks a label and geometry, and can lose fast motion. A different object of the same color and shape may be mistaken for the original. Review the result in the target application. Software may ignore window messages, and external writes, network activity and purchases cannot be undone by Studio. Elevated windows and unsupported hosted apps are excluded or may fail.

## Build and reproduce

Use Windows x64, .NET Framework 4.8, a Windows 10/11 SDK and Node 24. Run `npm run build:desktop`. Discovery searches the Windows Kits UnionMetadata folder. For a portable SDK set `ASCEND_WINDOWS_METADATA` to its full Windows.winmd path. The bridge builds without a microphone. On Windows, `npm run setup` also stages a pinned [OpenCV Zoo YOLOX-S model](https://github.com/opencv/opencv_zoo/tree/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/object_detection_yolox). For offline builds set `ASCEND_YOLOX_FILE` to the original ONNX file. `node scripts/setup-vision.mjs` verifies its hash. The installer includes the model and license.

1. `npm run test:voice` compiles a test-only entry point. It synthesizes Chinese audio into memory and feeds that waveform into the same SAPI recognition method. No microphone input or OS volume change is involved. With the local model and runtime below, run `node tests/hardware/voice-panel.mjs` to replay these recognition events through the real panel and local planner with a test window bridge.
2. For live tests use a disposable interactive desktop with the local CUDA worker, set `ASCEND_TEST_NVFP4` to the complete Qwen4 pack and optionally set `ASCEND_RUNTIME_ROOT` to the installed runtime. Close Calculator first. `npm run test:calculator` expects a fresh Chinese Windows Calculator in standard mode. Set `ASCEND_TEST_OCR=1` to verify CE by OCR and read back zero.
3. `npm run test:pixels` creates an isolated Chrome profile and local canvas page. It checks START and the moving dot from real window captures. Set `ASCEND_TEST_VOICE=1` after building the voice fixture to check two spoken goals and a stop phrase. For multi-object tracking set `ASCEND_TEST_PHOTO` to an unchanged copy of [Darknet data/dog.jpg](https://github.com/pjreddie/darknet/blob/master/data/dog.jpg). The test checks that the click lands inside the dog in the moving photo.
4. `npm run test:window` runs a disposable WinForms exercise. `node tests/hardware/window-ui.mjs "<installed executable>"` uses a fresh Electron profile to check the packaged panel, approval, action replay prevention and unloading.

The [Qwen4 demonstration](https://www.xiaohongshu.com/explore/6b27422f0000000026012f6e), [OpenSkydive](https://github.com/ramitbuilds/OpenSkydive) and [openSkydive for Windows](https://github.com/ThinkFlowLab/openSkydive) informed early observation, local batch planning and separation of guidance from action. The Windows code here is independently implemented.

## Windows 桌面助手

在模型空间加载本机模型，进入对话点 **桌面**，选择一个可见窗口并连接。输入操作目标，按 **本机规划**，核对步骤。**只标注** 会显示位置，不移动鼠标。默认最多 16 步，每次授权只能使用一次，60 秒后失效。逐次审批模式每次只允许一步，只读或对话离线模式只允许标注。按 **Ctrl + Alt + Esc** 或关闭面板可停止后续动作。

**看图定位** 只在本机截取所选窗口，识别文字、红绿蓝圆点和本地检测器支持的 80 类物体。小目标可能被漏检或误认，建议放大后核对标注。按 **只标注** 可短时追踪目标。每次只能确认一个视觉目标，执行前会重新检查。模型收到文字标签，不会收到截图。普通画布通过窗口内消息点击，系统计算器使用图像定位并核验对应按钮。遇到同名目标、缺失或突变会拒绝。图标、复杂场景和外观相同的替换目标仍可能误判。

**语音对话** 需要对应语言的 Windows 离线识别组件、语音和麦克风权限。点击听写开始连续对话，识别出完整短语并停顿约 400 毫秒后自动规划。下一条指令会撤销旧计划。可说“停止”或“取消”结束，执行仍要点击确认。播报时会抑制普通输入以减少回声，不保证全双工打断。关闭语音对话后，听写只用于编辑文字。

请避开敏感窗口。密码识别依赖程序正确标记控件，纯图像内容可能漏检。程序可能忽略消息，必须核对实际结果。已发出的外部写入、联网等动作无法撤销。
