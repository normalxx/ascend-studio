# Local agent CLI

Run Studio on a project from a terminal or a long-lived editor process. The
CLI uses Studio's model gateway, tool loop, workspace checks and checkpoint
format. It does not sign in to a desktop client or read a Studio chat.

## Run a task

Use Node 24, the source checkout and the installed Studio runtime dependencies.
Run commands from the checkout. Pass the target project separately.

```sh
node scripts/agent.mjs --workspace ../orders --gguf ./models/chat.gguf --backend vulkan --context 8192 --prompt "Trace the invoice calculation without editing."
node scripts/agent.mjs --workspace ../orders --api http://127.0.0.1:11440/v1 --model ascend-local --access ask --mode build --prompt "Fix the coupon deduction and verify the saved change."
```

In a Windows distribution that includes the agent script you can also run
the bundled Node executable from the installation directory. No global
Node installation or PATH changes are needed.

```powershell
.\resources\runtime\node\node.exe .\resources\app\scripts\agent.mjs --help
```

Use a worker available in your build. An explicit device ID requires an
explicit backend. Model loading happens once per process. In a single task,
`--prompt -` reads UTF-8 stdin up to 256 KiB. Use `--json` for JSON Lines
events and a final result. Pipe input cannot grant approvals in this mode.
Run `node scripts/agent.mjs --help` for limits, timeouts and model options.

The default `read` mode cannot write. With `ask`, review the exact patch
before accepting it. In a noninteractive single task a needed approval is
denied. `workspace` allows direct project writes within that invocation.
The grant does not run shell commands, browse, load external MCP servers,
authorize a model transfer, or override a read-only user request. The CLI
does not load the project's executable settings. Use a trusted checkout and
an isolated project folder. This is application policy, not an OS sandbox.

### API connections

The default protocol is `chat`. Use `--protocol responses`, `anthropic` or
`gemini` with the corresponding Studio API base. Builds that include the
Ollama adapter also accept `--protocol ollama`. `--key-env NAME` reads the
key from the process environment. There is no literal key option. URLs with
credentials, fragments or query parameters are rejected.

Only local inference and loopback APIs are enabled by default. A service at
a local URL can itself use a network. Choose a trusted, offline service if
that matters. A remote HTTPS service requires `--allow-remote` plus an
interactive terminal or an editor that can review each transfer. A workspace
grant never authorizes sending project data. The hardware and transport
checks use local models and loopback fixtures only.

### Review and run project checks

Use this opt-in mode with the project-checks component installed. A build
without that component rejects the flag before starting a model. Choose
a **trusted** project. The code under test and its dependencies run with
your user permissions and can open files, use the network or start other
programs. Close sensitive applications and use an isolated environment
for projects you do not control.

```sh
node scripts/agent.mjs --workspace ./orders --allow-checks --access ask --prompt "node --test"
node scripts/agent.mjs --workspace ./orders --allow-checks --access ask --gguf local.gguf --prompt "Run node --test tests/pricing.test.mjs and fix src/pricing.mjs, then rerun"
```

A plain check does not need a model. A named repair requires a local
GGUF. The first approval covers the requested test. When assertions fail,
the local model can propose changes to the specified implementation.
Review the diff before allowing Studio to save it and run the same test
again. A failed retest rolls back the proposed edit. Other effects of
running project code, including changes outside that file, cannot be
undone. Do not use this mode if project code must stay offline.

- Use `--access ask` and mode `auto` or `build`. APIs, sessions, disk
  snapshots, free-form prompts and blanket workspace permission are
  unavailable here. Without this flag, a workspace grant cannot authorize
  project commands. Do not paste API credentials into a prompt.
- Use an interactive terminal or `--stdio`. Single-task piped input
  cannot consent. JSONL clients receive `projectCheck: true` on the
  approval, must show the full title, detail and any preview, and must
  answer each matching turn and ID individually. No automatic consent.
- A `ready` record for this mode has `checks: true`. Its source is
  `checks` without a model and `gguf` with one. A direct run includes
  `result.command` with the approved command, exit, elapsed milliseconds,
  bytes and flags for limits. Test events can carry failing counts before
  editing. A discarded save does not replace the original assertion counts.
  Treat stdout and test receipts as private project data.

项目检查需要单独指定 `--allow-checks --access ask`。单独运行检查
无需加载模型。指定本地 GGUF 后，可输入「请运行 python -m unittest
discover -s tests -p test_stock.py，修复 src/stock.py 并复测」。
执行前核对测试命令，保存前查看具体差异。只对可信项目授权，项目代码
可能读写文件或联网，撤销仅覆盖 Studio 保存的修改。

