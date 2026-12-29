# Build and check a React project locally

Choose a local chat model in the desktop client, open an empty workspace
and select **Auto** or **Build**. Use the usual workspace permission controls.
Give each button an observable result in quotes, in the order you want to test.

> Create a React TypeScript project for a reading queue, starting with three
> books. Allow repeated additions and removals without going below zero.
> Click "Add" expect "Books 4", click "Add" expect "Books 5", click "Remove"
> expect "Books 4". Preview the app and verify these interactions.

> 创建一个 React TypeScript 项目，做一个阅读清单。初始有三本书，支持连续添加、
> 移除，最低为零。点击“添加”后显示“共 4 本”，点击“添加”后显示“共 5 本”，
> 点击“移除”后显示“共 4 本”。请预览并验证。

## What runs

1. The model writes `src/App.tsx` in memory. The project entry point,
   package manifest, TypeScript and Vite settings are fixed. New projects
   require an empty directory. A Git directory, README, license, .gitignore
   and empty src directory are allowed.
2. A separate Node process checks types against the bundled React and DOM
   declarations and the actual entry point. It does not resolve modules or
   configuration from the workspace. It accepts a single self-contained
   component up to 64 KiB. Import only from `react`.
3. An offline Chromium window loads the compiled component. It sends real
   clicks or keys and observes visible state using a separate execution
   world. There is no Node integration, command tool, network or user
   browser profile in that preview. Explicit button checks accept up to
   eight steps. An expected value must become visible on that step.
   Without explicit checks, the model may suggest interactions. Fallback
   checks cover the first visible button or keyboard navigation. Examine
   the trace to see what was actually tested.
4. On failure the agent can request a correction, up to three generated
   versions within the session budget. Unchanged failed versions are skipped.
   The normal review policy applies to the combined diff. Read-only mode
   prevents publishing. The workspace is checked again after approval.
5. Click the **App.tsx** result to preview the current component again.
   Changes to this file can be verified with a request such as
   “Fix src/App.tsx and preview it. Click \"Add\" expect \"Books 4\".”
   The existing-file workflow only checks and edits the component, using
   the same isolated entry point. Other files remain untouched.

Studio does not install packages or execute the project's scripts during
this workflow. Checks only cover the exercised cases. Review the source
before running a full app. To develop a reviewed generated project
independently, use Node 24 and run the following in the new directory.

```sh
npm install --ignore-scripts
npm run check
npm run dev
npm run build
```

The dev server binds to loopback. The standalone build needs a package
registry or a populated package cache. Desktop preview works offline
after Studio setup. Existing custom Vite plugins, React Native, server
components, multiple source modules and external dependencies are outside
the isolated component check. The CLI has no desktop preview window.

## Reproduce the checks

After `npm run setup`, run `node tests/integration/test-react.mjs` and
`node tests/e2e/test-react.mjs`. The desktop fixture uses a loopback
model and forces both a TypeScript diagnostic and an unresponsive button.
To repeat with a real local model served separately, supply its loopback
base URL and model ID. The test uses an isolated workspace and performs
the approvals there.

```sh
node tests/hardware/react.mjs http://127.0.0.1:11440/v1 ascend-local
```

On Windows x64 with 32 GiB RAM and an RTX 5060 Ti 8 GiB, the same
coffee checkout request ran on two local Qwen3.5 Q4_K_M models. Each
used 8,192 context and a warm, separate graph service. One run per row,
including model requests, checks and automated approval. Runtimes are
observations on that machine.

| Model | New project | Requests | Broken button repair | Requests |
| --- | ---: | ---: | ---: | ---: |
| 4B CUDA | 14.08 s | 2 | 6.21 s | 1 |
| 9B Vulkan | 19.69 s | 1 | 9.10 s | 1 |

The 4B run first produced a syntax error and corrected it before approval.
Each run created six files and later repaired only the component. The test
also exercised six independent clicks after each approval, including a
third addition, a removal at the lower bound, and reset. Both exported
projects passed standalone TypeScript and Vite builds. Separate Chrome
checks exercised both production and development servers on loopback.
An edit to a button label kept the document and component state through
a dev-server hot update.

## 使用范围

桌面端选本机模型，在空目录创建项目。多步点击按顺序执行，每一步都检查
页面是否新出现预期内容。若没有明确写出验收步骤，自动检查覆盖哪些操作
以验证记录为准。类型或交互检查失败时最多生成三版，验证通过后按当前
权限统一确认。点击成果里的 **App.tsx** 可以再打开。已有项目可明确要求
“修复 src/App.tsx 并预览验证”，只修改这个组件。预览不会运行工作区的
配置或命令，也不会自动下载依赖。复杂多文件工程还需要项目自己的构建和测试。
