import { md } from '../ui/markdown.mjs'
import { validArguments } from '../tools/arguments.mjs'
import { randomUUID } from 'node:crypto'
import {imagePart,inlineImage} from './image-input.mjs'

function textOf(value) {
  if (value == null) return ''
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) throw Error('Invalid message')
  return value.map(part=>{
    if (imagePart(part)||typeof part?.text !== 'string') throw Error('Qwen4 DFlash2 requires text input')
    return part.text
  }).join('')
}

// The native template links tool outputs by position. Restore the original
// call order when parallel tools finish in a different order.
function orderResults(messages) {
  const slots = new Map()
  for (let i=0; i<messages.length;) {
    const m = messages[i]
    if (m.role !== 'tool') {
      if (m.role !== 'assistant') slots.clear()
      for (const call of m.tool_calls ?? []) {
        const id = call.call_id ?? call.id
        if (id) slots.set(id,slots.size)
      }
      i++
      continue
    }
    const start = i
    while (messages[i]?.role === 'tool') i++
    const group = messages.slice(start,i)
    if (slots.size && group.some(item=>item.tool_call_id)) {
      const seen = new Set()
      for (const {tool_call_id:id} of group) {
        if (!slots.has(id) || seen.has(id)) throw Error('Invalid tool result ID')
        seen.add(id)
      }
      group.sort((a,b)=>slots.get(a.tool_call_id)-slots.get(b.tool_call_id))
      messages.splice(start,group.length,...group)
    }
    slots.clear()
  }
}

// Keep the prefix used to start generation when rendering the same turn
// as history. Hybrid recurrent checkpoints cannot rewind a changed suffix.
const assistantStart = '<think>\n\n</think>\n\n'

export function chatPrompt(body, templateTurns = false, vision = false) {
  let image
  const turns = []
  const messages = []
  if (body.instructions) messages.push({role:'system',content:body.instructions})
  const history = body.messages ?? body.input
  if (typeof history === 'string') messages.push({role:'user',content:history})
  else if (Array.isArray(history)) {
    for (const m of history) {
      if (m.type === 'function_call_output') messages.push({role:'tool',content:m.output,tool_call_id:m.call_id})
      else if (m.type === 'function_call') messages.push({role:'assistant',tool_calls:[m]})
      else if (m.type !== 'reasoning') messages.push(m)
    }
  }
  orderResults(messages)
  if (!messages.length) throw Error('Empty prompt')
  const tools = body.tool_choice === 'none' ? [] : (body.tools ?? [])
    .filter(t=>t.type==='function').map(t=>t.function ?? t)
  let text = '', bytes = 0
  const plain = []
  function append(value, literal=false) {
    if (!value) return
    const end = bytes + Buffer.byteLength(value)
    if (literal) plain.push([bytes,end])
    text += value
    bytes = end
  }
  function turn(role, value) {
    if (templateTurns) turns.push({role,content:value})
    append('<|im_start|>'+role+'\n')
    append(value,true)
    append('<|im_end|>\n')
  }
  if (tools.length) {
    const instructions = 'Available tools:\n<tools>\n'+tools.map(t=>JSON.stringify(t)).join('\n')+
      '\n</tools>\nTo call a tool output only <tool_call>\n<function=NAME>\n<parameter=KEY>\nVALUE\n</parameter>\n</function>\n</tool_call>. Use the exact tool and parameter names.'
    const system = messages[0].role === 'system' ? textOf(messages.shift().content)+'\n\n' : ''
    turn('system', system+instructions)
  }
  for (const m of messages) {
    const role = m.role === 'developer' ? 'system' : m.role
    if (!['user','system','assistant','tool'].includes(role)) throw Error('Invalid message role')
    append('<|im_start|>'+(role==='tool'?'user':role)+'\n')
    const start = text.length
    if (role==='tool') append('<tool_response>\n')
    if(Array.isArray(m.content)&&m.content.some(imagePart)){
      if(!vision||templateTurns)throw Error('Invalid image request. Load a compatible vision projector.')
      if(role!=='user'||tools.length||m.tool_calls)throw Error('Invalid image role or tool access')
      for(const part of m.content){
        if(imagePart(part)){
          if(image)throw Error('Invalid image count. Send one image per request.')
          image={...inlineImage(part),offset:bytes}
        }else append(textOf([part]),true)
      }
    }else{
      const content = textOf(m.content)
      if (role==='assistant' && !templateTurns && !content.startsWith('<think>')) append(assistantStart)
      append(content,true)
    }
    if (role==='tool') append('\n</tool_response>')
    if (role==='assistant') for (const item of m.tool_calls ?? []) {
      const fn = item.function ?? item
      const values = typeof fn.arguments === 'string' ? JSON.parse(fn.arguments) : fn.arguments
      append('<tool_call>\n<function=')
      append(fn.name,true)
      append('>\n')
      for (const [key,val] of Object.entries(values ?? {})) {
        append('<parameter='+key+'>\n'+(typeof val==='string'?val:JSON.stringify(val))+'\n</parameter>\n',true)
      }
      append('</function>\n</tool_call>')
    }
    if (templateTurns) turns.push({role:role==='tool'?'user':role,content:text.slice(start)})
    append('<|im_end|>\n')
  }
  append('<|im_start|>assistant\n'+assistantStart)
  if (image) return {text,plain,tools,image,...(templateTurns ? {turns} : {})}
  return {text,plain,tools,...(templateTurns ? {turns} : {})}
}

