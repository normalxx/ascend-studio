# Contributing to Ascend Studio

Small, reproducible changes help the most. We welcome first-time contributors.

1. Search [issues](https://github.com/normalxx/ascend-studio/issues) for an existing report. For a larger design change, start a [discussion](https://github.com/normalxx/ascend-studio/discussions) first.
2. Fork the repository and branch from `main`. Use the [setup instructions](README.md#run-from-source) in a clean directory.
3. Reproduce the problem with synthetic data. For an API issue, include a minimal local server response and the expected result. Do not include credentials, chat logs, real project files or a copy of your Studio data.
4. Run `npm test` on Windows. List checks you ran and any you skipped. For UI changes, check both languages and include cropped, sanitized screenshots.
5. Send a pull request. A maintainer reviews the change, test results, dependencies and licenses. Untrusted contributions run only after workflow approval. Direct write access is unnecessary.

See the [directory guide](docs/architecture.md) for module boundaries and scoped tests.

## Where to help

- Compare streaming and non-streaming provider behavior. Reproduce output limits, stop requests and malformed tool calls.
- Improve local inference compatibility. Report the GPU, driver, quantization, context window and actual input and output token counts.
- Add bilingual messages, keyboard support and screen-reader labels.
- Improve conflict handling with a test where two tasks edit overlapping code.

Only submit work you have the right to share. Original contributions are offered under the project [license](LICENSE). Identify external code, record its source and preserve all required notices. Do not contribute employer-owned or restricted code without permission.

欢迎通过 Fork 和 PR 参与维护。请附最小复现步骤、改动说明和验证结果。用户界面需检查中英文两种语言。不要上传真实项目、模型、账户、密钥或私人会话。提交前请核实代码授权，并保留第三方许可。
