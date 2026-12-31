import { randomUUID, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { sortTools } from './responses.mjs'
import {providerCache} from '../core/cache.mjs'

export const apiRoutes = {
  chat: '/chat/completions',
  responses: '/responses',
  anthropic: '/messages',
  gemini: '/models',
}
export function normalize(raw, previous, storage, discover = false) {
  const base = String(raw.base ?? '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/(?:chat\/completions|responses|messages|models)$/i, '')
  let url
  try {
    url = new URL(base)
  } catch {
    throw Error('请输入完整的 API 地址，包含 http:// 或 https://。')
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (
    (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    /[?#]/.test(base)
  )
    throw Error(
      '仅本机支持 HTTP，远端请用 HTTPS。地址中不能含密钥、查询参数或片段。',
    )
  const protocol = raw.protocol
  if (!Object.hasOwn(apiRoutes, protocol)) throw Error('请选择接口协议。')
  const model = String(raw.model ?? '').trim()
  if (
    (!model && !discover) ||
    model.length > 200 ||
    /[\s?#\\\x00-\x1f]/.test(model) ||
    model.includes('..') ||
    (protocol === 'gemini' && model && !/^[\w.-]+$/.test(model))
  )
    throw Error('填写服务端的模型 ID。Gemini 请去掉 models/ 前缀。')
  const row = {
    id: previous?.id ?? randomUUID(),
    label: String(raw.label || model || url.hostname)
      .trim()
      .slice(0, 72),
    protocol,
    base: local && url.pathname === '/' && ['chat','responses'].includes(protocol) ? url.origin + '/v1' : url.href.replace(/\/+$/, ''),
    local,
    model,
    context: Number(raw.context ?? previous?.context ?? 32768),
    max: Number(raw.max ?? previous?.max ?? 4096),
    auth: raw.auth ?? 'none',
    explicitMax: raw.max != null || previous?.explicitMax === true,
    autoContinue: previous?.autoContinue !== false,
    effort: previous?.effort ?? 'off',
  }
  if (
    !Number.isInteger(row.context) ||
    row.context < 2048 ||
    row.context > 4000000 ||
    !Number.isInteger(row.max) ||
    row.max < 32 ||
    row.max >= row.context
  )
    throw Error('上下文范围为 2048–4000000，输出上限应在 32 和上下文长度之间。')
  if (row.auth === 'env') {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,119}$/.test(raw.env ?? ''))
      throw Error('填写现有环境变量名，例如 OPENAI_API_KEY。')
    row.env = raw.env
  } else if (row.auth === 'key') {
    if (!storage?.isEncryptionAvailable())
      throw Error('系统密钥存储不可用，请改用环境变量。')
    if (raw.secret?.trim()) {
      if (/[\s\x00-\x1f]/.test(raw.secret.trim()) || raw.secret.length > 8000)
        throw Error('请检查密钥格式。')
      row.cipher = storage.encryptString(raw.secret.trim()).toString('base64')
    } else if (
      previous?.cipher &&
      previous.base === row.base &&
      previous.protocol === row.protocol
    )
      row.cipher = previous.cipher
    else throw Error('请填写密钥。更换地址或协议时必须重新输入。')
  } else if (row.auth !== 'none') throw Error('选择密钥方式。')
  return row
}
export function credential(row, storage) {
  if (row.auth === 'none') return ''
  let token
  try {
    token =
      row.auth === 'env'
        ? process.env[row.env]
        : storage.decryptString(Buffer.from(row.cipher, 'base64'))
  } catch {
    throw Error('无法解密，请使用原系统账户或重新输入密钥。')
  }
  if (!token || /[\r\n]/.test(token))
    throw Error('未找到有效密钥，请核对环境变量或重新保存。')
  return token
}
export function publicRow({ cipher, ...row }) {
  return { ...row, hasKey: !!cipher }
}
export function compatible(runtime, protocol) {
  return (
    runtime === 'studio' ||
    (!protocol && ['codex', 'deepseek', 'opencode'].includes(runtime)) ||
    (runtime === 'codex' && protocol === 'responses') ||
    (['deepseek', 'opencode'].includes(runtime) && protocol === 'chat')
  )
}
export function redact(text, key) {
  return (
    key ? String(text).replaceAll(key, '[已隐藏]') : String(text)
  ).replace(/(Bearer\s+|sk-)[^\s"',]+/gi, '[已隐藏]')
}
function headers(row, key) {
  const h = { 'content-type': 'application/json' }
  if (row.protocol === 'anthropic') {
    h['anthropic-version'] = '2023-06-01'
    if (key) h['x-api-key'] = key
  } else if (row.protocol === 'gemini') {
    if (key) h['x-goog-api-key'] = key
  } else if (key) h.authorization = 'Bearer ' + key
  return h
}
export async function fetchUpstream(row, key, route, body, signal) {
  let result
  try {
    const url =
      row.protocol === 'chat' &&
      row.base === 'https://text.pollinations.ai/openai'
        ? route === '/chat/completions'
          ? row.base
          : 'https://text.pollinations.ai/models'
        : row.base + route
    result = await fetch(url, {
      method: body ? 'POST' : 'GET',
      headers: headers(row, key),
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal,
    })
  } catch (e) {
    if (signal.aborted && signal.reason?.name === "Error") throw signal.reason
    if (signal.aborted) throw Error('请求已停止或超时。')
    throw Error(
      '连接失败，请检查服务端口、地址与证书。' + (e.cause?.code ?? ''),
    )
  }
  if (!result.ok) {
    const reason =
      {
        401: '密钥无效',
        403: '没有访问权限',
        404: '路径或模型不存在',
        429: '频率或配额受限',
      }[result.status] ?? '服务返回错误'
    const info = await result.json().catch(() => null)
    throw Error(
      'HTTP ' +
        result.status +
        ' · ' +
        reason +
        ' ' +
        (/^(exceed_context_size_error|context_length_exceeded|context_window_exceeded|prompt_too_long)$/i.test(
          info?.error?.type,
        ) ||
        /^(context_length_exceeded|context_window_exceeded|prompt_too_long)$/i.test(
          info?.error?.code,
        )
          ? 'context_length_exceeded '
          : '') +
        redact(info?.error?.message ?? '', key).slice(0, 320),
    )
  }
  return result
}
export async function listModels(row, key) {
  const reply = await fetchUpstream(
    row,
    key,
    '/models',
    null,
    AbortSignal.timeout(18000),
  )
  const body = await reply.json()
  const ids = (body.data ?? body.models ?? [])
    .map((v) => v.id ?? v.name?.replace(/^models\//, ''))
    .filter(Boolean)
  if (!ids.length) throw Error('服务没有列出模型，可以手动输入模型 ID。')
  return [...new Set(ids)].sort().slice(0, 2000)
}
export async function check(row, key) {
  const start = Date.now(),
    text = 'Reply with OK.',
    model = row.model
  const msg = { role: 'user', content: text }
  const [route, body] = {
    chat: [
      '/chat/completions',
      { model, messages: [msg], max_tokens: 64, stream: false },
    ],
    responses: [
      '/responses',
      {
        model,
        input: text,
        max_output_tokens: 64,
        store: false,
        stream: false,
      },
    ],
    anthropic: ['/messages', { model, messages: [msg], max_tokens: 64 }],
    gemini: [
      '/models/' + model + ':generateContent',
      {
        contents: [{ role: 'user', parts: [{ text }] }],
        generationConfig: { maxOutputTokens: 64 },
      },
    ],
  }[row.protocol]
  if (
    row.protocol === 'chat' &&
    new URL(row.base).hostname === 'api.deepseek.com'
  )
    body.thinking = { type: 'disabled' }
  const r = await fetchUpstream(
    row,
    key,
    route,
    body,
    AbortSignal.timeout(60000),
  )
  const v = await r.json()
  if (
    v.error ||
    !(
      v.choices?.[0]?.message ||
      v.output?.length ||
      v.content?.length ||
      v.candidates?.length
    )
  )
    throw Error('未收到有效推理响应。请检查模型 ID 和接口协议。')
  return { ms: Date.now() - start, model }
}
// A different loopback capability is generated for every turn. No upstream keys in agent config.
export async function apiRelay(row, key, report = () => {}, meter, {firstMs=90000,idleMs=45000,beforeSend,dispatchCheck,outside}={}) {
  const prefix = '/' + randomBytes(24).toString('hex') + '/v1'
  const controller = new AbortController()
  let count = 0
  const server = createServer(async (req, res) => {
    const route =
      row.protocol === 'gemini'
        ? '/models/' + row.model + ':streamGenerateContent?alt=sse'
        : apiRoutes[row.protocol]
    if (
      req.method !== 'POST' ||
      req.headers.origin ||
      (req.url !== prefix + route &&
        !(
          row.protocol === 'anthropic' &&
          req.url === prefix + route + '?beta=true'
        ))
    ) {
      res.writeHead(404).end()
      return
    }
    const stop = new AbortController()
    res.once('close', () => {
      if (!res.writableEnded) stop.abort()
    })
    try {
      if (++count > 60) throw Error('本轮已达到 60 次 API 请求上限。')
      const chunks = []
      let n = 0
      for await (const c of req) {
        if ((n += c.length) > 33554432) throw Error('请求超过 32 MiB。')
        chunks.push(c)
      }
      const body = JSON.parse(Buffer.concat(chunks).toString())
      if (row.protocol !== 'gemini') body.model = row.model
      delete body.kv_cache
      // The upstream limit is a ceiling. Never undo the per-turn reservation.
      const capped = (n) =>
        Number.isSafeInteger(n) && n > 0 ? Math.min(n, row.max) : row.max
      if (row.protocol === 'responses') {
        body.store = false
        delete body.previous_response_id
        body.max_output_tokens = capped(body.max_output_tokens)
        delete body.prompt_cache_key
        delete body.client_metadata
        delete body.include
        if (body.reasoning?.effort === 'none') delete body.reasoning
      }
      if (row.protocol === 'chat') {
        if (new URL(row.base).hostname === 'api.deepseek.com') {
          const think = ['low','high','max'].includes(row.effort)
          body.thinking = { type: think ? 'enabled' : 'disabled' }
          if (think) body.reasoning_effort = row.effort
        }
        delete body.store
        body.max_tokens = capped(body.max_tokens ?? body.max_completion_tokens)
        delete body.max_completion_tokens
        if (Array.isArray(body.tools)) sortTools(body.tools)
      }
      if (row.protocol === 'anthropic')
        body.max_tokens = capped(body.max_tokens)
      if (row.protocol === 'gemini')
        body.generationConfig = {
          ...body.generationConfig,
          maxOutputTokens: capped(body.generationConfig?.maxOutputTokens),
        }
      const clock = new AbortController()
      const signal = AbortSignal.any([controller.signal, stop.signal, clock.signal, AbortSignal.timeout(900000),...(outside?[outside]:[])])
      if (beforeSend) await beforeSend(body,signal)
      signal.throwIfAborted()
      let received = false, watchdog, notice
      function arm() {
        clearTimeout(watchdog)
        watchdog = setTimeout(() => {
          const message = received ? '模型输出中断，请检查服务后重试。' : '等待模型首个回复超时，请检查服务、模型和接口协议。'
          report({ type:'agent:requestError', message })
          clock.abort(Error(message))
        }, received ? idleMs : firstMs)
      }
      function progress() {
        if (!received) {
          received = true
          clearTimeout(notice)
          report({type:'agent:notice',text:''})
        }
        arm()
      }
      arm()
      notice = setTimeout(() => report({type:'agent:notice',text:'正在等待模型回复，可随时停止。'}), 6000)
      try {
        meter?.()
        report({ type: 'agent:request', count })
        dispatchCheck?.(signal)
        const up = await fetchUpstream(row, key, route, body, signal)
        const requestId = up.headers.get('x-request-id') ?? up.headers.get('x-kong-request-id')
        const transport = { type:'agent:transport',host:new URL(row.base).host, model:row.model,
          protocol:row.protocol,status:up.status,requestId:requestId && /^[\w-]{1,100}$/.test(requestId) ? requestId : undefined }
        report(transport)
        const cache=providerCache(row.protocol,report)
        let announced=false
        function observeResponse(value) {
          cache.observe(value)
          const name=value?.model ?? value?.response?.model ?? value?.message?.model ?? value?.modelVersion
          if (!announced && typeof name==='string' && /^[\w./:-]{1,100}$/.test(name)) {
            announced=true
            report({...transport,servedModel:name})
          }
        }
        const type = up.headers.get('content-type') || ''
        if (/text\/html/i.test(type)) {
          await up.body?.cancel()
          throw Error('服务返回了网页。请检查 API 根地址是否包含 /v1。')
        }
        if (body.stream && row.protocol === 'chat' && /application\/json/i.test(type)) {
          // Some OpenAI-compatible endpoints ignore stream=true.
          const v = await up.json()
          const c = v.choices?.[0]
          if (!c?.message || v.error) throw Error('接口未返回有效的聊天消息。')
          observeResponse(v)
          cache.finish()
          const delta = { ...c.message }
          if (delta.tool_calls) delta.tool_calls = delta.tool_calls.map((t,index) => ({...t,index}))
          const data = {id:v.id,model:v.model,object:'chat.completion.chunk',created:v.created,
            choices:[{index:0,delta,finish_reason:c.finish_reason || 'stop'}],usage:v.usage}
          progress()
          res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store'})
          res.end('data: '+JSON.stringify(data)+'\n\ndata: [DONE]\n\n')
          return
        }
        const sse = /text\/event-stream/i.test(type)
        let pending = '', done = false, raw = ''
        const decoder = new TextDecoder()
        for await (const chunk of up.body) {
          if (!res.headersSent) res.writeHead(200,{'content-type':type || 'application/json','cache-control':'no-store'})
          if (!sse) {
            progress()
            if (raw!=null && /json/i.test(type)) {
              raw+=decoder.decode(chunk,{stream:true})
              if (raw.length>4194304) raw=null
            }
          }
          else {
            pending += decoder.decode(chunk,{stream:true})
            if (pending.length > 4194304) throw Error('单条流式消息过大。')
            const lines = pending.split(/\r?\n/)
            pending = lines.pop()
            for (const line of lines) {
              if (!line.startsWith('data:')) continue
              const data = line.slice(5).trim()
              if (data === '[DONE]') { done=true; break }
              if (!data) continue
              let v
              try { v=JSON.parse(data) } catch { continue }
              observeResponse(v)
              const d = v.choices?.[0]?.delta
              if (d?.content || d?.tool_calls?.length || d?.reasoning_content || d?.reasoning ||
                  v.delta || v.candidates?.length || v.type === 'content_block_start' || v.choices?.[0]?.finish_reason) progress()
            }
          }
          if (!res.write(chunk)) await once(res,'drain',{signal})
          if (done) break
        }
        if (!res.headersSent) throw Error('接口返回空响应。')
        if (raw) {try {observeResponse(JSON.parse(raw+decoder.decode()))} catch {}}
        cache.finish()
        res.end()
      } finally {
        clearTimeout(watchdog)
        clearTimeout(notice)
        if (!received) report({type:'agent:notice',text:''})
      }
    } catch (e) {
      if (res.destroyed) return
      if (res.headersSent) {
        res.destroy()
        return
      }
      const message = redact(e.message, key)
      report({ type: 'agent:requestError', message })
      res
        .writeHead(400, { 'content-type': 'application/json' })
        .end(
          JSON.stringify({ error: { message, type: 'invalid_request_error' } }),
        )
    }
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    url: 'http://127.0.0.1:' + server.address().port + prefix,
    flush: async () => {},
    async close() {
      controller.abort()
      server.closeAllConnections()
      server.close()
    },
  }
}

// Some loopback servers advertise less context than the saved API profile.
// Probe only the conventional local route and never pass credentials or follow redirects.
export async function fitLocalProfile(row) {
  if (!row?.local || row.protocol !== 'chat') return row
  const url = new URL(row.base)
  if (!['localhost','127.0.0.1','[::1]'].includes(url.hostname) || url.pathname !== '/v1') return row
  try {
    const res = await fetch(new URL('/props', url), {
      redirect:'error', signal:AbortSignal.timeout(800)
    })
    if (!res.ok || !/application\/json/i.test(res.headers.get('content-type') ?? '')) {
      await res.body?.cancel()
      return row
    }
    const parts = []
    let length = 0
    for await (const part of res.body) {
      if ((length += part.length) > 262144) return row
      parts.push(part)
    }
    const props = JSON.parse(Buffer.concat(parts).toString())
    const n = props.n_ctx_seq ?? props.default_generation_settings?.n_ctx
    if (Number.isSafeInteger(n) && n >= 2048 && n < row.context)
      return { ...row, context:n, max:Math.min(row.max, row.explicitMax ? n - 64 : Math.floor(n / 2)) }
  } catch { /* optional metadata */ }
  return row
}
