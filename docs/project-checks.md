# Project checks and reviewed repairs

## Start in the desktop app

Open a task in a **trusted** project. Press Ctrl+K and choose **Project
checks**. Choosing an item only fills the empty composer. Review it and
send it yourself. The menu preserves an existing draft and explains when
permissions or task mode block checks. A single check works even with
no model connected. You can also type an exact command directly.

| Runner | Example | Requirement |
| --- | --- | --- |
| Node | `node --test`, `node --test tests/total.test.mjs` | Studio Node |
| npm | `npm test`, `npm run build`, `npm run lint`, `npm run typecheck` | Studio npm and installed project dependencies |
| Python | `python -m unittest discover -s tests -p test_stock.py` | Studio Python |
| pytest | `pytest -q tests/test_total.py` | Installed pytest executable |
| Cargo | `cargo check`, `cargo test` | Installed toolchain, dependencies available offline |
| Go | `go test ./...` | Installed Go and local modules |
| .NET | `dotnet test`, `dotnet build` | Installed SDK and a restored project |
| CMake | `cmake --build build`, `ctest --test-dir build` | Installed CMake and configured build tree |

The command parser accepts a small fixed set of arguments. It rejects
shell expressions, prompt examples, switches from model output and paths
outside the workspace. Select **Auto** or **Build** and allow edits.
The read-only and strict offline policies block execution. Check the
actual command and directory in the approval. npm displays its pre,
main and post scripts and refuses unreviewable hooks. An exit failure,
timeout or missing runtime is reported in the current task. Running
checks does not install dependencies.

## Repair one file with a local GGUF

Choose Studio's built-in local model and specify both paths, for example

```text
Run node --test tests/pricing.test.mjs and fix src/pricing.mjs, then rerun
Run python -m unittest discover -s tests -p test_stock.py and fix src/stock.py, then rerun
```

1. Approve the original test command. No model request is necessary if it
   already passes. An unsupported failure or missing test count stops here.
2. After a failed assertion, the model receives the selected files and a
   bounded excerpt of the result locally. It proposes line replacements
   in the named source file. It has no command or test-writing tool.
3. Review the diff and choose **Save and retest**. Studio runs the same
   check against the saved file. The total test count must be unchanged
   and every test must pass. Otherwise Studio attempts to restore the
   previous file. External changes that prevent safe recovery are reported.
4. If the same tests still report assertion failures, Studio first verifies
   that it restored the original file. It can then retry against a better
   partial result kept only in memory. Each new diff includes **all**
   changes since the original file and needs a new approval in review mode.
   A rejection stops the task. Identical failed edits are not rerun.
   There are at most three model attempts, subject to the task budget.
5. A successful edit carries a checkpoint. Use Undo to revert the edit.

Named repairs currently support small JavaScript Node test files and
Python unittest files. A line edit retains its original indentation.
Skipped, cancelled, truncated or ambiguous reports
cannot verify a repair. Tests and project metadata can be incomplete or
misleading. Passing them does not prove the implementation is correct.

## Execution and privacy

**Allow only code you trust.** Project tests, build systems and dependencies
run with your permissions. They can read and write files, open network
connections and launch processes. Project code is outside the JavaScript
sandbox used by [isolated checks](checked-edit.md). A one-task full-access
grant skips approval prompts for requested checks, including execution of
proposed edits during a retest. Keep approval enabled for normal use.

Studio selects the executable, limits inherited environment variables,
rechecks the runner, manifest, selected files and a bounded first-party
source inventory after approval, then serializes execution with Studio
workspace edits. This check cannot verify all dependencies, links, native
libraries or races with other programs. A source inventory over 20,000
files or 4,096 directories requires a smaller workspace. Generated output,
dependency folders and links are skipped. Command receipts are private
task data. Output filtering cannot recognize every secret.

On Windows the helper attaches the child to a kill-on-close
[Job Object](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects)
at creation. Closing its control pipe, stopping or timing out clears
the job. POSIX uses a process group. A program that starts a separate
session can escape that group. Neither mechanism restricts file access
or reverses side effects. Only the Studio edit is covered by Undo.

## 项目检查与自动修复

在可信工作区内按 Ctrl+K，选择「项目检查」。选中命令只会填入输入框，
由你发送。单独检查无需连接模型。请在自动或开发模式下使用，开启只读
或严格离线后不能运行外部项目代码。

选择内置本地模型后，可以直接发送下面任意一行。

```text
请运行 node --test tests/pricing.test.mjs，修复 src/pricing.mjs 并复测
请运行 python -m unittest discover -s tests -p test_stock.py，修复 src/stock.py 并复测
```

第一次审批只运行原始测试。出现可识别的断言失败后，本地模型会给出
指定源码的修改建议。第二次审批会保存差异并运行同一测试。数量变化、
未全通过或结果无法核实时，Studio 尝试撤回本次修改。若其他程序同时
改动文件，可能需要人工复核。

只有原文件恢复成功、测试总数不变且仍有断言失败时，才会根据失败
信息再次尝试。通过更多测试的中间版本仅在内存中保留。审批模式下，
每份新差异都以最初文件为基准，需要重新批准。拒绝后立即停止。
同一失败版本不会重复执行，最多请求模型三次。

项目脚本和依赖按当前用户权限执行，可以读写文件、联网和启动程序。
完全访问模式会跳过本轮审批。请先确认项目和变更可信。撤销仅覆盖
Studio 保存的文件修改，无法撤销脚本的外部操作。

## Reproduction

Run `node tests/integration/test-live-repair.mjs` for stale approvals,
rejections, a worse proposal, rollback and a syntax failure. On Windows
with Studio's local runtime installed, select a real model and device.

```powershell
$env:ASCEND_BACKEND='vulkan'
$env:ASCEND_DEVICE='Vulkan1'
$env:ASCEND_CONTEXT='8192'
node tests/hardware/repair-project.mjs MODEL.gguf
```

The hardware test sends explicit English and Chinese tasks. Both select
the same files and command. The model receives a normalized task,
the implementation, tests and failure reports. A fixture reviewer
permits only restricted arithmetic replacements in the known isolated
sources. It never approves arbitrary project code. Each retest uses
the saved file. A separate check adds 71 pricing or 83 inventory cases
withheld from the prompts, then restores the original files.

Regression observed during development included changing Python indentation,
dropping a required input, repeating a failed proposal and forgetting an
earlier partial fix. The tests check that an intermediate failure can be
rolled back before a new diff, and that the final diff includes the complete
repair. The sample problems cover two functions. They do not establish a
general software engineering success rate.
