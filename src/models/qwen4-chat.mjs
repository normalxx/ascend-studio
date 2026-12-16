import { randomUUID } from 'node:crypto'

function textOf(value) {
  if (value == null) return ''
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) throw Error('Invalid message')
  return value.map(part=>{
    if (typeof part.text !== 'string') throw Error('Qwen4 DFlash2 requires text input')
    return part.text
  }).join('')
}

export function chatPrompt(body) {
  const messages = []
  if (body.instructions) messages.push({role:'system',content:body.instructions})
  const history = body.messages ?? body.input
  if (typeof history === 'string') messages.push({role:'user',content:history})
  else if (Array.isArray(history)) {
    for (const m of history) {
      if (m.type === 'function_call_output') messages.push({role:'tool',content:m.output})
      else if (m.type === 'function_call') messages.push({role:'assistant',tool_calls:[m]})
      else if (m.type !== 'reasoning') messages.push(m)
    }
  }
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
    if (role==='tool') append('<tool_response>\n')
    append(textOf(m.content),true)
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
    append('<|im_end|>\n')
  }
  append('<|im_start|>assistant\n<think>\n\n</think>\n\n')
  return {text,plain,tools}
}

export function parseToolCalls(text, tools) {
  const calls = []
  if (!tools.length) return calls
  for (const block of text.matchAll(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g)) {
    const xml = block[1].match(/^<function=([^>]+)>([\s\S]*?)<\/function>$/)
    let name, args
    if (xml) {
      name = xml[1].trim()
      const schema = tools.find(t=>t.name===name)?.parameters
      args = Object.create(null)
      for (const p of xml[2].matchAll(/<parameter=([^>]+)>([\s\S]*?)<\/parameter>/g)) {
        const key = p[1].trim()
        const value = p[2].replace(/^\r?\n|\r?\n$/g,'')
        args[key] = value
        if (schema?.properties?.[key]?.type !== 'string') {
          try { args[key] = JSON.parse(value) } catch {}
        }
      }
    } else {
      try {
        const data = JSON.parse(block[1])
        name = data.name
        args = typeof data.arguments==='string' ? JSON.parse(data.arguments) : data.arguments
      } catch { continue }
    }
    if (!tools.some(t=>t.name===name) || !args || typeof args !== 'object' || Array.isArray(args)) continue
    calls.push({id:'call_'+randomUUID(),type:'function',function:{name,arguments:JSON.stringify(args)}})
  }
  return calls
}
