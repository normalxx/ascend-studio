import {ProtocolError,uniqueJson} from './strict-json.mjs'
import {randomUUID} from 'node:crypto'
import {validArguments} from '../tools/arguments.mjs'

const badCall = () => new ProtocolError('模型返回了不完整或无效的工具调用，本轮未执行。')
const invalid = () => new ProtocolError('Ollama 响应不完整，请检查服务、模型和接口地址。')
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const namePattern = /^[\w.-]{1,128}$/
const limit = 4 * 1024 * 1024

function text(content) {
  if (content == null) return ''
  if (typeof content === 'string') return content
  if (Array.isArray(content) && content.every(p => p?.type === 'text' && typeof p.text === 'string'))
    return content.map(p => p.text).join('')
  throw Error('当前 Ollama 连接仅支持文本消息。')
}

// Match by ID, then restore the original order. Native tool results can have
// only a name, so two invocations of the same tool must not be interchanged.
function history(messages) {
  if (!Array.isArray(messages) || !messages.length) throw invalid()
  const out = []
  const expected = new Map()
  for (const msg of messages) {
    if (msg?.role === 'tool') {
      const item = expected.get(msg.tool_call_id)
      if (!item || item.result) throw badCall()
      item.result = {role:'tool', tool_name:item.name, content:text(msg.content)}
      if ([...expected.values()].every(item => item.result)) {
        for (const {result} of expected.values()) out.push(result)
        expected.clear()
      }
      continue
    }
    if (expected.size) throw badCall()
    const role = msg?.role === 'developer' ? 'system' : msg?.role
    if (!['system','user','assistant'].includes(role)) throw invalid()
    const m = {role, content:text(msg.content)}
    if (role === 'assistant') {
      if (typeof msg.reasoning_content === 'string') m.thinking = msg.reasoning_content
      if (msg.tool_calls?.length) {
        if (!Array.isArray(msg.tool_calls) || msg.tool_calls.length > 128) throw badCall()
        m.tool_calls = msg.tool_calls.map(({id,function:fn}) => {
          if (typeof id !== 'string' || !id || expected.has(id) ||
              typeof fn?.name !== 'string' || !namePattern.test(fn.name)) throw badCall()
          let args = fn.arguments
          if (typeof args === 'string') {
            try { args = uniqueJson(args) } catch { throw badCall() }
          }
          if (!object(args)) throw badCall()
          expected.set(id, {name:fn.name})
          return {function:{name:fn.name,arguments:args}}
        })
      }
    }
    out.push(m)
  }
  if (expected.size) throw badCall()
  return out
}

// A daemon's default can spend the entire output budget thinking before
// emitting a tool call. Respect an explicit request and the provider option.
// Named-only models may expose a minimum level instead of a boolean switch.
function thinkingSetting(body,row,values) {
  if(typeof body.think==='boolean')return body.think
  if(!row.local || row.effort==='provider')return
  if(Array.isArray(values) && !values.includes(false)){
    for(const level of ['none','minimal','low'])if(values.includes(level))return level
  }
  return false
}

export function toOllama(body, row, levels) {
  const options = {num_ctx:row.context,num_predict:Math.min(body.max_tokens ?? row.max,row.max)}
  for (const key of ['temperature','top_p','top_k','seed','frequency_penalty','presence_penalty'])
    if (Number.isFinite(body[key])) options[key] = body[key]
  if (typeof body.stop === 'string') options.stop = [body.stop]
  else if (Array.isArray(body.stop)) options.stop = body.stop
  const request = {model:row.model,messages:history(body.messages),stream:!!body.stream,options}
  if (body.tools?.length && body.tool_choice !== 'none') request.tools = body.tools
  if (body.response_format?.type === 'json_object') request.format = 'json'
  if (body.response_format?.type === 'json_schema') request.format = body.response_format.json_schema?.schema
  const think=thinkingSetting(body,row,levels)
  if(think!==undefined)request.think=think
  return request
}

