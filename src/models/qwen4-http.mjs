import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { chatPrompt, parseToolCalls } from './qwen4-chat.mjs'

async function readBody(request) {
  const parts = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > 8*1024*1024) throw Error('Request too large')
    parts.push(chunk)
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'))
}

function json(res, data, status = 200) {
  res.writeHead(status,{'content-type':'application/json'})
  res.end(JSON.stringify(data))
}

// Streaming and non-streaming clients share the same token stream. When tools
// are available, hold their markup until a complete call has been validated.
function output(res, responses, stream, tools) {
  const created = Math.floor(Date.now()/1000), model = 'ascend-local'
  const id = (responses ? 'resp_' : 'chatcmpl-')+randomUUID()
  const messageId = 'msg_'+randomUUID()
  let started = false, part = false, sequence = 0, sent = 0
  const response = {id,object:'response',created_at:created,model,status:'in_progress',output:[]}
  const chat = {id,object:'chat.completion.chunk',created,model}
  const message = {id:messageId,type:'message',role:'assistant',status:'in_progress',content:[]}
  const send = value => res.write('data: '+JSON.stringify(value)+'\n\n')
  const event = (type,fields) => {
    res.write('event: '+type+'\n')
    send({type,sequence_number:sequence++,...fields})
  }
  const delta = (data, finish_reason=null, extra={}) =>
    send({...chat,choices:[{index:0,delta:data,finish_reason}],...extra})
  function begin() {
    if (started) return
    started = true
    res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache'})
    if (responses) event('response.created',{response})
    else delta({role:'assistant'})
  }
  const idx = {output_index:0,item_id:messageId,content_index:0}
  function text(value) {
    if (!stream || res.destroyed || !value) return
    sent += value.length
    begin()
    if (!responses) return delta({content:value})
    if (!part) {
      event('response.output_item.added',{output_index:0,item:message})
      event('response.content_part.added',{...idx,part:{type:'output_text',text:'',annotations:[]}})
      part = true
    }
    event('response.output_text.delta',{...idx,delta:value})
  }

  // Emit ordinary prose immediately even when the agent advertises tools.
  // Keep only a possible marker suffix until the next token resolves it.
  const marker = '<tool_call>'
  let pending = '', held = false
  function onText(chunk) {
    if (!stream || held) return
    if (!tools.length) return text(chunk)
    pending += chunk
    let cut = pending.indexOf(marker)
    if (cut >= 0) held = true
    else {
      let n = Math.min(marker.length-1,pending.length)
      while (n && !pending.endsWith(marker.slice(0,n))) n--
      cut = pending.length-n
    }
    if (cut) text(pending.slice(0,cut))
    pending = pending.slice(cut)
  }

  function finish(result) {
    const calls = result.finish_reason === 'stop' ? parseToolCalls(result.text,tools) : []
    const content = calls.length ? (result.text.split(marker,1)[0] || null) : result.text
    const reason = calls.length ? 'tool_calls' : result.finish_reason
    const {prompt_n:input, predicted_n:generated} = result.timings
    if (stream) {
      begin()
      if (content) text(content.slice(sent))
    }
    if (!responses) {
      const usage = {prompt_tokens:input,completion_tokens:generated,total_tokens:input+generated}
      if (Number.isSafeInteger(result.timings.cache_n))
        usage.prompt_tokens_details = {cached_tokens:result.timings.cache_n}
      const extra = {usage,timings:result.timings,...(result.kv_cache?{kv_cache:result.kv_cache}:{})}
      if (!stream) {
        const msg = {role:'assistant',content,...(calls.length?{tool_calls:calls}:{})}
        return json(res,{...chat,object:'chat.completion',choices:[{index:0,message:msg,finish_reason:reason}],...extra})
      }
      if (calls.length) delta({tool_calls:calls.map((call,index)=>({index,...call}))})
      delta({},reason,extra)
      return res.end('data: [DONE]\n\n')
    }

    if (content !== null) {
      const entry = {type:'output_text',text:content,annotations:[]}
      message.content.push(entry)
      message.status = reason==='length'?'incomplete':'completed'
      response.output.push(message)
      if (stream) {
        event('response.output_text.done',{...idx,text:content})
        event('response.content_part.done',{...idx,part:entry})
        event('response.output_item.done',{output_index:0,item:message})
      }
    }
    if (calls.length) {
      for (const call of calls) {
        const index = response.output.length
        const item = {type:'function_call',id:'fc_'+randomUUID(),call_id:call.id,
          name:call.function.name,arguments:call.function.arguments,status:'completed'}
        response.output.push(item)
        if (stream) {
          const fields = {output_index:index,item_id:item.id}
          event('response.output_item.added',{output_index:index,item:{...item,arguments:'',status:'in_progress'}})
          event('response.function_call_arguments.delta',{...fields,delta:item.arguments})
          event('response.function_call_arguments.done',{...fields,arguments:item.arguments,name:item.name})
          event('response.output_item.done',{output_index:index,item})
        }
      }
    }
    response.status = reason==='length'?'incomplete':'completed'
    if (reason==='length') response.incomplete_details = {reason:'max_output_tokens'}
    response.usage = {input_tokens:input,output_tokens:generated,total_tokens:input+generated}
    if (Number.isSafeInteger(result.timings.cache_n))
      response.usage.input_tokens_details = {cached_tokens:result.timings.cache_n}
    response.timings = result.timings
    if (result.kv_cache) response.kv_cache=result.kv_cache
    if (!stream) return json(res,response)
    event('response.'+response.status,{response})
    res.end()
  }
  return {onText,finish}
}

