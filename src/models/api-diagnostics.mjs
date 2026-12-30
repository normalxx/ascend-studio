import {uniqueJson} from './strict-json.mjs'
const toolName = 'probe_connection'
const parameters = {type:'object',properties:{value:{type:'integer'}},required:['value'],additionalProperties:false}
const definition = {name:toolName,description:'Return the requested integer.',parameters}

export function probeRequest(row, tools) {
  const text = tools ? 'Call probe_connection once with value 37. Do not write a text reply.' : 'Reply with OK.'
  const model = row.model
  const msg = {role:'user',content:text}
  const max = Math.min(row.max ?? 128,tools ? 128 : 64)
  switch (row.protocol) {
    case 'chat':
    case 'ollama':
      return {model,messages:[msg],max_tokens:max,stream:false,
        ...(tools ? {tools:[{type:'function',function:definition}]}:{})}
    case 'responses':
      return {model,input:text,max_output_tokens:max,store:false,stream:false,
        ...(tools ? {tools:[{type:'function',...definition}]}:{})}
    case 'anthropic':
      return {model,messages:[msg],max_tokens:max,
        ...(tools ? {tools:[{name:toolName,description:definition.description,input_schema:parameters}]}:{})}
    case 'gemini':
      return {contents:[{role:'user',parts:[{text}]}],generationConfig:{maxOutputTokens:max},
        ...(tools ? {tools:[{functionDeclarations:[{...definition,parametersJsonSchema:parameters}]}]}:{})}
    default: throw Error('请选择接口协议。')
  }
}

const nonempty = value => typeof value === 'string' && !!value.trim()
const array = value => Array.isArray(value) ? value : []
export function inspectProbe(row, v, tools) {
  const bad = () => Error('未收到有效推理响应。请检查模型 ID 和接口协议。')
  if (!v || v.error) throw bad()
  const first = v.choices?.[0], candidate = v.candidates?.[0]
  let calls = [], visible = false, complete = false
  switch (row.protocol) {
    case 'chat':
    case 'ollama':
      visible = nonempty(first?.message?.content)
      calls = array(first?.message?.tool_calls).map(c => [c?.function?.name,c?.function?.arguments])
      complete = first?.finish_reason === 'tool_calls'
      break
    case 'responses':
      visible = array(v.output).some(o => array(o?.content).some(p => p?.type === 'output_text' && nonempty(p.text)))
      calls = array(v.output).filter(o => o?.type === 'function_call').map(o => [o.name,o.arguments])
      complete = v.status === 'completed'
      break
    case 'anthropic':
      visible = array(v.content).some(p => p?.type === 'text' && nonempty(p.text))
      calls = array(v.content).filter(p => p?.type === 'tool_use').map(p => [p.name,p.input])
      complete = v.stop_reason === 'tool_use'
      break
    case 'gemini': {
      const parts = array(candidate?.content?.parts)
      visible = parts.some(p => !p?.thought && nonempty(p?.text))
      calls = parts.filter(p => p?.functionCall).map(p => [p.functionCall.name,p.functionCall.args])
      complete = candidate?.finishReason === 'STOP'
      break
    }
  }
  if (tools) {
    const [name,raw] = calls[0] ?? []
    let args
    try { args = typeof raw === 'string' ? uniqueJson(raw) : raw } catch {}
    if (!complete || calls.length !== 1 || name !== toolName || args?.value !== 37 || Object.keys(args).length !== 1)
      throw Error('未返回正确的结构化调用。请检查模型与服务端的工具支持。')
  } else if (!visible || calls.length) throw bad()
  const model = v.model ?? v.modelVersion
  return typeof model === 'string' && /^[\w./:-]{1,160}$/.test(model) ? model : undefined
}
