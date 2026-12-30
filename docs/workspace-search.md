# Workspace navigation and local edits

Use **Files** in the dock to select **Text**, **Files**, or **Symbols**. Press Enter to search the workspace or switch to the current folder. Select a match to open its line. Go back to keep the query and the page. Symbol results are declaration hints based on a bounded line of source. Use Text to cross-check references.

The agent's `search_text` accepts `kind` (`text`, `file`, or `symbol`), a literal `query`, an optional relative folder `path`, and one-based `start` and `limit`. The workspace MCP provides `find_files`, `text_search` and `find_symbols`. For compatibility, `find_files` returns a list of paths. Text and symbol replies also report skipped files, truncation, and the next offset when present. The default search is case-insensitive. File mode accepts `*` to list all matching paths.

Search reads nested `.gitignore` files and omits generated directories, protected names and links. Text and symbol search process UTF-8 source files up to 256 KiB, at most 64 MiB per query. The walker bounds each scan to 24,000 entries, 12,000 candidate files and 4,096 directories. Narrow the folder for larger trees. The index revalidates file identity and timestamps and stores redacted snippets and definitions in memory. It never writes project content to an index on disk. Closing Files releases the dock's index. Ignore rules are a search filter. Explicitly reading a named file still uses the workspace access policy.

A narrow request such as “Only edit function sumCents. Do not modify anything else.” can propose **one** reviewed patch to an existing top-level JavaScript function. The agent must first read the target. Studio compares both syntax trees and the text around the function body. A stale file, ambiguous match, human veto, or read-only session blocks the change. This guarded path also requires a diff review in full access. It does not grant a shell, external tools or file creation. Other languages and more complex scope restrictions may need a manual review or a clearer request.

See [Local ledger comparison](local-ledgers.md) for a two-file offline task using column selection, exact totals and grouped undo.

## Reproduction

Run `node tests/integration/test-navigation.mjs` and `node tests/integration/test-function-review.mjs` after setup. For a real model use `node tests/hardware/navigation.mjs path/to/chat.gguf` with a local Vulkan worker (Metal on macOS). Set `ASCEND_DEVICE` for a specific adapter. Only the disposable project diff is approved by the test. The independent checks run under Node permissions.

On Windows with an RTX 5060 Ti (8 GiB), Vulkan and an 8,192-token context, Qwen3.5-4B and 9B Q4_K_M independently located the billing function among 1,201 files, ignored a duplicate, applied a reviewed fix, passed six held-out calculations and restored the original file. The timed task took about 10 seconds per model after loading. This is a functional check on one project, not a general coding benchmark.

## Live tools and context use

Studio keeps the full tool list outside the prompt. It ranks compatible
definitions against the question and current observations, then supplies
a bounded subset with intact argument schemas. An explicit search can
retrieve omitted tools. A ranking is never permission to make a call.

When a server changes its tool list, Studio invalidates pending approvals
for the old definitions and reads a complete new list. It discards partial
pages on a revision change. A duplicate name or a failed refresh withdraws
that server's tools. A late approval cannot authorize a replacement. A
disconnect does not automatically reconnect or repeat a dispatched action.
After a confirmed operation, an unrecognized name can prompt one fresh model
selection from available tools. Studio never translates an invented name
directly into an action.

The work panel separates the estimated definition budget from the cost
measured by the local tokenizer. That measurement compares the same prompt
with and without tools and includes template instructions. An unchanged
Qwen prefix can reuse the measurement within a turn. Other providers may
only report an estimate. This is independent of KV reuse, which requires
matching cached token IDs in the engine.

### Checks

- `node tests/integration/test-live-mcp.mjs` uses an actual stdio server,
  including changes and a disconnect during approval.
- `node tests/integration/test-tool-meter.mjs` checks the tokenizer delta,
  history changes, an oversized definition and estimation fallback.
- `node tests/integration/test-kit.mjs` tests retrieval over 106 definitions.
  At both 1,100 and 3,100 estimated tokens the expected tool ranked first
  for 162/162 English and Chinese development queries. These queries were
  used to tune ranking, so this measures regressions, not general accuracy.
- Run `node tests/hardware/agent.mjs <chat.gguf>` with Chrome, the browser
  runtime and the desired `ASCEND_BACKEND`, `ASCEND_DEVICE` and
  `ASCEND_CONTEXT`. This uses an isolated browser session and a loopback
  page. Its approval callback allows the test snapshot and the specified
  click. The agent must read, click once, re-read, use the calculator and
  report 243. A local arithmetic correction does not count as a tool call.

On Windows with discrete Vulkan (RTX 5060 Ti, 8 GiB), both Qwen3.5-4B and
9B Q4_K_M passed both settings. The table shows the first prompt's tool
budget and the second prompt's actual engine cache hit.

| Context | Selected / browser tools | Estimate | Measured | Matched / input |
| ---: | ---: | ---: | ---: | ---: |
| 8,192 | 9 / 54 | 2,604 | 1,740 | 2,045 / 2,167 |
| 32,768 | 9 / 54 | 2,941 | 1,934 | 2,239 / 2,361 |

The 4B model needed an arithmetic correction on the shorter context in
one run. No external site, account, microphone or personal page was used.

## One-file corrections

For a local model, an explicit request to fix a single identified source file
can use a smaller tool set. For example, "Fix the reversed discount sign in
src/totals.js. Leave the rest unchanged." Studio offers just `read_file` and
`replace_text`. It does not start external servers for this route.

The agent must read the file in an earlier turn and propose one unique
replacement. Studio checks the revision, applies the current access policy
and re-reads the entire file after the change. Progress follows those actual
events. A denied edit, changed source or failed readback cannot become a
completed correction. A readback verifies file contents only. It does not
execute the program or test the behavior.

Requests involving multiple files, separate tests, search, planning or
external tools use the regular tool loop. Text-only, read-only and scoped
function-review requests retain their existing restrictions.

### End-to-end verification with the CLI

On a Windows x64 host, an 8 GiB RTX 5060 Ti and the 8,192-token Qwen3.5
Q4_K_M Vulkan worker, the same reviewed invoice correction required seven
model requests before and three with this route. Both exercise the same
single-function edit, five held-out cases and rollback in a fresh process.

| Model | Prompt tokens summed across turns | Verified reuse on new route | First tool, new route | Task elapsed |
| --- | ---: | ---: | ---: | ---: |
| 4B | 6,803 → 1,449 | 954 | 1.64 s | 6.70 → 3.59 s |
| 9B | 6,831 → 1,449 | 954 | 1.76 s | 8.95 → 4.93 s |

One run per configuration, after weight loading and with immediate fixture
approval. A separate CUDA run of the new route completed in 2.36 s (4B) and
3.75 s (9B). Real elapsed time also depends on review speed, startup, system
load and output length. With the local agent CLI installed, run
`node tests/hardware/runner.mjs --gguf FILE --backend vulkan --device ID`.

For a standalone JavaScript function with an existing fixture, see
[local checks before writing](checked-edit.md).
