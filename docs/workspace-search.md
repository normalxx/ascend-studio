# Workspace navigation and local edits

Use **Files** in the dock to select **Text**, **Files**, or **Symbols**. Press Enter to search the workspace or switch to the current folder. Select a match to open its line. Go back to keep the query and the page. Symbol results are declaration hints based on a bounded line of source. Use Text to cross-check references.

The agent's `search_text` accepts `kind` (`text`, `file`, or `symbol`), a literal `query`, an optional relative folder `path`, and one-based `start` and `limit`. The workspace MCP provides `find_files`, `text_search` and `find_symbols`. For compatibility, `find_files` returns a list of paths. Text and symbol replies also report skipped files, truncation, and the next offset when present. The default search is case-insensitive. File mode accepts `*` to list all matching paths.

Search reads nested `.gitignore` files and omits generated directories, protected names and links. Text and symbol search process UTF-8 source files up to 256 KiB, at most 64 MiB per query. The walker bounds each scan to 24,000 entries, 12,000 candidate files and 4,096 directories. Narrow the folder for larger trees. The index revalidates file identity and timestamps and stores redacted snippets and definitions in memory. It never writes project content to an index on disk. Closing Files releases the dock's index. Ignore rules are a search filter. Explicitly reading a named file still uses the workspace access policy.

A narrow request such as “Only edit function sumCents. Do not modify anything else.” can propose **one** reviewed patch to an existing top-level JavaScript function. The agent must first read the target. Studio compares both syntax trees and the text around the function body. A stale file, ambiguous match, human veto, or read-only session blocks the change. This guarded path also requires a diff review in full access. It does not grant a shell, external tools or file creation. Other languages and more complex scope restrictions may need a manual review or a clearer request.

## Reproduction

Run `node tests/integration/test-navigation.mjs` and `node tests/integration/test-function-review.mjs` after setup. For a real model use `node tests/hardware/navigation.mjs path/to/chat.gguf` with a local Vulkan worker (Metal on macOS). Set `ASCEND_DEVICE` for a specific adapter. Only the disposable project diff is approved by the test. The independent checks run under Node permissions.

On Windows with an RTX 5060 Ti (8 GiB), Vulkan and an 8,192-token context, Qwen3.5-4B and 9B Q4_K_M independently located the billing function among 1,201 files, ignored a duplicate, applied a reviewed fix, passed six held-out calculations and restored the original file. The timed task took about 10 seconds per model after loading. This is a functional check on one project, not a general coding benchmark.
