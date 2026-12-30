import { platform } from '../../platform/index.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { RpcProcess } from '../../core/rpc.mjs'

const source = dirname(fileURLToPath(import.meta.url))
const q = JSON.stringify
const noAccount = 'local-loopback'
const inlineObject = (value) =>
  `{ ${Object.entries(value ?? {})
    .map(([key, item]) => `${q(key)} = ${q(item)}`)
    .join(', ')} }`

export function runtimeEnv(runtime) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !/(?:_API_KEY|_SECRET_ACCESS_KEY|_ACCESS_TOKEN)$/i.test(key) &&
        !/^(OPENAI_API_KEY|OPENAI_BASE_URL|DEEPSEEK_API_KEY|DSH_HOME|CODEX_HOME|CODEX_WINDOWS_REGISTERED_CORE|ELECTRON_RUN_AS_NODE)$/i.test(
          key,
        ),
    ),
  )
  const key =
    Object.keys(env).find((name) => name.toLowerCase() === 'path') ?? 'PATH'
  env[key] = [dirname(platform.nodePath(runtime)), join(runtime, 'tools'), env[key]]
    .filter(Boolean)
    .join(delimiter)
  const bypass =
    Object.keys(env).find((name) => name.toLowerCase() === 'no_proxy') ??
    'NO_PROXY'
  env[bypass] = ['127.0.0.1', 'localhost', '::1', env[bypass]]
    .filter(Boolean)
    .join(',')
  return env
}

export function browserEntry(
  runtime,
  state,
  channel = platform.defaultBrowser,
  storage = false,
) {
  return {
    name: 'browser',
    transport: 'stdio',
    enabled: true,
    command: platform.nodePath(runtime),
    args: [
      join(runtime, 'browser', 'node_modules', '@playwright', 'mcp', 'cli.js'),
      '--browser',
      channel,
      '--isolated',
      // Windows SSH jobs run outside the interactive desktop. Accelerated
      // Canvas2D can read back correctly but capture as a blank viewport.
      ...(process.platform==='win32' && process.env.SSH_CONNECTION &&
        ['chrome','msedge','chromium'].includes(channel)
        ? ['--config',join(source,'windows-canvas.json')] : []),
      '--headless',
      '--output-dir',
      join(state, 'browser'),
      '--caps',
      'pdf,testing,vision,devtools,network' +
        (storage ? ',storage,config' : ''),
    ],
  }
}

function codexToml(endpoint, context, servers) {
  const root = [
    'model = "ascend-local"',
    'model_provider = "ascend"',
    `model_context_window = ${context}`,
    'disable_response_storage = true',
    'check_for_update_on_startup = false',
    'web_search = "disabled"',
    'mcp_oauth_credentials_store = "file"',
    `model_instructions_file = ${q(join(source, 'agent-instructions.md'))}`,
    'approval_policy = "on-request"',
    'sandbox_mode = "workspace-write"',
    'model_reasoning_effort = "none"',
    '[windows]',
    'sandbox = "unelevated"',
    '[model_providers.ascend]',
    'name = "Ascend Studio"',
    `base_url = ${q(endpoint)}`,
    'wire_api = "responses"',
    'requires_openai_auth = false',
    'supports_websockets = false',
  ]
  for (const row of servers.filter((row) => row.enabled)) {
    root.push(
      `[mcp_servers.${q(row.name)}]`,
      `tool_timeout_sec = ${row.timeout ?? 60}`,
      'startup_timeout_sec = 25',
    )
    if (row.transport === 'stdio') {
      root.push(
        `command = ${q(row.command)}`,
        `args = ${q(row.args ?? [])}`,
        `env = ${inlineObject(row.env)}`,
      )
    } else {
      root.push(`url = ${q(row.url)}`)
      if (row.bearerEnv) root.push(`bearer_token_env_var = ${q(row.bearerEnv)}`)
    }
  }
  return root.join('\n') + '\n'
}

