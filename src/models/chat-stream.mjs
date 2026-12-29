import {eventFrames,frameLimit as limit} from './event-frames.mjs'
import {ProtocolError,uniqueJson} from './strict-json.mjs'
import {validArguments} from '../tools/arguments.mjs'

const incomplete = () => new ProtocolError('工具调用或参数无效，本批次未执行。')
const badStream = () => new ProtocolError('聊天流缺少结束标记或消息无效，请检查服务。')
// Some SDKs repair partial JSON before dispatch. Validate the original bytes
// and the complete parallel batch before handing any call to a client.
class Calls {
  constructor(body) {
    this.tools = new Map((body.tool_choice === 'none' ? [] : body.tools ?? [])
      .filter(t => t?.type === 'function').map(t => [t.function.name,t.function]))
    this.items = new Map()
    this.size = 0
  }
  append(batch) {
    if (!Array.isArray(batch)) throw incomplete()
    for (const [position,entry] of batch.entries()) {
      const index = entry?.index ?? position
      if (!Number.isSafeInteger(index) || index < 0 || index >= 48 ||
          (entry?.type && entry.type !== 'function')) throw incomplete()
      const part = entry?.function
      const state = this.items.get(index) ?? {id:'',type:'function',function:{name:'',arguments:''}}
      if (entry?.id != null) {
        if (typeof entry.id !== 'string' || entry.id.length > 256 ||
            (state.id && state.id !== entry.id)) throw incomplete()
        state.id = entry.id
      }
      if (part?.name != null) {
        if (typeof part.name !== 'string') throw incomplete()
        if (state.function.name !== part.name) state.function.name += part.name
        if (state.function.name.length > 256) throw incomplete()
      }
      if (part?.arguments != null) {
        if (typeof part.arguments !== 'string' || (this.size += part.arguments.length) > limit)
          throw incomplete()
        state.function.arguments += part.arguments
      }
      this.items.set(index,state)
    }
  }
  finish(reason) {
    if (reason !== 'tool_calls' || this.items.size === 0) throw incomplete()
    const ids = new Set(), result = []
    for (let i=0;i<this.items.size;i++) {
      const call = this.items.get(i)
      if (!call?.id || ids.has(call.id)) throw incomplete()
      ids.add(call.id)
      let args
      try { args = uniqueJson(call.function.arguments) } catch { throw incomplete() }
      if (!validArguments(this.tools.get(call.function.name),args)) throw incomplete()
      result.push(call)
    }
    return result
  }
}

export function validatedChat(value,body) {
  const choice = value?.choices?.[0]
  if (value?.error || !choice?.message || choice.message.function_call) throw badStream()
  if (choice.message.tool_calls != null && !Array.isArray(choice.message.tool_calls)) throw incomplete()
  if (choice.message.tool_calls?.length || choice.finish_reason === 'tool_calls') {
    if (value.choices.length !== 1) throw incomplete()
    const calls = new Calls(body)
    calls.append(choice.message.tool_calls)
    choice.message.tool_calls = calls.finish(choice.finish_reason)
  }
  return value
}

export async function* chatFrames(response,body,progress) {
  const calls = new Calls(body)
  let terminal, ended = false, meaningful = false, tailBytes = 0
  const tail = []
  for await (const {value,done,size} of eventFrames(response,badStream)) {
    if (done) { ended=true;break }
    if (!value || value.error || !Array.isArray(value.choices) || value.choices.length>1)
      throw badStream()
    if (!value.choices.length) {
      if (terminal) {
        if ((tailBytes += size) > limit || tail.length >= 16) throw badStream()
        tail.push(value)
      } else yield value
      continue
    }
    const c = value.choices[0]
    if (terminal || !c || (c.index ?? 0) !== 0 || c.delta?.function_call || c.message) throw badStream()
    const delta = c.delta ?? {}
    if (typeof delta !== 'object' || Array.isArray(delta)) throw badStream()
    const batch = Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0
    if (delta.tool_calls != null) {
      calls.append(delta.tool_calls)
      delete delta.tool_calls
    }
    if (delta.content || delta.reasoning_content || delta.reasoning || c.finish_reason || batch) {
      progress()
      meaningful = true
    }
    if (c.finish_reason) terminal = value
    else if (Object.keys(delta).some(key => key !== 'role' && delta[key]) || value.usage) yield value
  }
  if (calls.items.size || terminal?.choices[0].finish_reason === 'tool_calls') {
    const complete = calls.finish(terminal?.choices[0].finish_reason)
    const {id,created,model,object} = terminal
    for (const [index,call] of complete.entries()) {
      const delta = {tool_calls:[{...call,index}]}
      yield {id,created,model,object,choices:[{index:0,delta,finish_reason:null}]}
    }
  }
  if (!meaningful || (!ended && !terminal)) throw badStream()
  if (terminal) yield terminal
  yield* tail
}