async function handle(worker,req,res) {
  const route = req.url.split('?')[0]
  if (req.headers.origin || !req.headers.host?.startsWith('127.0.0.1:'))
    return json(res,{error:{message:'Local clients only'}},403)
  if (req.method==='GET') {
    if (route==='/health') return json(res,{status:'ok'})
    if (route==='/props') return json(res,{...worker.info,n_ctx_seq:worker.context,
      execution_path:worker.executionPath ?? 'qwen4-dflash2',capabilities:{text_generation:true,kv_store:false,
        prompt_cache:worker.info?.prefix === true, encrypted_snapshots:worker.info?.snapshots === true}})
    if (route==='/v1/models') return json(res,{object:'list',data:[{id:'ascend-local',object:'model'}]})
  }
  if (req.method==='POST' && route==='/apply-template' && worker.count) {
    const control = new AbortController()
    res.once('close',()=>{if(!res.writableEnded) control.abort()})
    const body=await readBody(req)
    const tokens=await worker.count(body,control.signal)
    const result={ascend_token_count:tokens}
    // Measure the serialized cost including separators and call instructions.
    // The comparison is tokenizer-only. It does not run the model or touch KV.
    if(body.ascend_measure_tools===true && body.tools?.length && body.tool_choice!=='none'){
      try{
        const plain=await worker.count({...body,tools:[]},control.signal)
        if(Number.isSafeInteger(plain)&&plain>0&&plain<tokens){
          result.ascend_tool_tokens=tokens-plain
          if(worker.info?.architecture?.startsWith('qwen'))result.ascend_fixed_tool_prefix=true
        }
      }catch{control.signal.throwIfAborted()}
    }
    return json(res,result)
  }
  if (req.method!=='POST'|| !['/v1/chat/completions','/v1/responses'].includes(route))
    return json(res,{error:{message:'Unknown route'}},404)
  const controller = new AbortController()
  res.once('close',()=>{if (!res.writableEnded) controller.abort()})
  const body = await readBody(req)
  const prompt = worker.prompt ? worker.prompt(body) : chatPrompt(body)
  const wire = output(res,route==='/v1/responses',body.stream===true,prompt.tools)
  const request = {prompt, scope:req.headers['x-ascend-cache-scope'], temperature:body.temperature ?? 0, top_p:body.top_p ?? 0.95,
    top_k:body.top_k ?? 20, seed:body.seed,
    max:body.max_tokens ?? body.max_completion_tokens ?? body.max_output_tokens ?? Math.min(2048,worker.context-1)}
  const result = await worker.generate(request,{signal:controller.signal,
    onText:wire.onText})
  if (!res.destroyed) wire.finish(result)
}

export async function startLocalApi(worker) {
  const server = createServer((req,res) => handle(worker,req,res).catch(error=>{
    if (res.destroyed) return
    if (res.headersSent) return res.destroy()
    const message = /^(Invalid |Empty prompt|Context length|Qwen4 )/.test(error.message)
      ? error.message : 'Invalid generation request'
    json(res,{error:{message}},400)
  }))
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  return {endpoint:'http://127.0.0.1:'+server.address().port,close(){
    server.close()
    server.closeAllConnections()
  }}
}