export async function openCodex(options) {
  const {
    runtime,
    directory,
    endpoint,
    context,
    servers,
    workspace,
    notify,
    ask,
  } = options
  await mkdir(directory, { recursive: true })
  await writeFile(
    join(directory, 'config.toml'),
    codexToml(endpoint, context, servers),
  )
  let turn, settle, rejectTurn
  const rpc = new RpcProcess(
    join(runtime, 'codex', 'bin', platform.executable('codex')),
    ['app-server', '--listen', 'stdio://'],
    {
      cwd: workspace,
      env: { ...runtimeEnv(runtime), CODEX_HOME: directory },
    },
    (method, data) => {
      if (method === 'turn/plan/updated')
        notify({
          type: 'agent:plan',
          steps: (data.plan ?? []).map((item) => ({
            text: item.step,
            status: item.status,
          })),
        })
      if (method === 'thread/tokenUsage/updated' && data.tokenUsage?.last)
        notify({
          type: 'agent:usage',
          input: data.tokenUsage.last.inputTokens,
          output: data.tokenUsage.last.outputTokens,
          cached: data.tokenUsage.last.cachedInputTokens,
        })
      if (method === 'turn/started') turn = data.turn?.id
      if (method === 'item/agentMessage/delta')
        notify({ type: 'agent:delta', delta: data.delta })
      if (method === 'item/started' || method === 'item/completed') {
        const item = data.item
        if (
          item?.type &&
          !['agentMessage', 'userMessage', 'reasoning'].includes(item.type)
        ) {
          notify({
            type: 'agent:tool',
            id: item.id,
            name: item.tool ?? item.server ?? item.type,
            status:
              method === 'item/started'
                ? 'running'
                : (item.status ?? 'completed'),
            message:
              item.aggregatedOutput ??
              (item.result || item.error
                ? JSON.stringify(item.result ?? item.error).slice(0, 8000)
                : item.command),
          })
        }
      }
      if (method === 'turn/completed' && settle) {
        const status = data.turn?.status
        settle({ status, error: data.turn?.error?.message })
        settle = null
        rejectTurn = null
        turn = null
      }
      if (method.startsWith('mcpServer/'))
        notify({ type: 'mcp:update', method, data })
    },
    async (method, params) => {
      if (method === 'item/permissions/requestApproval')
        return { permissions: {}, scope: 'turn' }
      if (method === 'item/tool/requestUserInput') {
        const result = await ask({
          method,
          title: 'Codex 请求输入',
          questions: params.questions,
        })
        return {
          answers: Object.fromEntries(
            (result?.content?.answers ?? []).map((row) => [
              row.id,
              {
                answers: [...row.selected, ...(row.custom ? [row.custom] : [])],
              },
            ]),
          ),
        }
      }
      const choice = await ask({
        method,
        title: params?.title ?? params?.command ?? params?.serverName ?? method,
        detail:
          params?.reason ??
          params?.grantRoot ??
          params?.message ??
          params?.prompt ??
          '',
        ...(method.startsWith('mcpServer/')
          ? { schema: params?.requestedSchema, url: params?.url }
          : {}),
      })
      if (method.startsWith('mcpServer/'))
        return {
          action: choice ? 'accept' : 'decline',
          content: choice?.content ?? null,
        }
      return { decision: choice ? 'accept' : 'decline' }
    },
  )
  rpc.onClose = (error) => {
    if (rejectTurn) rejectTurn(error)
  }
  try {
    await rpc.call('initialize', {
      clientInfo: {
        name: 'ascend-studio',
        title: 'Ascend Studio',
        version: '0.3.0',
      },
      capabilities: { experimentalApi: true },
    })
    rpc.send({ method: 'initialized' })
    const input = {
      cwd: workspace,
      model: 'ascend-local',
      modelProvider: 'ascend',
    }
    const reply = options.nativeId
      ? await rpc.call('thread/resume', {
          ...input,
          threadId: options.nativeId,
        })
      : await rpc.call('thread/start', {
          ...input,
          approvalPolicy: 'on-request',
          sandbox: 'workspace-write',
        })
    const id = reply.thread.id
    return {
      id,
      async run(text) {
        if (settle) throw new Error('当前会话有任务正在执行。')
        let completion = new Promise((resolve, reject) => {
          settle = resolve
          rejectTurn = reject
        })
        completion.catch(() => {})
        try {
          const started = await rpc.call('turn/start', {
            threadId: id,
            input: [{ type: 'text', text, text_elements: [] }],
          })
          if (settle) turn = started.turn.id
          return await completion
        } catch (error) {
          settle = null
          rejectTurn = null
          turn = null
          throw error
        }
      },
      cancel: () =>
        turn
          ? rpc
              .call('turn/interrupt', { threadId: id, turnId: turn })
              .catch(() => {})
          : Promise.resolve(),
      status: () =>
        rpc.call('mcpServerStatus/list', { threadId: id, limit: 100 }),
      oauth: (name) =>
        rpc.call(
          'mcpServer/oauth/login',
          { name, threadId: id, timeoutSecs: 110 },
          50_000,
        ),
      close: () => rpc.close(),
    }
  } catch (error) {
    await rpc.close()
    throw error
  }
}

