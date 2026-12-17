import { platform } from '../../platform/index.mjs'
import { join } from 'node:path'
import { mkdir, writeFile } from 'node:fs/promises'
import { RpcProcess } from '../../core/rpc.mjs'
import { runtimeEnv } from './adapters.mjs'

export async function openCode({
  runtime,
  directory,
  context,
  endpoint,
  workspace,
  nativeId,
  servers,
  notify,
  ask,
  max = 2048,
}) {
  const env = runtimeEnv(runtime)
  for (const key in env) if (/^OPENCODE_/i.test(key)) delete env[key]
  for (const name of ['data', 'config', 'cache', 'state']) {
    const folder = join(directory, name)
    await mkdir(folder, { recursive: true })
    env['XDG_' + name.toUpperCase() + '_HOME'] = folder
  }
  const provider = 'ascend-local'
  const mcp = {}
  for (const item of servers.filter((s) => s.enabled)) {
    const { command, args = [], env = {}, name, url, bearerEnv } = item
    mcp[name] =
      item.transport === 'stdio'
        ? {
            type: 'local',
            command: [command, ...args],
            environment: env,
            protocol: 'legacy',
            codemode: false,
            timeout: {
              startup: 30000,
              catalog: 30000,
              execution: (item.timeout ?? 60) * 1000,
            },
          }
        : { type: 'remote', url, protocol: 'legacy', codemode: false }
    if (bearerEnv)
      throw Error(
        'OpenCode 不支持此 Bearer MCP 配置。请选择 Studio 或关闭该服务。',
      )
  }
  const rule = (action, effect = 'ask') => ({ action, resource: '*', effect })
  const config = {
    update: 'disable',
    share: 'disabled',
    websearch: false,
    lsp: false,
    model: provider + '/model',
    enabled_providers: [provider],
    providers: {
      [provider]: {
        name: 'Ascend Studio',
        package: '@opencode/ai/providers/openai-compatible',
        settings: { baseURL: endpoint },
        models: {
          model: {
            modelID: 'ascend-local',
            name: 'Studio',
            capabilities: { tools: true, input: ['text'], output: ['text'] },
            limit: { context, output: max },
          },
        },
      },
    },
    policies: [
      rule('provider.use', 'deny'),
      { action: 'provider.use', resource: provider, effect: 'allow' },
    ],
    mcp: { servers: mcp },
    permissions: [
      rule('execute', 'deny'),
      rule('edit'),
      rule('shell'),
      rule('external_directory'),
      ...Object.keys(mcp).map((name) => rule(name + '_*')),
    ],
  }
  env.OPENCODE_CONFIG = join(directory, 'opencode.json')
  await writeFile(env.OPENCODE_CONFIG, JSON.stringify(config, null, 2))
  for (const item of [
    'AUTOUPDATE',
    'MODELS_FETCH',
    'DEFAULT_PLUGINS',
    'LSP_DOWNLOAD',
    'PROJECT_CONFIG',
    'CLAUDE_CODE',
    'FREE_MODELS',
  ])
    env['OPENCODE_DISABLE_' + item] = '1'
  env.OPENCODE_CONFIG_PROJECT_DISABLE = '1'
  env.OPENCODE_RIPGREP_PATH = join(runtime, 'tools', platform.executable('rg'))
  return acpClient({
    file: join(runtime, 'opencode', platform.executable('opencode')),
    args: ['acp'],
    env,
    workspace,
    nativeId,
    notify,
    ask,
    servers: [],
  })
}
export async function externalAcp({
  runtime,
  workspace,
  endpoint,
  nativeId,
  servers,
  notify,
  ask,
  modelId = 'ascend-local',
  extension,
}) {
  const { file, args } = extension
  if (
    !(await ask({
      title: '运行外部 Agent · ' + extension.label,
      detail: [
        file,
        JSON.stringify(args),
        workspace,
        '此程序将使用当前用户权限。请确认信任此程序。程序可独立访问文件或网络，可能使用自己的模型配置。',
      ].join('\n'),
    }))
  )
    throw Error('已取消启动外部 Agent。')
  const env = {
    ...runtimeEnv(runtime),
    OPENAI_BASE_URL: endpoint,
    OPENAI_API_KEY: 'local-loopback',
    OPENAI_MODEL: modelId,
  }
  const params = args.map((a) =>
    a.replaceAll('{base_url}', endpoint).replaceAll('{model}', () => modelId),
  )
  const mcp = servers
    .filter((s) => s.enabled)
    .map((s) => {
      if (s.bearerEnv)
        throw Error('外部 ACP 不传入 Bearer 凭据，请关闭此 MCP。')
      return s.transport === 'stdio'
        ? {
            name: s.name,
            command: s.command,
            args: s.args ?? [],
            env: Object.entries(s.env ?? {}).map(([name, value]) => ({
              name,
              value,
            })),
          }
        : { type: 'http', name: s.name, url: s.url, headers: [] }
    })
  return acpClient({
    file,
    args: params,
    env,
    workspace,
    nativeId,
    notify,
    ask,
    servers: mcp,
  })
}
async function acpClient({
  file,
  args,
  env,
  workspace,
  nativeId,
  notify,
  ask,
  servers,
}) {
  let replay = !!nativeId
  const names = new Map()
  const rpc = new RpcProcess(
    file,
    args,
    { cwd: workspace, env },
    (method, p) => {
      const u = p?.update
      if (replay || method !== 'session/update' || !u) return
      if (
        u.sessionUpdate === 'agent_message_chunk' &&
        u.content?.type === 'text'
      )
        notify({ type: 'agent:delta', delta: u.content.text })
      if (
        u.sessionUpdate === 'tool_call' ||
        u.sessionUpdate === 'tool_call_update'
      ) {
        if (u.title) names.set(u.toolCallId, u.title)
        notify({
          type: 'agent:tool',
          id: u.toolCallId,
          name: names.get(u.toolCallId) ?? 'ACP',
          status: u.status ?? 'running',
          message: JSON.stringify(
            u.rawOutput ?? u.rawInput ?? u.content ?? '',
          ).slice(0, 8000),
        })
      }
      if (u.sessionUpdate === 'plan')
        notify({
          type: 'agent:plan',
          steps: (u.entries ?? []).map((e) => ({
            text: e.content,
            status: e.status,
          })),
        })
    },
    async (method, p) => {
      if (method !== 'session/request_permission')
        return { outcome: { outcome: 'cancelled' } }
      const yes = await ask({
        title: p.toolCall.title ?? 'ACP',
        detail: JSON.stringify(p.toolCall.rawInput ?? p.toolCall).slice(
          0,
          8000,
        ),
      })
      const option = p.options.find(
        (o) => o.kind === (yes ? 'allow_once' : 'reject_once'),
      )
      return {
        outcome: option
          ? { outcome: 'selected', optionId: option.optionId }
          : { outcome: 'cancelled' },
      }
    },
  )
  try {
    const init = await rpc.call(
      'initialize',
      {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: 'ascend-studio', version: '0.3.0' },
      },
      60000,
    )
    if (
      servers.some((x) => x.type === 'http') &&
      !init.agentCapabilities?.mcpCapabilities?.http
    )
      throw Error('此外部 Agent 未声明 HTTP MCP 支持。')
    const setup = { cwd: workspace, mcpServers: servers }
    if (nativeId && !init.agentCapabilities?.loadSession)
      throw Error('当前 ACP Agent 不支持恢复。请从消息创建分支。')
    const sess = nativeId
      ? await rpc.call('session/load', { ...setup, sessionId: nativeId }, 60000)
      : await rpc.call('session/new', setup, 60000)
    replay = false
    const id = nativeId || sess.sessionId
    return {
      id,
      run: async (text) => {
        const r = await rpc.call(
          'session/prompt',
          { sessionId: id, prompt: [{ type: 'text', text }] },
          1800000,
        )
        if (r.stopReason === 'cancelled') return { status: 'interrupted' }
        if (r.stopReason !== 'end_turn') throw Error('ACP · ' + r.stopReason)
        return { status: 'completed' }
      },
      cancel: async () =>
        rpc.send({ method: 'session/cancel', params: { sessionId: id } }),
      close: () => rpc.close(),
    }
  } catch (error) {
    await rpc.close()
    throw Error(error.message + ' ' + rpc.stderr.slice(-500))
  }
}
