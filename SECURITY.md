# Security

For a security issue, use [private vulnerability reporting](https://github.com/normalxx/ascend-studio/security/advisories/new). Include the version, the affected boundary and a minimal example with synthetic inputs. Please keep sensitive reports out of public discussions, issues and pull requests.

- Use a disposable workspace to evaluate an unfamiliar repository. Review diffs and execution requests before approving them.
- Install trusted clients and MCP servers only. They run as your OS user. Temporary directories and text-only prompts do not guarantee system isolation.
- Keep API keys in your environment or in the local credential store. Never put them in URLs, screenshots, command arguments or Git.
- A loopback server may forward requests elsewhere. Verify what the service does before connecting. Disconnecting a chat does not revoke an API key.
- Treat `Ascend-data` as private. Display redaction cannot guarantee that project content, credentials or third-party output are safe to share.

安全问题请使用上方私密报告入口。复现时使用虚构数据，请勿在公开帖子里附真实日志或凭据。