export async function openDeepSeek(options) {
  const {
    runtime,
    directory,
    endpoint,
    context,
    servers,
    workspace,
    notify,
    ask,
  } = options
  await mkdir(directory, { recursive: true })
  const patch = join(directory, 'studio.patch.yml')
  const provider = {
    displayName: 'Ascend Studio',
    api: 'openai-completions',
    baseURL: endpoint,
    apiKeyEnv: 'ASCEND_LOOPBACK_CLIENT',
    compat: { maxTokensField: 'max_tokens' },
    models: [
      {
        id: 'ascend-local',
        name: 'Ascend model',
        contextWindow: context,
        maxTokens: options.max ?? 2048,
        input: ['text'],
      },
    ],
  }
  const plugins = []
  for (const row of servers.filter((row) => row.enabled)) {
    const config = {
      serverName: row.name,
      transport: row.transport,
      toolCallTimeoutMs: (row.timeout ?? 60) * 1000,
    }
    if (row.transport === 'stdio')
      Object.assign(config, {
        command: row.command,
        args: row.args ?? [],
        env: row.env ?? {},
      })
    else
      Object.assign(config, {
        url: row.url,
        ...(row.bearerEnv
          ? {
              expandTemplates: true,
              headers: {
                Authorization: `Bearer \${credential:${row.bearerEnv}}`,
              },
            }
          : {}),
      })
    plugins.push({
      id: `studio-mcp-${row.name}`,
      name: '@deepseek-ai/dsh-mcp-client',
      config,
    })
  }
  await writeFile(
    patch,
    JSON.stringify(
      [
        { id: 'llm-pi-ai', config: { providers: { ascend: provider } } },
        ...(plugins.length ? [{ insert: plugins }] : []),
      ],
      null,
      2,
    ),
  )
  const rpc = new RpcProcess(
    platform.nodePath(runtime),
    [join(source, 'deepseek-worker.mjs')],
    {
      cwd: workspace,
      env: {
        ...runtimeEnv(runtime),
        ASCEND_LOOPBACK_CLIENT: noAccount,
        ASCEND_DSH_SDK: join(
          runtime,
          'dsh',
          'node_modules',
          '@deepseek-ai',
          'dsh-sdk-client',
          'lib',
          'index.js',
        ),
      },
    },
    (_method, event) => notify(event),
    async (method, request) => {
      const choice = await ask(request)
      if (method === 'studio/question')
        return choice?.content ?? { cancelled: true }
      return { outcome: choice ? 'allowed-once' : 'rejected' }
    },
  )
  try {
    const result = await rpc.call(
      'studio/start',
      {
        workspace,
        directory,
        patch,
        max: options.max,
        nativeId: options.nativeId,
      },
      140_000,
    )
    return {
      id: result.id,
      run: (text) => rpc.call('studio/run', { text }, 1_800_000),
      cancel: () => rpc.call('studio/cancel', {}, 12_000),
      close: async () => {
        try {
          await rpc.call('studio/close', {}, 14_000)
        } finally {
          await rpc.close()
        }
      },
    }
  } catch (error) {
    await rpc.close()
    throw error
  }
}