// JSON.parse silently keeps the last duplicate key. Reject the whole batch
// instead, including duplicate keys spelled with JSON escapes.
function uniqueJson(source) {
  const parsed = JSON.parse(source)
  const scopes = []
  for (const [token] of source.matchAll(/"(?:\\.|[^"\\])*"\s*:?|[{}]/g)) {
    if (token === '{') scopes.push(new Set())
    else if (token === '}') scopes.pop()
    else if (token.endsWith(':')) {
      const key = JSON.parse(token.slice(0,-1))
      if (scopes.at(-1).has(key)) throw Error('Duplicate argument')
      scopes.at(-1).add(key)
    }
  }
  return parsed
}

function xmlArgs(source, schema) {
  return parseParameters(source,schema,/\s*<parameter=([^\s<>]+)>([\s\S]*?)<\/parameter>/y)
}

function namedXmlArgs(source, schema) {
  return parseParameters(source,schema,/\s*<parameter name="([^\s<>"'&]+)">([\s\S]*?)<\/parameter>/y)
}

function parseParameters(source, schema, parameter) {
  const args = Object.create(null)
  let offset = 0
  while (offset < source.length) {
    parameter.lastIndex = offset
    const match = parameter.exec(source)
    if (!match) {
      if (!source.slice(offset).trim()) break
      throw Error('Incomplete arguments')
    }
    const [,key,raw] = match
    if (Object.hasOwn(args,key) || /<\/?(?:parameter|function|tool_call|invoke|function_calls)(?:[=>\s]|$)/.test(raw))
      throw Error('Invalid argument')
    const value = raw.replace(/^\r?\n|\r?\n$/g,'')
    const kind = schema?.properties?.[key]?.type
    args[key] = value
    if (kind !== 'string') {
      try { args[key] = uniqueJson(value) }
      catch (error) {
        if (!(error instanceof SyntaxError)) throw error
      }
    }
    offset = parameter.lastIndex
  }
  return args
}

// Parse the marker in its original Markdown context using the same rules as
// the transcript. Quoted continuation lines, lists and tab stops are contextual.
function topLevelMarker(prefix) {
  if (!prefix) return true
  if (prefix.includes('</tool_call>') || /[`]|~~~|[\\'"]$/.test(prefix)) return false
  if (/(?:^|[\r\n])(?: {4}| {0,3}\t)[^\r\n]*$/.test(prefix)) return false
  const marker = '<tool_call>'
  const tokens = md.parse(prefix + marker, {})
  const inline = tokens.at(-2)
  return tokens.at(-1)?.type === 'paragraph_close' &&
    inline?.type === 'inline' && inline.level === 1 &&
    inline.children.at(-1)?.type === 'text' &&
    inline.children.at(-1).content.endsWith(marker)
}

function checkedCall(tool,args) {
  if(!validArguments(tool,args))throw Error('Invalid tool arguments')
  return {id:'call_'+randomUUID(),type:'function',function:{name:tool.name,arguments:JSON.stringify(args)}}
}

// Some Qwen packs generate an invocation envelope even with the ChatML
// template. Accept only a whole, standalone envelope. No example prose,
// quoted blocks, mixed formats or valid prefix of an invalid batch.
function invocations(text,tools) {
  const open='<function_calls>',close='</function_calls>'
  const prefix=text.slice(0,text.indexOf(open))
  const block=text.trim()
  if(prefix.trim() || !topLevelMarker(prefix) || !block.startsWith(open) || !block.endsWith(close))return []
  const source=block.slice(open.length,-close.length).trim()
  const invoke=/\s*<invoke name="([^\s<>"'&]+)">([\s\S]*?)<\/invoke>/y
  const calls=[]
  while(invoke.lastIndex<source.length){
    const match=invoke.exec(source)
    if(!match)return []
    const tool=tools.find(t=>t.name===match[1])
    if(!tool)return []
    calls.push(checkedCall(tool,namedXmlArgs(match[2],tool.parameters)))
  }
  return calls
}

export function parseToolCalls(text, tools) {
  if (!tools.length) return []
  if (/<\/?(?:function_calls|invoke)(?=[\s>]|$)/.test(text)){
    if(!text.includes('<function_calls>') || text.includes('<tool_call>'))return []
    try { return invocations(text,tools) } catch { return [] }
  }
  if (!text.includes('<tool_call>')) return []
  // A tool batch must consume the entire suffix. Fail closed on Markdown
  // examples, orphan delimiters, malformed siblings and unknown functions.
  const [prefix,...blocks] = text.split('<tool_call>')
  const calls = []
  try {
    if (!topLevelMarker(prefix)) return []
    for (const [index, raw] of blocks.entries()) {
      const end = raw.indexOf('</tool_call>')
      const gap = raw.slice(end+'</tool_call>'.length)
      if (end<0 || gap.trim() || (index+1 < blocks.length && !topLevelMarker(gap))) return []
      const body = raw.slice(0,end).trim()
      const xml = /^<function=([^\s<>]+)>([\s\S]*)<\/function>$/.exec(body)
      const data = xml ? null : uniqueJson(body)
      const name = xml ? xml[1] : data.name
      const tool = tools.find(t=>t.name===name)
      if (!tool) return []
      const args = xml ? xmlArgs(xml[2],tool.parameters) :
        typeof data.arguments==='string' ? uniqueJson(data.arguments) : data.arguments
      calls.push(checkedCall(tool,args))
    }
  } catch { return [] }
  return calls
}
