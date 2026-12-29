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
