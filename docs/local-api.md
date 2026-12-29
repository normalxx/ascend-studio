# Connecting to a second local Studio process

For the Chat Completions and Responses profiles at a loopback `/v1` URL,
Studio can lower the prompt budget to the actual working context exposed
by a local server's `/props`. The metadata request carries no credential
and cannot follow redirects.

The `ascend-local` model on an Ascend graph server that explicitly advertises
`prompt_cache_key: "memory-v1"` can also reuse the current conversation
prefix. A temporary key separates the session, connection, access scope
and agent. A different client process generates a different key. Verification
and scratch requests receive no conversation key. This never requests disk
storage. Set `ASCEND_API_PREFIX=0` on the client to disable the optimization.
The client strips any model-supplied key and retention request. Other services
do not need this extension.

Run `node tests/integration/test-local-prefix.mjs` to check both protocols
against an isolated local server. The test exercises capability changes,
unknown endpoints, permission changes, scratch requests, invalid keys
and opt-out. A matching key does not prove a hit. Use the upstream usage
counters to check reused tokens.

## 连接另一个本地 Studio 服务

把本机服务的 `/v1` 地址和 `ascend-local` 填入模型空间，选择 Chat Completions
或 Responses。Studio 会向本机的 `/props` 查询实际上下文，不会附带密钥或跟随跳转。
只在服务明确声明支持时，对当前会话的最终回答启用临时前缀复用。

切换连接、会话、访问权限或智能体后，缓存键会变化。检查和草稿阶段不带会话键，
也不申请磁盘保存。设置环境变量 `ASCEND_API_PREFIX=0` 可以关闭本机客户端的这项优化。
以服务端实际返回的命中数为准。

## Responses tool batches

For a Responses API profile the relay can read JSON from a server that
ignores the streaming flag. In streaming mode it forwards text while
holding function calls until the terminal response. The terminal output
must agree with the streamed function names, item IDs, call IDs, positions
and arguments. The relay validates the entire batch against the tools
advertised for that request before releasing it to the SDK. Use the
[Responses event format](https://developers.openai.com/api/reference/resources/responses/streaming-events/)
and [function call events](https://developers.openai.com/api/docs/guides/function-calling).
Only declared functions are executable, with at most 48 in a batch.
A provider-hosted tool, namespace or custom tool is outside this adapter.

A disconnect, a malformed argument, truncated tool output or a changed
terminal call rejects the entire batch. Incomplete text without calls
keeps the provider status. The integration test
`node tests/integration/test-response-stream.mjs` drives the real agent SDK
against a loopback fixture, including cancellation and reverse-order results.

Responses 协议会实时转发正文，等收到完整终态并逐项核对参数、调用 ID 和工具定义，
才允许整批交给执行端。工具流半途断开、参数重复、终态前后不符或输出触顶时，
本批次不执行。只含正文的截断仍保留服务端报告的状态。

## Native streaming providers

The relay validates [Anthropic Messages](https://platform.claude.com/docs/en/build-with-claude/streaming)
and [Gemini function calls](https://ai.google.dev/gemini-api/docs/function-calling)
before a provider SDK can repair or dispatch them. Text may appear before the
batch. Calls wait for a matching Messages stop reason and message stop, or
a single Gemini candidate with a final STOP and a clean end to its stream.
Only complete function parts are accepted. Partial arguments, duplicate
keys or IDs, tool names outside the declared set and truncated batches fail
without handing any of the calls to the agent. Native server-executed tools
are outside this adapter. A valid JSON reply to a streaming request is
translated into the SDK's event format. Responses text ending in a final
aggregate gets only the missing suffix.

Run `node tests/integration/test-native-frames.mjs` to exercise the actual
agent SDK with local HTTP fixtures. The fixture uses temporary files and
no provider account. The tests validate protocol behavior, not remote
service availability or account entitlements.

Anthropic 和 Gemini 连接会在本地核对工具声明、完整参数、调用 ID 和结束状态。
普通文字可即时显示，工具调用须整批通过才交给 Agent。服务只返回 JSON 时也能
正常显示。回归测试使用本机回环服务和临时工作区，不消耗真实账号额度。
