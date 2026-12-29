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

This is a small offline verifier for synchronous pure functions in one
standalone ESM file. It works with the local model path in Build or Auto.
Explicit shell commands, npm, test frameworks, multiple implementation
files, external imports, asynchronous tasks, hooks and browser code are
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
The guest receives source and data with no host functions, module loader,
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
