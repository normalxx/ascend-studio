import {responseFrames,jsonResponseFrames} from './response-stream.mjs'
import {chatFrames,validatedChat} from './chat-stream.mjs'
import {ProtocolError,uniqueJson} from './strict-json.mjs'
import { randomUUID, randomBytes, createHmac } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { sortTools } from './responses.mjs'
import {providerCache} from '../core/cache.mjs'

import {apiAddress,apiRoutes,cloudAlias} from './api-address.mjs'
import {toOllama,ollamaChat} from './ollama.mjs'
import {probeRequest,inspectProbe} from './api-diagnostics.mjs'
export {apiRoutes}
export function normalize(raw, previous, storage, discover = false) {
  const {base,loopback} = apiAddress(raw)
  const protocol = raw.protocol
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
    label: String(raw.label || model || new URL(base).hostname)
      .trim()
      .slice(0, 72),
    protocol,
    base,
    local: loopback && !cloudAlias(model),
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
async function fetchUpstream(row, key, route, body, signal) {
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
    const info = await readJson(result,65536).catch(() => null)
    if (row.local && result.status===429 && info?.error?.code==='local_busy')
      throw Error('HTTP 429 · 本地模型队列已满。请等其他任务结束后重试。')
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
async function readJson(reply, limit = 4 * 1024 * 1024) {
  if (/text\/html/i.test(reply.headers.get('content-type') || '')) {
    await reply.body?.cancel()
    throw Error('服务返回了网页。请检查 API 根地址是否包含 /v1。')
  }
  const chunks = []
  let size = 0
  if (!reply.body) throw Error('接口返回空响应。')
  for await (const chunk of reply.body) {
    if ((size += chunk.length) > limit) throw Error('接口响应过大。')
    chunks.push(chunk)
  }
  try { return uniqueJson(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))) }
  catch { throw Error('服务未返回有效的 JSON，请检查地址和接口协议。') }
}
function deadline(ms,outside) {
  const timeout=AbortSignal.timeout(ms)
  return outside ? AbortSignal.any([outside,timeout]) : timeout
}
export async function listModels(row, key, outside) {
  const route = row.protocol === 'ollama' ? '/api/tags' : '/models'
  const reply = await fetchUpstream(row, key, route, null, deadline(18000,outside))
  const body = await readJson(reply)
  const models = body?.data ?? body?.models
  const ids = (Array.isArray(models) ? models : [])
    .map(v => row.protocol === 'ollama' ? v?.name ?? v?.model : v?.id ?? v?.name)
    .filter(id => typeof id === 'string')
    .map(id => row.protocol === 'gemini' ? id.replace(/^models\//, '') : id)
    .filter(id => id && id.length <= 200 && !/[\s?#\\\x00-\x1f]/.test(id) && !id.includes('..') &&
      (row.protocol !== 'gemini' || /^[\w.-]+$/.test(id)))
  if (!ids.length) throw Error('服务没有列出模型，可以手动输入模型 ID。')
  return [...new Set(ids)].sort().slice(0, 2000)
}
function chatLimits(row, body) {
  const n = body.max_tokens ?? body.max_completion_tokens
  const limit = Number.isSafeInteger(n) && n > 0 ? Math.min(n,row.max) : row.max
  delete body.max_tokens
  delete body.max_completion_tokens
  const host = new URL(row.base).hostname
  if (host === 'api.openai.com') body.max_completion_tokens = limit
  else body.max_tokens = limit
  if (host === 'api.deepseek.com') {
    const think = ['low','high','max'].includes(row.effort)
    body.thinking = {type:think ? 'enabled' : 'disabled'}
    if (think) body.reasoning_effort = row.effort
  }
}
async function confirmLocal(row, key, signal) {
  if (row.protocol !== 'ollama' || !row.local) return
  const r = await fetchUpstream(row,key,'/api/show',{model:row.model},signal)
  const info = await readJson(r,16 * 1024 * 1024)
  if (info?.remote_model || info?.remote_host || info?.remote || cloudAlias(row.model))
    throw Error('此 Ollama 模型在云端运行，请使用云端连接或选择本地权重。')
  if (!info || info.error || !(info.details || info.model_info))
    throw Error('无法确认 Ollama 模型信息，请检查本地服务。')
  return info.thinking?.values
}
export async function check(row, key, tools = false, outside) {
  const start = Date.now()
  const body = probeRequest(row, tools)
  const route = row.protocol === 'gemini'
    ? '/models/' + row.model + ':generateContent' : apiRoutes[row.protocol]
  const signal = deadline(row.local ? 180000 : 90000,outside)
  if (row.protocol === 'chat') chatLimits({...row,effort:'off'},body)
  await confirmLocal(row,key,signal)
  const outgoing = row.protocol === 'ollama' ? toOllama({...body,think:false},row) : body
  const r = await fetchUpstream(row,key,route,outgoing,signal)
  let value, timing
  if (row.protocol === 'ollama') {
    for await (const reply of ollamaChat(r,outgoing,undefined,t=>{timing=t})) value = reply
  } else value = await readJson(r)
  const served = inspectProbe(row,value,tools)
  return {ms:Date.now()-start,...(timing?{timing}:{}),model:row.model,served:served && (!key || !served.includes(key)) ? served : undefined,tools}
}
// Only a fresh, local /props response can opt an Ascend endpoint into
// temporary prefix reuse. Never persist a cache key in a connection record.
const memoryEndpoints=new WeakMap()
const salt=randomBytes(32)
function localScope(row,scope) {
  if(!scope || !Array.isArray(scope) || !scope[0] || !row.local ||
      !['chat','responses'].includes(row.protocol) || row.model!=='ascend-local' ||
      !memoryEndpoints.has(row) || memoryEndpoints.get(row)!==row.base || process.env.ASCEND_API_PREFIX==='0')return
  return createHmac('sha256',salt).update(JSON.stringify([row.base,row.id,row.protocol,scope])).digest('hex')
}

// A different loopback capability is generated for every turn. No upstream keys in agent config.
export async function apiRelay(row, key, report = () => {}, meter, {firstMs=90000,idleMs=45000,beforeSend,dispatchCheck,outside,memoryScope}={}) {
  const prefix = '/' + randomBytes(24).toString('hex') + '/v1'
  const controller = new AbortController()
  let count = 0
  const server = createServer(async (req, res) => {
    const route =
      row.protocol === 'gemini'
        ? '/models/' + row.model + ':streamGenerateContent?alt=sse'
        : row.protocol === 'ollama' ? apiRoutes.chat : apiRoutes[row.protocol]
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
      delete body.prompt_cache_key
      delete body.prompt_cache_retention
      // The upstream limit is a ceiling. Never undo the per-turn reservation.
      const capped = (n) =>
        Number.isSafeInteger(n) && n > 0 ? Math.min(n, row.max) : row.max
      if (row.protocol === 'responses') {
        body.store = false
        delete body.previous_response_id
        body.max_output_tokens = capped(body.max_output_tokens)
        delete body.client_metadata
        delete body.include
        if (body.reasoning?.effort === 'none') delete body.reasoning
      }
      if (row.protocol === 'chat' || row.protocol === 'ollama') {
        delete body.store
        chatLimits(row,body)
        if (Array.isArray(body.tools)) sortTools(body.tools)
      }
      if (row.protocol === 'anthropic')
        body.max_tokens = capped(body.max_tokens)
      if (row.protocol === 'gemini')
        body.generationConfig = {
          ...body.generationConfig,
          maxOutputTokens: capped(body.generationConfig?.maxOutputTokens),
        }
      const scope=localScope(row,memoryScope)
      if(scope)body.prompt_cache_key=scope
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
        const levels=await confirmLocal(row,key,signal)
        const outgoing = row.protocol === 'ollama' ? toOllama(body,row,levels) : body
        const target = row.protocol === 'ollama' ? apiRoutes.ollama : route
        // Permission can change while a local daemon reports the selected model.
        signal.throwIfAborted()
        if (row.protocol === 'ollama') dispatchCheck?.(signal)
        const up = await fetchUpstream(row, key, target, outgoing, signal)
        const requestId = up.headers.get('x-request-id') ?? up.headers.get('x-kong-request-id')
        const transport = { type:'agent:transport',host:new URL(row.base).host, model:row.model,
          protocol:row.protocol,status:up.status,requestId:requestId && (!key || !requestId.includes(key)) && /^[\w-]{1,100}$/.test(requestId) ? requestId : undefined }
        report(transport)
        const cache=providerCache(row.protocol,report)
        let announced=false
        function observeResponse(value) {
          cache.observe(value)
          const name=value?.model ?? value?.response?.model ?? value?.message?.model ?? value?.modelVersion
          if (!announced && typeof name==='string' && (!key || !name.includes(key)) && /^[\w./:-]{1,100}$/.test(name)) {
            announced=true
            report({...transport,servedModel:name})
          }
        }
        const type = up.headers.get('content-type') || ''
        if (/text\/html/i.test(type)) {
          await up.body?.cancel()
          throw Error('服务返回了网页。请检查 API 根地址是否包含 /v1。')
        }
        const sse = /text\/event-stream/i.test(type)
        if (row.protocol === 'ollama' || row.protocol === 'responses' ||
            (row.protocol === 'chat' && body.stream && sse)) {
          const contentType = body.stream ? 'text/event-stream' : 'application/json'
          let source
          if(row.protocol==='responses'){
            if(sse)source=responseFrames(up,body,progress)
            else {
              const response=await readJson(up,32*1024*1024)
              progress()
              source=jsonResponseFrames(response,body)
            }
          }else source=row.protocol==='ollama'
            ? ollamaChat(up,outgoing,progress) : chatFrames(up,body,progress)
          for await (const frame of source) {
            observeResponse(frame)
            if (!res.headersSent) res.writeHead(200,{'content-type':contentType,'cache-control':'no-store'})
            const data = JSON.stringify(frame)
            if (!res.write(body.stream ? 'data: '+data+'\n\n' : data))
              await once(res,'drain',{signal})
          }
          cache.finish()
          res.end(body.stream && row.protocol!=='responses' ? 'data: [DONE]\n\n' : '')
          return
        }
        if (row.protocol === 'chat' && !/text\/event-stream/i.test(type)) {
          // Some compatible endpoints ignore stream=true. Check the original
          // argument bytes before the client SDK has a chance to repair them.
          const v = validatedChat(await readJson(up,32*1024*1024),body)
          const c = v.choices[0]
          observeResponse(v)
          cache.finish()
          progress()
          if (!body.stream) {
            res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'})
            res.end(JSON.stringify(v))
            return
          }
          const delta = { ...c.message }
          const tool_calls = delta.tool_calls ?? []
          delete delta.tool_calls
          const base = {id:v.id,model:v.model,object:'chat.completion.chunk',created:v.created}
          const frame = (delta,reason=null,usage) => 'data: '+JSON.stringify({...base,
            choices:[{index:0,delta,finish_reason:reason}],usage})+'\n\n'
          const frames = tool_calls.map((call,index)=>frame({tool_calls:[{...call,index}]}))
          res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store'})
          res.end(frame(delta)+frames.join('')+frame({},c.finish_reason || 'stop',v.usage)+'data: [DONE]\n\n')
          return
        }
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
        if (e instanceof ProtocolError) {
          report({type:'agent:requestError',message:e.message})
          const event=row.protocol==='responses'
            ? {type:'error',code:'invalid_response',message:e.message}
            : {error:{message:e.message,type:'invalid_response'}}
          res.end('data: '+JSON.stringify(event)+'\n\n')
          return
        }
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
  if (!row?.local || !['chat','responses'].includes(row.protocol)) return row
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
    const props = uniqueJson(Buffer.concat(parts).toString())
    const n = props.n_ctx_seq ?? props.default_generation_settings?.n_ctx
    if (!Number.isSafeInteger(n) || n<2048) return row
    const fitted=n<row.context
      ? {...row,context:n,max:Math.min(row.max,row.explicitMax?n-64:Math.floor(n/2))}
      : row
    if(row.model==='ascend-local' && props.capabilities?.prompt_cache_key==='memory-v1' &&
       /^ascend-graph-[a-z0-9_-]+$/.test(props.execution_path)){
      const local={...fitted}
      memoryEndpoints.set(local,row.base)
      return local
    }
    return fitted
  } catch { /* optional metadata */ }
  return row
}
