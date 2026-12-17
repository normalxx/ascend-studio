# macOS

Reserved for future macOS integration. The current desktop and CI target Windows x64.

When a Mac implementation is ready, register it through [the platform selector](../index.mjs).
Keep application paths, executable discovery, native window controls and hardware detection
here. Reuse the shared model, agent and UI modules. Treat Metal as a compute backend and
keep any future inference server protocol in the model layer.

Before enabling this target, exercise native launch, sandboxed previews, tool subprocesses,
model startup and shutdown, and local data storage on macOS hardware.

## 中文

这里预留 macOS 平台实现。当前没有启用 Mac 构建，也未提供 Metal 后端或安装包。
未来从平台入口注册，复用现有界面、智能体和模型接口。在 Mac 实机上完成启动、预览、
工具进程、模型加载与卸载、用户数据目录验证后再启用构建。