### Undo and data

Each write reports a checkpoint ID. Use the same operating-system profile
and workspace when restoring it.

```sh
node scripts/agent.mjs --workspace ../orders --undo CHECKPOINT_ID
```

Undo checks the workspace and post-edit file hash. Further edits block
restoration. Undo multiple dependent changes in reverse order. Recovery
files include original text, paths and diffs. Treat them like project data.
They live under `~/.ascend-studio/agent` by default. Direct
`ASCEND_AGENT_STATE` to a private directory outside the project to change
this. Checkpoints and worker logs can persist. By default the CLI keeps a
maximum of 16 completed turn pairs and 512 KiB in memory. It never reads
desktop memories. Close the process to discard an unnamed conversation.

### Resume a local task

Reuse a name on a later invocation to restore the conversation and its
private project facts. Choose 1–48 lowercase letters, digits, underscores or
hyphens, beginning with a digit or letter. The name is scoped to the project.
A different local model, API endpoint or permission level needs a different
session. An active session cannot be opened by another process.

```sh
node scripts/agent.mjs --workspace ../orders --session orders --gguf ./models/chat.gguf --backend vulkan --prompt "All amounts in this project are integer cents."
node scripts/agent.mjs --workspace ../orders --session orders --gguf ./models/chat.gguf --backend vulkan --prompt "Check whether the rounding in invoice.mjs matches our convention."
node scripts/agent.mjs --workspace ../orders --forget-session orders
```

The last command removes the session, its saved facts and its graph
snapshots. It leaves the project and the independent undo history intact.
An editor can send `reset` for the same effect without unloading the worker.
Only completed pairs are eligible for replay. A denied or interrupted turn,
a detected secret or an explicit request to avoid recording skips the save.
Filtering cannot recognize every kind of private information. Use unnamed
sessions and a protected state directory for sensitive work.

With a named session the local model can select durable facts from user
statements and revise them. A learning request counts against `--steps`.
The separate local encoder ranks relevant facts. Run
`node scripts/verify-memory.mjs` to check its assets. Up to 96 private
records can survive beyond the conversation window. No permission, tool
definition or executable configuration is restored. The `result.session`
fields report persistence, turn and record counts, selected records,
semantic hits, changes and the learning method. A model acknowledgement
alone does not confirm storage.

A Windows build with the current helper uses the signed-in operating
system user's protected storage. For source builds run
`node scripts/build-desktop.mjs`. On other systems, supply
`ASCEND_AGENT_SESSION_KEY` from a secret manager as 32 random bytes
encoded in standard Base64. Setting it before creating a session selects
that key on Windows as well. It is separate from provider credentials.
Keep the key available between invocations. Losing the key or profile
can make the session unrecoverable. The CLI stops if protected storage is
unavailable, the file is damaged, or the key does not match.

For a supported local GGUF graph worker, adding `--disk-cache` opts in to
encrypted prompt checkpoints. The first request of a completed turn can
commit a snapshot when the prompt exceeds 256 tokens and the disk has
space. Tool follow-ups cannot replace it. A cache hit requires a matching
model revision, worker build, tuning and reusable token prefix. Check
`result.disk.read`, `matched`, `input` and `write` separately. A small prompt
or slow storage can make restoration slower than recomputing the prefix.
A damaged snapshot is ignored and rebuilt. This does not repair a damaged
conversation file. A local API server manages its own caches.

命名会话只用于本地推理。再次传入同一个 `--session` 名称可接续任务，模型会在
剩余请求额度内整理长期记忆。可选的 `--disk-cache` 另存本地 GGUF 的加密提示词
快照。会话记忆命中和 KV 命中分别计数。`--forget-session` 仅删除该会话、记忆和
快照，保留项目及独立的更改撤销记录。

## Editor protocol

Launch with `--stdio` instead of `--prompt`. The process owns one live
model, one workspace and one active turn. Use UTF-8, one JSON object per
line, at most 512 KiB per input frame. Wait for `ready` before sending a
request. The following are separate example messages. Use the live turn
number and approval ID from the response.

```jsonl
{"type":"run","text":"Read src/invoice.mjs and correct the coupon deduction."}
{"type":"answer","turn":1,"id":"REQUEST_ID","choice":"allow"}
{"type":"cancel","turn":1}
{"type":"reset"}
{"type":"close"}
```

