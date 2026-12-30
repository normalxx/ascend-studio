import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { readdir, realpath, stat, statfs, unlink } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { StringDecoder } from 'node:string_decoder'
import { prepareResponses, sortTools } from './responses.mjs'

const allowed = new Set([
  '/v1/models',
  '/health',
  '/props',
  '/v1/chat/completions',
  '/v1/responses',
])
const gib = 1024 ** 3
const cacheBudget = 8 * gib
const freeReserve = 3 * gib

async function pruneCache(root) {
  const entries = []
  for (const model of await readdir(root, { withFileTypes: true })) {
    if (!model.isDirectory() || !/^[a-f0-9]{20}$/.test(model.name)) continue
    const modelPath = join(root, model.name)
    for (const scope of await readdir(modelPath, { withFileTypes: true })) {
      if (!scope.isDirectory() || !/^agent-[a-f0-9]{28}$/.test(scope.name))
        continue
      const folder = join(modelPath, scope.name)
      const encoded = Buffer.from(scope.name).toString('hex')
      const pattern = new RegExp(`^(?:${encoded}|6b76)-(\\d+)\\.kv$`)
      const snapshots = []
      for (const file of await readdir(folder, { withFileTypes: true })) {
        if (!file.isFile() || !pattern.test(file.name)) continue
        const path = join(folder, file.name)
        const info = await stat(path)
        snapshots.push({ path, bytes: info.size, time: info.mtimeMs })
      }
      snapshots.sort((a, b) => b.time - a.time)
      entries.push(
        ...snapshots.map((value, index) => ({
          ...value,
          keep: index === 0 || index === snapshots.length - 1,
        })),
      )
    }
  }
  entries.sort((a, b) => b.time - a.time)
  let total = 0
  for (const file of entries) {
    if (file.keep && (total === 0 || total + file.bytes <= cacheBudget))
      total += file.bytes
    else await unlink(file.path).catch(() => {})
  }
}

