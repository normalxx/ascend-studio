# Checking local changes before approval

A local model can use an existing JavaScript test to diagnose a small
correction and test each proposed replacement before touching the file.
In a writable workspace, name both files and ask Studio to run the tests.

> Fix src/freight.mjs and run test/freight.test.mjs. Extra weight is billed
> in increments of 250 grams, rounded up.

> 修复 src/freight.mjs 的运费计算，超过首重的部分按每 250 克向上取整，运行 test/freight.test.mjs 验证。

The harness reads the source, runs the original assertions and tells the
model about failing examples and input keys missing from the implementation.
It checks each candidate in memory. A rejected candidate does not create a
checkpoint, change a file or require approval. After three unsuccessful
attempts the task stays partial. When all assertions pass, the usual diff
approval policy applies. The test file is read-only. A changed fixture
invalidates approval. Studio then reads the actual saved file again and
repeats the assertions. If the source already passes, there is no write.

## Supported tests

This offline verifier checks synchronous pure functions. For a single
source file it expects one standalone ESM module. It works with the local model path in Build or Auto.
Explicit shell commands, npm, test frameworks, unlisted files,
external imports, asynchronous tasks, hooks and browser code are
outside this verifier's scope. The example is also runnable as a Node test.

```js
import assert from 'node:assert/strict'
import test from 'node:test'
import { freight } from '../src/freight.mjs'

test('weight boundaries', () => {
  assert.equal(freight(500, 990, 300), 990)
  assert.equal(freight(501, 990, 300), 1290)
  assert.equal(freight(751, 990, 300), 1590)
})
```

Use relative `.js` or `.mjs` paths and a `.test` or `.spec` suffix
before the test extension. Each assertion calls a named import with JSON
literal arguments. The expected result is a JSON literal. Supported methods
on a default import from `node:assert/strict` are `equal`, `strictEqual`,
`deepEqual` and `deepStrictEqual`. Strict comparisons of objects or arrays
require the deep forms. Simple top-level assertions also work. A test file
is limited to 64 KiB and 64 assertions. Unsupported statements invalidate
the entire fixture. A pass only covers the supported assertions.

## Execution boundary

