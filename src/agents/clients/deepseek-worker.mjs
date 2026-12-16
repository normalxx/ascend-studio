import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
const { DeepSeekHarness } = await import(
  pathToFileURL(process.env.ASCEND_DSH_SDK)
)
const pending = new Map()
let sequence = 100000,
  harness,
  session,
  controller
const send = (value) =>
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n')
const emit = (event) => send({ method: 'studio/event', params: event })
const ask = (method, params) =>
  new Promise((resolve) => {
    const id = ++sequence
    pending.set(id, resolve)
    send({ id, method, params })
  })
const handlers = {
  async 'studio/start'(p) {
    harness = new DeepSeekHarness({
      profile: 'sdk',
      dshHome: p.directory,
      patches: [p.patch],
      cwd: p.workspace,
      processCwd: p.workspace,
      provider: 'ascend',
      model: 'ascend-local',
      maxTokens: p.max ?? 2048,
      approvalRequests: true,
      initializeTimeoutMs: 120_000,
      onUserQuestion: (request) =>
        ask('studio/question', {
          title: 'DeepSeek Harness 请求输入',
          questions: request.questions,
        }),
    })
    harness.client.start()
    harness.client.onRequest((method, params) =>
      method === 'approval/request'
        ? ask('studio/approval', {
            title:
              params?.action ?? params?.toolName ?? 'DeepSeek Harness 请求授权',
            detail: JSON.stringify(params).slice(0, 4000),
            method,
          })
        : { outcome: 'cancelled' },
    )
    await harness.start()
    session = p.nativeId
      ? await harness.resumeSession(p.nativeId)
      : harness.session()
    await session.setWorkingDirectory(p.workspace)
    return { id: session.id ?? session.sessionId }
  },
  async 'studio/run'(p) {
    controller = new AbortController()
    const tools = new Map()
    try {
      const result = await session.run(p.text, {
        signal: controller.signal,
        onNotification: ({ params }) => {
          const event = params?.event
          if (event?.type === 'tool/call') {
            const { callId, name, arguments: args } = event.data
            tools.set(callId, name)
            emit({
              type: 'agent:tool',
              id: callId,
              name,
              status: 'running',
              message: args,
            })
          } else if (event?.type === 'tool/result') {
            const { toolCallId, isError, content } = event.data.message
            const text = content
              .map((block) =>
                block.type === 'text' ? block.text : `[${block.type}]`,
              )
              .join('\n')
              .slice(0, 8000)
            emit({
              type: 'agent:tool',
              id: toolCallId,
              name: tools.get(toolCallId) ?? 'MCP',
              status: isError ? 'failed' : 'completed',
              message: text,
            })
          }
        },
      })
      if (result.finalResponse)
        emit({ type: 'agent:delta', delta: result.finalResponse })
      const finish = result.events.findLast(
        (event) => event.type === 'turn/end',
      )?.data.reason
      return {
        status:
          result.finishReason === 'error'
            ? 'failed'
            : result.finishReason === 'aborted'
              ? 'interrupted'
              : 'completed',
        error:
          finish?.kind === 'error'
            ? (finish.message ?? JSON.stringify(finish))
            : undefined,
      }
    } finally {
      controller = null
    }
  },
  async 'studio/cancel'() {
    controller?.abort()
    if (typeof session?.abort === 'function') await session.abort()
    return {}
  },
  async 'studio/close'() {
    if (harness) await harness.close()
    return {}
  },
}
const input = createInterface({ input: process.stdin })
input.on('line', (line) => {
  let frame
  try {
    frame = JSON.parse(line)
  } catch {
    return
  }
  if (pending.has(frame.id) && !frame.method) {
    pending.get(frame.id)(frame.result ?? { outcome: 'rejected' })
    pending.delete(frame.id)
    return
  }
  Promise.resolve()
    .then(() => handlers[frame.method](frame.params ?? {}))
    .then(
      (result) => send({ id: frame.id, result }),
      (error) =>
        send({ id: frame.id, error: { code: -32603, message: error.message } }),
    )
})
input.on('close', () => {
  void harness?.close()
})
