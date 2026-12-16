import { createServer } from 'node:http'
import { once } from 'node:events'
import { resolve, join } from 'node:path'
import { mkdir, readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { openUnified, member } from '../../src/agents/unified.mjs'
const runtime = resolve('runtime'),
  workspace = resolve('.test-output/v8/recovery-' + Date.now())
await mkdir(workspace, { recursive: true })
const requests = []
let approvals = 0,
  changes = 0
const server = createServer(async (req, res) => {
  const chunks = []
  for await (const c of req) chunks.push(c)
  const body = JSON.parse(Buffer.concat(chunks))
  requests.push(body)
  const n = requests.length
  if (n === 2 || n === 4) {
    res.writeHead(400, { 'content-type': 'application/json' })
    res.end(
      JSON.stringify({
        error:
          n === 2
            ? {
                code: 'context_length_exceeded',
                message: "This model's maximum context length is 2048 tokens.",
              }
            : { message: 'invalid model' },
      }),
    )
    return
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  function chunk(delta, finish_reason = null) {
    res.write(
      'data: ' +
        JSON.stringify({
          id: 'cmpl-2',
          created: 1,
          object: 'chat.completion.chunk',
          model: 'local',
          choices: [{ index: 0, delta, finish_reason }],
        }) +
        '\n\n',
    )
  }
  if (n === 1)
    chunk({
      role: 'assistant',
      tool_calls: [
        {
          id: 'call_once',
          index: 0,
          type: 'function',
          function: {
            name: 'write_file',
            arguments: JSON.stringify({
              path: 'report.md',
              content: '# 已复核',
            }),
          },
        },
      ],
    })
  else chunk({ role: 'assistant', content: '已写入 report.md' })
  chunk({}, n === 1 ? 'tool_calls' : 'stop')
  res.end('data: [DONE]\n\n')
}).listen(0, '127.0.0.1')
await once(server, 'listening')
const events = []
const history = Array.from({ length: 45 }, () => [
  { role: 'user', text: '背景资料' },
  {
    role: 'assistant',
    state: 'completed',
    text: '之前的文件核对情况。'.repeat(15),
  },
]).flat()
const text = '请写入 report.md，保存本轮复核结果。'
const run = async () => {
  const client = openUnified({
    runtime,
    directory: workspace,
    workspace,
    history,
    policy: 'build',
    budget: 6,
    servers: [],
    pool: [
      member({
        id: 'x',
        key: '',
        profile: {
          base: 'http://127.0.0.1:' + server.address().port + '/v1',
          protocol: 'chat',
          model: 'local',
          local: true,
          max: 4096,
          context: 32768,
        },
      }),
    ],
    ask: async () => {
      approvals++
      return true
    },
    notify: (e) => {
      if (e.type === 'agent:change') changes++
      events.push(e)
    },
  })
  try {
    return await client.run(text)
  } finally {
    await client.close()
  }
}
try {
  assert.equal((await run()).status, 'completed')
  assert.equal(requests.length, 3)
  assert.equal(approvals, 1)
  assert.equal(changes, 1)
  assert.equal(await readFile(join(workspace, 'report.md'), 'utf8'), '# 已复核')
  const [a, b, c] = requests
  assert.equal(b.max_tokens, 4096)
  assert(c.max_tokens < 1024 && c.messages.length < b.messages.length)
  assert.equal(c.messages.at(-1).role, 'tool')
  assert.equal(c.messages.at(-1).tool_call_id, 'call_once')
  assert.equal(c.messages.at(-3).content, text)
  assert(!events.some((e) => e.type === 'agent:requestError'))
  console.log(
    'PASS overflow after write; messages',
    b.messages.length,
    '->',
    c.messages.length,
    'reserve',
    b.max_tokens,
    '->',
    c.max_tokens,
    'approval',
    approvals,
    'write',
    changes,
  )
  await assert.rejects(run, /invalid model/i)
  assert.equal(requests.length, 4)
  assert.equal(history.length, 90)
  console.log('PASS no retry on unrelated HTTP 400')
} finally {
  server.closeAllConnections()
  server.close()
}