Acorn reads the fixture as data. Test code and package hooks are never
invoked by this verifier. The subject module runs in a separate process
inside [QuickJS WebAssembly](https://github.com/justjake/quickjs-emscripten).
The guest receives source and data with no host functions, filesystem loader,
workspace path, Node globals or network API. The parent sets a wall
timeout, limits the data sent through the pipes and aborts the child on
cancellation. QuickJS has a 16 MiB heap budget, a stack limit and an
interrupt deadline. The Node permission model is an additional precaution.
Like other native or WASM runtimes this should be kept updated. Only use
projects and dependencies you trust. No general npm test pass is implied.

The default access policy still requires approval to change code. The
workspace grant covers only the scoped edit. Read-only and text-only
requests cannot activate this repair workflow.

## Reproduce

Run setup again after updating the dependencies. The minified checks
worker is generated locally and only loaded when a check is requested.

- `node tests/integration/test-checked-edit.mjs` checks the actual WebAssembly
  verifier with a scripted loopback model. It covers unsupported imports,
  cancellation, memory-safe value conversion, an incorrect proposal,
  syntax errors, refusal, stale tests, three failed attempts and undo-free
  no-op handling.
- `node tests/hardware/checked-edit.mjs <model.gguf>` uses actual model
  inference. Set `ASCEND_DEVICE` to a device reported by the selected worker.

On a Windows x64 RTX 5060 Ti 8 GiB with Vulkan and an 8,192-token context,
Qwen3.5 4B and 9B Q4_K_M each fixed a weight-rounding bug and a refund
calculation. Both started at 3/5 assertions and passed 5/5 before approval
and after writing, then 30 additional held-out examples per task. The
driver checked exactly one approval, an unchanged fixture and a successful
rollback. The revised harness used two model requests per task. An earlier
4B run proposed three failed refund patches. None reached the workspace.
The check records are visible in the conversation and activity view.

## Multiple modules

For a local fix spanning an import boundary, list the implementation files
immediately after the edit verb, then name the tests to run.

> Fix src/items.mjs and src/order.mjs, then run test/items.test.mjs and
> test/order.test.mjs. Deduct returned units before applying the store credit.

> 请并行修复 src/items.mjs 和 src/order.mjs，运行 test/items.test.mjs 和
> test/order.test.mjs。每行只收取未退货件数的费用，抵扣金额不能使货款变成负数。

The same verifier can link up to five explicit implementation files and
three test files. Each must be at most 64 KiB, the total at most 256 KiB,
with up to 64 assertions. Keep the sources small enough for the model
window. The harness never follows an import out to an unlisted file. Every
implementation file must be reachable from a tested export. The in-memory
linker allows relative static imports and re-exports among the supplied
sources. Package imports, dynamic imports, import metadata and await are
outside this workflow. Test files are data and stay unchanged.

The first proposal can run in parallel when explicitly requested with
multiple available local models. Up to three models read a common snapshot
and receive disjoint editable files. Each can propose changes only for
its own paths. They cannot write or run project commands. The coordinator
discards an incomplete, overlapping or out-of-scope batch as a whole. It
keeps a better partial result in memory and can ask the primary model to
correct the remaining failures. The initial attempt and retries together
are limited to three rounds and the configured request budget.

All tests must pass together before one combined diff is shown. A workspace
write grant skips the dialog but still runs the checks. While publishing,
Studio excludes other Studio writers in the same workspace, re-reads the
inputs, verifies the actual saved files, and runs the assertions again.
External editors do not take this lock. On failure Studio attempts to undo
its own writes, preserving later edits and reporting unresolved conflicts.
A process crash releases the OS lock. This is not a multi-file filesystem
transaction. A sudden power loss can still leave part of a batch on disk.
Each published file has its own undo checkpoint.

To reproduce, run the unit and integration checks and then the hardware
driver with one GGUF or two. For the parallel run set `ASCEND_DEVICE` and
`ASCEND_HELPER_DEVICE` to the desired adapters of the selected backend.

```sh
node tests/unit/test-project-lock.mjs
node tests/integration/test-checked-project.mjs
node tests/hardware/checked-project.mjs MODEL.gguf [HELPER.gguf]
```

### Offline order check

A Windows run used 8,192 tokens of context and Qwen3.5 Q4_K_M through
Vulkan. The single-model runs used an RTX 5060 Ti with 8 GiB. The parallel
runs paired the 9B on that adapter with the 4B on Intel integrated graphics.
The model received the real source and failing assertion diagnostics.
Neither the reference edit nor the held-out cases were in the prompt.

| Models | Request language | Model requests | Elapsed, seconds | Overlap, seconds |
| --- | --- | ---: | ---: | ---: |
| 4B | Chinese | 1 | 2.46 | |
| 4B | English | 2 | 2.38 | |
| 9B | Chinese | 1 | 2.83 | |
| 9B | English | 1 | 1.59 | |
| 9B and 4B | Chinese | 3 | 17.46 | 2.08 |
| 9B and 4B | English | 2 | 9.89 | 0.77 |

Each row is one warm task with an automatic approval in the test driver.
Elapsed time includes the agent, verification and publication. It excludes
model startup, the independent checks and undo. The overlap measures the
two worker request intervals, not GPU kernel overlap. The small task was
faster on the discrete GPU alone. The parallel Chinese run discarded an
invalid batch, then retried with the primary model.

All six runs went from 3/10 assertions to 10/10 in memory, received one
approval and passed 10/10 again on disk. Each also passed 60 separate
order calculations on the saved code, kept both test files intact and
restored both original modules. This exercises a small synchronous module
graph. It does not establish arbitrary repository or command support.

## Undo a change, part of a file or a batch

In **Results**, open the change history of a file. Select **Undo this
change** to see its reversible sections. For files published together
choose **Undo batch**. A new file is deleted as a whole. Uncheck any file
or section to keep it, then select **Undo selected** and confirm the list.
The undo only affects workspace files. It does not erase the conversation,
rerun tests, undo external requests or promise that a partial edit builds.

Review is based on the saved checkpoint and the current files. If the file
was edited since publication, expand **View later edits** first. All
sections in that preview start unchecked, including other files in a batch. Studio disables
ambiguous overlaps and refuses to delete an edited new file. Resolve newer
Studio changes first. File changes, session changes and stale previews
invalidate the confirmation. If writing a later file or saving the session
fails, the task attempts to restore the earlier writes and reports
conflicts. A concurrent external edit or system crash can still require
manual review.

在「成果」中打开「变更」，可预览本次修改或整批文件，按文件和差异块勾选。
有后续编辑时先展开查看，整批预览默认不勾选。冲突块和修改过的新建文件
不能直接撤销。确认后仅更改文件，聊天记录保留。只撤销部分修改后建议重新验证。

For trusted project code with a native test runner, see [Project checks and reviewed repairs](project-checks.md).