async function requestJson(request) {
  const chunks = []
  let bytes = 0
  for await (const chunk of request) {
    bytes += chunk.length
    if (bytes > 32 * 1024 ** 2) throw new Error('请求超过 32 MiB 上限。')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

function cacheTap(onFrame, map) {
  const decoder = new StringDecoder('utf8')
  let pending = ''
  function inspect(final = false) {
    const frames = pending.split(/\r?\n\r?\n/)
    pending = final ? '' : frames.pop()
    return frames
      .map((frame) => {
        const payload = frame
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n')
        if (payload && payload !== '[DONE]') {
          try {
            const value = JSON.parse(payload)
            onFrame(value)
            if (map)
              return `${frame
                .split(/\r?\n/)
                .filter((line) => !line.startsWith('data:'))
                .concat(`data: ${JSON.stringify(map(value))}`)
                .join('\n')}\n\n`
          } catch {
            /* Non-JSON SSE comments are forwarded untouched. */
          }
        }
        return frame ? `${frame}\n\n` : ''
      })
      .join('')
  }
  return new Transform({
      transform(chunk, _encoding, done) {
        pending += decoder.write(chunk)
        done(null, inspect())
      },
      flush(done) {
        pending += decoder.end()
        done(null, inspect(true))
      },
  })
}

export async function createGateway(
  engine,
  sessionKey,
  report = () => {},
  inspectRequest,
  snapshotOwner,
) {
  const controller = new AbortController()
  const jobs = new Set()
  const writes = new Set()
  const path = `agent-${createHash('sha256').update(sessionKey).digest('hex').slice(0, 28)}`
  const lease=engine.tuning?.prefix ? engine.grantMemory?.(path) : undefined
  let revoke
  try {
    if (snapshotOwner) revoke=engine.enableSnapshots?.(path,snapshotOwner)
  } catch (error) {
    lease?.revoke()
    throw error
  }
  // The session is already scoped by directory. Ascend Core hex-encodes the cache ID
  // in filenames, so use two bytes here to leave room for the revision on Windows.
  let storageUnavailable = engine.kvCapability === false
  async function waitWrite(id) {
    for (let i = 0; i < 120 && !controller.signal.aborted; i++) {
      try {
        const response = await fetch(
          `${engine.endpoint}/kv/write/${encodeURIComponent(id)}`,
          {
            signal: AbortSignal.any([
              controller.signal,
              AbortSignal.timeout(2500),
            ]),
          },
        )
        const value = await response.json()
        if (['committed', 'failed', 'unknown'].includes(value.status)) {
          report({
            type: 'kv:write',
            status: value.status,
            revision: value.revision,
            reason: value.reason,
            pid: engine.pid,
          })
          return
        }
      } catch {
        if (controller.signal.aborted) return
      }
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    if (!controller.signal.aborted)
      report({ type: 'kv:write', status: 'timeout', pid: engine.pid })
  }
  function observe(frame) {
    const timings = frame?.timings ?? frame?.response?.timings
    if (engine.tuning?.prefix && Number.isSafeInteger(timings?.cache_n) && timings.cache_n>=0) {
      const disk=timings.disk_n ?? 0
      if (!disk)
        report({type:'kv:memory',pid:engine.pid,matched_tokens:timings.cache_n,
          prompt_tokens:timings.prompt_n,status:timings.cache_n?'hit':'miss'})
    }
    const kv = frame?.kv_cache ?? frame?.response?.kv_cache
    if (!kv) return
    if (kv.read?.status)
      report({ type: 'kv:read', ...kv.read, pid: engine.pid })
    if (kv.write?.status)
      report({ type: 'kv:write', ...kv.write, pid: engine.pid })
    const id = kv.write?.status === 'queued' && kv.write.write_id
    if (id && !writes.has(id)) {
      writes.add(id)
      const job = waitWrite(id).finally(() => {
        jobs.delete(job)
        writes.delete(id)
      })
      jobs.add(job)
    }
  }
  const server = createServer(async (request, response) => {
    if (request.headers.origin !== undefined || request.headers['sec-fetch-site'] ||
        request.headers.host !== `127.0.0.1:${request.socket.localPort}`) {
      response.writeHead(403).end()
      return
    }
    const route = request.url.split('?',1)[0]
    if (!allowed.has(route)) {
      response.writeHead(404).end()
      return
    }
    const abort = new AbortController()
    response.once('close', () => {
      if (!response.writableEnded) abort.abort()
    })
    const signal = AbortSignal.any([controller.signal, abort.signal])
    try {
      const generate =
        request.method === 'POST' &&
        ['/v1/chat/completions', '/v1/responses'].includes(route)
      let body, map
      if (generate) {
        body = await requestJson(request)
        delete body.kv_cache
        if (!storageUnavailable) {
          const disk = await statfs(engine.kvRoot).catch(() => null)
          const canWrite = !disk || disk.bavail * disk.bsize >= freeReserve
          body.kv_cache = {
            read: { path },
            ...(canWrite
              ? { write: { path, cache_id: 'kv', point: 'after_prompt' } }
              : {}),
          }
          // Persist the exact reusable history, excluding the variable last request.
          const messages = body.messages
          if (canWrite && engine.executionPath === 'native' &&
              route === '/v1/chat/completions' && Array.isArray(messages) &&
              messages.length > 1 && messages.at(-1)?.role === 'user' &&
              ['system', 'assistant'].includes(messages.at(-2)?.role)) {
            body.kv_cache.write.prefix_messages = messages.length - 1
          }
          if (!canWrite)
            report({
              type: 'kv:write',
              status: 'skipped',
              reason: 'free_space_reserve',
              pid: engine.pid,
            })
        }
        body.model = 'ascend-local'
        await inspectRequest?.(route, body)
        if (route === '/v1/responses') map = prepareResponses(body)
        else if (Array.isArray(body.tools)) sortTools(body.tools)
      }
      const options = body
        ? {
            method: 'POST',
            headers: { 'content-type': 'application/json',
              ...(lease ? {'x-ascend-cache-scope':lease.id} : {}) },
            signal,
          }
        : { signal }
      const send = () =>
        fetch(`${engine.endpoint}${route}`, {
          ...options,
          ...(body ? { body: JSON.stringify(body) } : {}),
        })
      if (storageUnavailable && body) delete body.kv_cache
      let upstream = await send()
      if (body?.kv_cache && upstream.status === 400) {
        const refusal = await upstream.clone().text()
        if (
          /request kv requires --kv-root and a supported model|kv_cache\.write\.prefix_messages/i.test(refusal)
        ) {
          await upstream.body?.cancel()
          delete body.kv_cache
          storageUnavailable = true
          report({
            type: 'kv:read',
            status: 'skipped',
            reason: 'model_not_supported',
            pid: engine.pid,
          })
          upstream = await send()
        }
      }
      const type = upstream.headers.get('content-type') ?? 'application/json'
      response.writeHead(upstream.status, {
        'content-type': type,
        'cache-control': 'no-store',
      })
      if (type.includes('text/event-stream') && upstream.body) {
        await pipeline(
          Readable.fromWeb(upstream.body),
          cacheTap(observe, map),
          response,
          {signal},
        )
      } else {
        const raw = await upstream.text()
        if (generate && upstream.ok) {
          try {
            const value = JSON.parse(raw)
            observe(value)
            if (map) {
              response.end(JSON.stringify(map(value)))
              return
            }
          } catch {}
        }
        response.end(raw)
      }
    } catch (error) {
      if (response.destroyed) return
      if (response.headersSent) {
        response.destroy(error)
        return
      }
      response
        .writeHead(502, { 'content-type': 'application/json' })
        .end(JSON.stringify({ error: { message: error.message } }))
    }
  }).listen(0, '127.0.0.1')
  try{await once(server,'listening')}catch(error){
    lease?.revoke()
    revoke?.()
    throw error
  }
  return {
    url: `http://127.0.0.1:${server.address().port}/v1`,
    async flush() {
      await Promise.allSettled([...jobs])
      const root = join(engine.kvRoot, '..')
      if (
        (await realpath(root).catch(() => '')).toLowerCase() ===
        root.toLowerCase()
      )
        await pruneCache(root).catch(() => {})
    },
    async close() {
      lease?.revoke()
      revoke?.()
      controller.abort()
      await new Promise((resolve) => {
        server.close(resolve)
        server.closeAllConnections()
      })
    },
  }
}
