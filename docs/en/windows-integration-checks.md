# Windows integration checks

This branch is a combined review of PRs #9 through #19. Each PR targets main separately. The joint tree records conflict resolutions and two opt-in hardware exercises. Branch protection and code-owner review still apply to each PR.

## Files and tools

From the repository root, use the same staged runtime as the Windows build. The source test creates 501 CSV files in a temporary folder. The only ledger has a new random filename on each run. A correct answer must identify the source, use the listing tool, read the matching file alone and reconcile the two warehouses.

```powershell
$env:ASCEND_BACKEND = 'cuda'
$env:ASCEND_CONTEXT = '8192'
node tests/hardware/folder-reconciliation.mjs $model4
node tests/hardware/reading.mjs $model4
node tests/hardware/reading.mjs $model9
node tests/hardware/agent.mjs $model4
```

Set `$model4` and `$model9` to existing local Qwen3.5 4B and 9B GGUF files. The reading test checks that consecutive excerpts reconstruct the entire source exactly. The browser exercise uses a local checkout fixture and checks that the agent clicks the requested control exactly once.

## Installed desktop

Set `$install` to an isolated Windows x64 installation from this tree. Run these commands from the repository root. The installed runtime supplies Node, Electron, Playwright and the model workers. No external model account is required.

```powershell
$node = Join-Path $install 'resources/runtime/node/node.exe'
& $node tests/hardware/windows-installed.mjs --install $install --verify
& $node tests/hardware/windows-dual-review.mjs $install $model4 $model9 zh
& $node tests/hardware/windows-dual-review.mjs $install $model4 $model9 en
```

The dual-model checks use two CPU workers at 8,192 tokens each. They run in a temporary offline profile, choose a local pair, send a task through the composer and inspect the grouped approval before saving. The task must pass a saved-file retest and 60 additional cases, restore both original files from the UI and unload both models. The optional `ASCEND_TEST_CAPTURES` environment variable selects a folder for screenshots.

Inspect the generated screenshots before sharing. They may show local model filenames. Model outputs can vary across builds, quantizations and operating systems. These checks evaluate the complete workflow.
