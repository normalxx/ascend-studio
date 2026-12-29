import { createServer } from 'node:http'
import { once } from 'node:events'
import { join, resolve } from 'node:path'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { openStudio } from '../../src/agents/studio-agent.mjs'
import {
  apiRelay,
  normalize,
  publicRow,
  check,
  listModels,
} from '../../src/models/connections.mjs'
import { readProject, rollback, applyChange } from '../../src/core/project.mjs'
const base = resolve('.test-output/v4', 'fusion-' + Date.now()),
  workspace = join(base, 'project'),
  runtime = resolve('runtime')
await mkdir(workspace, { recursive: true })
await writeFile(join(workspace, 'test.txt'), 'before')
const marker = 'BLUE-733',
  key = 'FAKE-API-TOKEN'
const errors = []
const server = createServer(async (req, res) => {
  try {
    let raw = ''
    for await (const c of req) raw += c
    const body = raw ? JSON.parse(raw) : null
    console.log('path', req.url, body?.model)
    const parts = req.url.split('/'),
      protocol = parts[1]
    assert.equal(
      req.headers[
        { anthropic: 'x-api-key', gemini: 'x-goog-api-key' }[protocol] ??
          'authorization'
      ],
      ['chat', 'responses'].includes(protocol) ? 'Bearer ' + key : key,
    )
    assert(!raw.includes(key))
    if (!body) {
      res.end(JSON.stringify({ data: [{ id: 'test' }] }))
      return
    }
    assert(!body.kv_cache)
    if (!(body.stream || req.url.includes('streamGenerateContent'))) {
      res.end(
        JSON.stringify({
          choices: [{ message: { content: 'OK' } }],
          candidates: [{content:{parts:[{text:'OK'}]}}],
          content: [{type:'text',text:'OK'}],
          output: [{type:'message',content:[{type:'output_text',text:'OK'}]}],
        }),
      )
      return
    }
    const wireLimit = protocol==='responses' ? body.max_output_tokens :
      protocol==='gemini' ? body.generationConfig.maxOutputTokens : body.max_tokens
    assert.equal(wireLimit, 733, protocol)
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const data = (obj) => res.write('data: ' + JSON.stringify(obj) + '\n\n')
    const send = (type, p) =>
      res.write(
        'event: ' + type + '\ndata: ' + JSON.stringify({ type, ...p }) + '\n\n',
      )
    if (protocol === 'responses') {
      const item = {
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: marker, annotations: [] }],
        status: 'completed',
      }
      const response = {
        id: 'resp_1',
        object: 'response',
        model: 'test',
        created_at: 1,
        output: [item],
        status: 'completed',
        usage: {
          input_tokens: 33,
          output_tokens: 3,
          total_tokens: 36,
          input_tokens_details: { cached_tokens: 21 },
          output_tokens_details: { reasoning_tokens: 0 },
        },
      }
      send('response.created', {
        response: { ...response, output: [], status: 'in_progress' },
      })
      send('response.output_item.added', {
        item: { ...item, status: 'in_progress', content: [] },
        output_index: 0,
      })
      send('response.content_part.added', {
        part: { type: 'output_text', text: '', annotations: [] },
        item_id: item.id,
        output_index: 0,
        content_index: 0,
      })
      send('response.output_text.delta', {
        item_id: item.id,
        output_index: 0,
        content_index: 0,
        delta: marker,
      })
      send('response.output_item.done', { item, output_index: 0 })
      send('response.completed', { response })
    } else if (protocol === 'anthropic') {
      send('message_start', {
        message: {
          id: 'msg_12',
          type: 'message',
          role: 'assistant',
          model: 'test',
          content: [],
          usage: { input_tokens: 12, output_tokens: 0, cache_read_input_tokens: 17, cache_creation_input_tokens: 4 },
        },
      })
      send('content_block_start', {
        index: 0,
        content_block: { type: 'text', text: '' },
      })
      send('content_block_delta', {
        index: 0,
        delta: { type: 'text_delta', text: marker },
      })
      send('content_block_stop', { index: 0 })
      send('message_delta', {
        delta: { stop_reason: 'end_turn' },
        usage: { output_tokens: 2 },
      })
      send('message_stop', {})
    } else if (protocol === 'gemini') {
      data({
        candidates: [
          {
            index: 0,
            content: { role: 'model', parts: [{ text: marker }] },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: {
          promptTokenCount: 10,
          candidatesTokenCount: 5,
          totalTokenCount: 15,
        },
      })
    } else {
      const chunk = (delta, finish_reason = null) =>
        data({
          id: 'chatcmpl-1',
          created: 1,
          object: 'chat.completion.chunk',
          model: 'test',
          choices: [{ delta, index: 0, finish_reason }],
        })
      const edit =
        body.tools?.some((t) => t.function.name === 'replace_text') &&
        !body.messages.some((m) => m.role === 'tool')
      if (edit) {
        chunk({
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: 'call_test',
              type: 'function',
              function: {
                name: 'replace_text',
                arguments: JSON.stringify({
                  path: 'test.txt',
                  from: 'before',
                  to: 'after',
                }),
              },
            },
          ],
        })
        chunk({}, 'tool_calls')
      } else {
        chunk({ role: 'assistant', content: marker })
        chunk({}, 'stop')
      }
      res.write('data: [DONE]\n\n')
    }
    res.end()
  } catch (e) {
    errors.push(e)
    res.writeHead(400).end()
  }
}).listen(0, '127.0.0.1')
await once(server, 'listening')
try {
  for (const protocol of ['chat', 'responses', 'anthropic', 'gemini']) {
    const row = normalize({
      auth: 'none',
      base:
        'http://127.0.0.1:' + server.address().port + '/' + protocol + '/v1',
      model: 'test',
      protocol,
    })
    assert.equal((await listModels(row, key))[0], 'test')
    await check(row, key)
    const relay = await apiRelay(row, key, console.log)
    let client, usage,
      answer = '',
      change
    try {
      client = await openStudio({
        runtime,
        endpoint: relay.url,
        modelId: row.model,
        protocol,
        mode: 'build',
        workspace,
        directory: base,
        servers: [],
        context: 32768,
        max: 733,
        ask: async (p) => p.detail.includes('-before'),
        notify: (e) => {
          if (e.type === 'agent:delta') answer += e.delta
          if (e.type === 'agent:change') change = e.change
          if (e.type === 'agent:usage') usage=e
        },
      })
      const r = await client.run('Reply with OK.')
      console.log(r, answer)
      assert.equal(answer, marker)
      if (protocol==='responses' || protocol==='anthropic') {
        assert.equal(usage.input,33)
        assert.equal(usage.cached,protocol==='responses'?21:17)
      }
      if (protocol === 'chat') {
        assert.equal(await readProject(workspace, 'test.txt'), 'after')
        await rollback(base, workspace, change.id)
        assert.equal(await readProject(workspace, 'test.txt'), 'before')
      }
    } catch (e) {
      console.error(e)
      process.exitCode = 1
    } finally {
      await client?.close()
      await relay.close()
    }
  }
  assert.throws(() =>
    normalize({
      protocol: 'chat',
      model: 'x',
      base: 'http://remote.invalid/v1',
    }),
  )
  assert.throws(() =>
    normalize({
      protocol: 'chat',
      model: 'x',
      base: 'https://example.com/v1?key=unsafe',
    }),
  )
  assert(!('cipher' in publicRow({ cipher: 'xxx' })))
  await assert.rejects(readProject(workspace, '../something'))
  await assert.rejects(readProject(workspace, '.env'))
  const opts = {
    workspace,
    directory: base,
    runtime,
    signal: new AbortController().signal,
    ask: async () => false,
  }
  await assert.rejects(applyChange(opts, 'test.txt', 'ignore'))
  const change = await applyChange(
    { ...opts, ask: async () => true },
    'test.txt',
    'v2',
  )
  await writeFile(join(workspace, 'test.txt'), 'v3')
  await assert.rejects(rollback(base, workspace, change.id))
  assert.equal(await readProject(workspace, 'test.txt'), 'v3')
  assert.deepEqual(errors, [])
  console.log('Guard tests passed')
} finally {
  server.closeAllConnections()
  server.close()
}
