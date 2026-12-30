# Local ledger comparison · 离线双表对账

With a local model selected, try a request such as

> Reconcile orders.csv and paid.tsv by order ID and amount. Save results.csv and summary.md.

> 请对账 orders.csv 和 paid.tsv，按单号核对金额，列出缺失、重复、异常和差额，导出 results.csv 和 summary.md。

Name the two workspace inputs first, then the new outputs. Quote paths containing spaces.
A read-only request can omit the output names. Desktop and agent use the same
project checks. The local flow gives a chat model only the request and candidate
column names. It validates the four selected headers against both files. If a key or
amount remains ambiguous, name the exact column on each side. The tool result
is private context and the local comparison skips automatic learning for this turn.
The local flow runs without Python or an external MCP process. An enabled workspace
MCP server also exposes the read-only `csv_reconcile` tool to other clients.
MCP callers receive the requested exceptions, so review the destination before
enabling a remote model.

## Rules

- Two UTF-8 files, each up to 256 KiB, 128 columns and 20,000 data rows.
  TSV uses tabs. CSV uses commas. Double quoted fields can contain line breaks and doubled quotes.
  Row references are physical source lines, starting at 1. Omitted blank lines still count.
  Reject broken quoting, duplicate column names and inconsistent row lengths.
- Require a single unit. With recognized currency columns, both inputs must have one
  such column and the same three-letter code throughout. Without a column, check
  the unit yourself. There is no exchange-rate conversion.
- Keys are case-sensitive strings. Never strip leading zeroes. Reject empty,
  padded, overlong or formula-like keys. Duplicate groups require review even
  when both sides sum to the same amount. Invalid cells take precedence.
- Use signed decimal strings with up to two fractional digits and optional
  thousands separators. Compute with integer hundredths. Formula cells are inert
  and are never evaluated. Invalid amounts are excluded, not estimated.
- A paired difference is available only for a valid, unique pair. The
  difference between both source totals must equal the sum of paired
  differences and the remaining known difference. Count every input row.
- The Markdown report includes source hashes, selected columns, totals and physical lines.
  CSV includes each group, duplicate flags, source lines, invalid amount lines
  and the one-to-one difference where available. Keys use the literal prefix
  `ID ` to preserve leading zeroes in spreadsheet apps. Import very long
  decimal columns as text to preserve precision. Source formulas and unrelated
  columns are never copied. Review the original for invalid keys.
- Saving creates only the named files. In approval mode, review both diffs
  together. Full workspace access skips the dialog. Re-read both inputs under
  the workspace write lock, then re-read the outputs and compare against a
  fresh calculation before reporting success. Changes have a shared undo group.
  Existing outputs are never replaced. Split large reports that exceed the
  88,000-byte review budget. Files with different currencies, grouped partial
  payments and XLSX formulas need separate handling.

## Reproduce

Run `node tests/unit/test-ledgers.mjs`, `node tests/integration/test-ledgers.mjs`,
`node tests/integration/test-kit.mjs`, then
`node tests/hardware/ledgers.mjs path/to/chat.gguf`.
Set `ASCEND_BACKEND` and `ASCEND_DEVICE` to the tested worker and adapter.

On Windows x64, Vulkan on an RTX 5060 Ti with 8 GiB and an 8,192-token
context, both Qwen3.5-4B and 9B Q4_K_M completed both language variants.
Each used one schema selection request and one approval for two files.
The data includes a quoted multiline field, a negative refund, a cent
difference, missing and duplicate keys, and invalid cells. The test
checks all 17 rows, 10 groups and seven exception groups, then removes
both generated files through the undo API and compares the sources
byte-for-byte. No real account, customer data or cloud inference is used.

## 中文说明

选本地模型，先写两份输入文件名，再写要新建的 CSV、Markdown 文件名。
不指定输出可以只看结果。模型只负责识别列名，具体金额按整数分核算。
金额无效的记录不计入合计。缺失、重复、公式式单号都需要核对，不能直接抵消。
请确认两份文件使用同一币种。报告会标出来源行、金额差额和文件摘要。
审批模式一次查看全部差异。保存时重新读取输入和输出，发现冲突会停下或回滚。
工作区完全访问沿用当前会话授权。只读模式不会写入，已有报告也不会被覆盖。