async function* frames(response) {
  let pending = ''
  const decoder = new TextDecoder('utf-8',{fatal:true})
  const parse = line => {
    if (line.length > limit) throw invalid()
    try { return uniqueJson(line) } catch { throw invalid() }
  }
  for await (const bytes of response.body) {
    pending += decoder.decode(bytes,{stream:true})
    const lines = pending.split('\n')
    pending = lines.pop()
    if (pending.length > limit) throw invalid()
    for (const line of lines) if (line.trim()) yield parse(line)
  }
  pending += decoder.decode()
  if (pending.trim()) yield parse(pending)
}

// Keep the upstream AbortSignal and the downstream reader in the same lifetime.
// Text can stream immediately. No tool name or arguments leave this adapter
// until a terminal record commits the complete batch.
// Ollama reports nanoseconds. Surface only bounded numeric fields to the
// local probe UI, keeping raw service metadata out of the conversation.
function timings(value) {
  const ms=n=>Number.isSafeInteger(n) && n>=0 ? Math.round(n/1e6) : undefined
  const total=ms(value.total_duration), load=ms(value.load_duration)
  const prefill=ms(value.prompt_eval_duration), decode=ms(value.eval_duration)
  if([total,load,prefill,decode].every(n=>n!=null) && Math.max(load,prefill,decode)<=total)
    return {total,load,prefill,decode}
}
export async function* ollamaChat(response, request, progress = () => {}, measured) {
  const id = 'chatcmpl-' + randomUUID()
  const created = Math.floor(Date.now()/1000)
  const definitions = new Map(request.tools?.map(t => [t.function.name,t.function]))
  const calls = []
  let bytes = 0, model = request.model, content = '', thinking = '', first = true
  function chunk(delta, finish_reason = null, usage) {
    if (first) delta.role = 'assistant'
    first = false
    return {id,created,model,object:'chat.completion.chunk',
      choices:[{index:0,delta,finish_reason}],usage}
  }
  for await (const value of frames(response)) {
    if (!object(value) || value.error || typeof value.done !== 'boolean') throw invalid()
    const message = value.message ?? (value.done ? {} : null)
    if (!object(message) || (message.role && message.role !== 'assistant')) throw invalid()
    if (typeof value.model === 'string' && value.model.length <= 200) model = value.model
    const {content:part = '',thinking:thought = '',tool_calls:batch = []} = message
    if (typeof part !== 'string' || typeof thought !== 'string' || !Array.isArray(batch)) throw invalid()
    if (batch.length + calls.length > 128) throw badCall()
    for (const call of batch) {
      const fn = call?.function
      if (!object(fn) || !validArguments(definitions.get(fn.name),fn.arguments)) throw badCall()
      const args = JSON.stringify(fn.arguments)
      if ((bytes += args.length) > limit) throw badCall()
      calls.push({id:'call_' + randomUUID(),type:'function',function:{name:fn.name,arguments:args}})
    }
    if (part || thought || batch.length || value.done) progress()
    if (request.stream) {
      if (part || thought) yield chunk({...(part ? {content:part}:{}),...(thought ? {reasoning_content:thought}:{})})
    } else {
      content += part
      thinking += thought
      if (content.length + thinking.length > limit) throw invalid()
    }
    if (!value.done) continue
    if (value.done_reason && !['length','stop'].includes(value.done_reason)) throw invalid()
    if (calls.length && value.done_reason !== 'stop') throw badCall()
    const reason = value.done_reason === 'length' ? 'length' : calls.length ? 'tool_calls' : 'stop'
    measured?.(timings(value))
    const {prompt_eval_count:prompt_tokens,eval_count:completion_tokens} = value
    const usage = [prompt_tokens,completion_tokens].every(n => Number.isSafeInteger(n) && n >= 0)
      ? {prompt_tokens,completion_tokens,total_tokens:prompt_tokens + completion_tokens} : undefined
    if (request.stream) {
      // Some streaming clients only consume one function delta per frame.
      for (const [index,call] of calls.entries()) yield chunk({tool_calls:[{index,...call}]})
      yield chunk({},reason,usage)
    } else {
      const result = {role:'assistant',content,...(thinking ? {reasoning_content:thinking}:{}),
        ...(calls.length ? {tool_calls:calls}:{})}
      yield {id,created,model,object:'chat.completion',choices:[{index:0,message:result,finish_reason:reason}],usage}
    }
    return
  }
  throw invalid()
}