The runner sends `start`, then `request`, `tool`, optional `catalog` and
`cache` events. Forward every `approval` to the user for review including
the title, full detail, preview and any choices. Use `deny` to reject it,
`allow` to approve once, or a choice ID offered by the current request.
Do not construct answers from model output. Invalidate the dialog on
`approval-closed`. Expired, mismatched and replayed answers cannot approve
a later action. A pending approval expires after three minutes.

Events include lightweight progress while the model is working. A
`progress` event with `phase: "writing"` indicates text activity. A
`plan` phase carries completed and total step counts. The CLI buffers
the actual answer for secret masking. Never display progress as proof
that a tool has run.

For builds with the offline JavaScript checker, `run_tests` tool events
can include a `stage` (`before`, `candidate` or `saved`) and a `checks`
object with passed and total counts. A completed test run may include
failed assertions. A successful candidate still requires write approval
under `ask` and a fresh check of the saved file. The last non-candidate
measurement is in `result.assertions`. Check the stage and the overall
task status. The runner does not print test input data.

A `usage` event includes input and output counts reported by the model
adapter. Cache reports distinguish the worker from an API provider.
`result.usage.reports` and `result.cacheReports` count available samples.
Missing reports are unknown. Do not add a cache read to a prompt total
that already includes it. When connecting to `ascend-local` on loopback,
the CLI also checks the service's context before running a task.

A `change` carries a path and a checkpoint ID. The `result` includes status,
final text, number of model requests, change IDs, elapsed time in ms and
optional cache counts. Tool events include elapsed time in `atMs`. The result
reports `firstToolMs` for the first tool event. `firstTextMs` measures the first user-visible text
event observed by the harness and can include tool execution. Only completed
turns become history. `reset` drops that history and changes the cache scope
without reloading weights. `close` or end of input cancels pending work,
waits for the model to unload and ends the process. Cancellation does not
undo changes already made.

For single tasks exit codes are 0 for completed, 1 for errors, 2 for partial
or denied work, and 130 for interruption. In editor mode inspect each
`result`. Parse `error` as a rejected protocol message, independent of any
in-progress task.

## Verification

- `node tests/unit/test-runner.mjs` checks options and terminal controls.
- `node tests/integration/test-runner.mjs` launches the real command with a
  loopback API. It checks approval replay, cancellation, redaction, workspace
  permissions, history, reset, timeouts and undo protection.
- `node tests/hardware/runner.mjs --gguf FILE --backend vulkan --device ID`
  runs a local editor session on an isolated order calculation. The fixture
  approves only the target patch and verifies the exact contents before
  executing five held-out checks in a separate Node permission scope. A
  second CLI process restores the original file. Pass `--api URL --model ID`
  for the same test on a trusted loopback model.

## Measured local runs

A Windows x64 desktop with an 8 GiB GeForce RTX 5060 Ti ran the editor
fixture with the Vulkan graph worker, 8,192 context tokens and a 2,730 token
response budget. Each row is one run of a local Q4_K_M GGUF. Timing begins
when the editor sends the task after the model is ready. Approval is scripted
for this exact fixture. A person reviewing a diff would add time.

| Qwen3.5 | Ready | First tool | First text | Task | Model calls | Reused / total prompt tokens |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 4B | 4.61 s | 2.10 s | 5.83 s | 6.70 s | 7 | 5,746 / 6,803 |
| 9B | 7.02 s | 2.27 s | 8.21 s | 8.95 s | 7 | 5,828 / 6,831 |

Both read the project file, applied a reviewed patch, read it back and passed
all five external checks. A separate process restored the original file.
These are functional checks. Repeated cold loads and filesystem cache state
can substantially change elapsed time.

## Restart checks

The same Windows computer and GPU ran the following tests using Vulkan,
8,192 context tokens, original Q4_K_M GGUF files and the local multilingual
encoder. No cloud account was involved.

- `node tests/hardware/runner-memory.mjs MODEL.gguf vulkan Vulkan1` launched
  four independent command processes per model with a 384-token output
  cap. Both 4B and 9B learned an English policy, revised one record from
  31 to 47 days, displaced the source text with 16 unrelated turns and
  answered a Chinese question with 47 using semantic recall.
- `node tests/hardware/runner-cache.mjs MODEL.gguf vulkan Vulkan1` used a
  single model request per turn and a 64-token cap. Both models recovered
  755 of 792 prompt tokens after the worker PID changed. Each answered a
  different question, skipped a private turn, rebuilt a damaged cache,
  and removed its snapshot when the session was forgotten. This is a
  functional restart check. It does not measure a cold-start speedup.
