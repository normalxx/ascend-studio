import {randomUUID} from 'node:crypto'
import {createInterface} from 'node:readline/promises'
import {stripVTControlCharacters} from 'node:util'

// Do not let a model response redraw a terminal, supply invisible commands,
// or inject terminal escape sequences into a confirmation prompt.
export function terminal(value) {
  return stripVTControlCharacters(String(value)).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu,'')
}

export async function promptText(value,signal) {
  if(value!=='-')return value
  let text=''
  process.stdin.setEncoding('utf8')
  const stop=()=>process.stdin.destroy()
  signal.addEventListener('abort',stop,{once:true})
  try{
    for await(const chunk of process.stdin) {
      text+=chunk
      if(Buffer.byteLength(text)>256*1024)throw Error('Prompt too large.')
    }
    signal.throwIfAborted()
    return text
  }finally{signal.removeEventListener('abort',stop)}
}

function decision(req,value) {
  if(value==='allow')return true
  if(value && req.choices?.some(c=>c.id===value))return {choice:value}
  return false
}

export async function confirm(req,signal) {
  if(!process.stdin.isTTY||!process.stderr.isTTY)return false
  const rl=createInterface({input:process.stdin,output:process.stderr})
  const cancel=new AbortController()
  rl.once('SIGINT',()=>cancel.abort())
  try {
    const question=[req.title,req.detail,req.preview,...(req.choices??[]).map(c=>c.id+' = '+c.label),
      'Allow this request? [y/N]'].filter(Boolean).map(terminal).join('\n')
    const value=(await rl.question(question+' ',{signal:AbortSignal.any([signal,cancel.signal])})).trim()
    return decision(req,/^y(es)?$/i.test(value)?'allow':value)
  }catch{return false}finally{rl.close()}
}

// Enforce the frame limit before parsing, including lines split over many
// reads. Do not keep accumulating a malformed message until its newline.
async function* frames(input,signal) {
  const limit=512*1024
  let chunks=[],bytes=0
  const aborted=()=>input.destroy()
  signal.addEventListener('abort',aborted,{once:true})
  try {
    for await(const chunk of input){
      const data=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk)
      let start=0
      while(start<data.length){
        const eol=data.indexOf(10,start)
        const part=data.subarray(start,eol===-1?data.length:eol)
        bytes+=part.length
        if(bytes<=limit && part.length)chunks.push(part)
        if(eol===-1)break
        yield bytes>limit?null:Buffer.concat(chunks,bytes).toString('utf8')
        chunks=[]
        bytes=0
        start=eol+1
      }
    }
    if(bytes && !signal.aborted)yield bytes>limit?null:Buffer.concat(chunks,bytes).toString('utf8')
  } catch(e){if(!signal.aborted)throw e}
  finally{signal.removeEventListener('abort',aborted)}
}

// One active turn owns the workspace and model. Dispatching an approval
// requires both the live turn and an unguessable per-request ID. A late
// answer is never reused for another operation.
export async function serveAgent({agent,input,emit,signal,timeout}) {
  let live,seq=0
  const pending=new Map()
  const stop=()=>live?.cancel?.abort()
  const bad=reason=>emit({type:'error',error:reason})
  function approve(request,abort) {
    if(abort.aborted)return Promise.resolve(false)
    const id=randomUUID()
    const {promise,resolve}=Promise.withResolvers()
    const expire=()=>finish(false)
    const timer=setTimeout(expire,180000)
    function finish(value) {
      if(!pending.delete(id))return
      clearTimeout(timer)
      abort.removeEventListener('abort',expire)
      emit({type:'approval-closed',turn:live.turn,id})
      resolve(value)
    }
    pending.set(id,choice=>finish(decision(request,choice)))
    abort.addEventListener('abort',expire,{once:true})
    emit({type:'approval',turn:live.turn,id,...request})
    return promise
  }
  function begin(message) {
    const turn=++seq
    const cancel=new AbortController()
    const task=live={turn,cancel}
    emit({type:'start',turn})
    task.done=(async()=>{
      let result
      try{
        const deadline=AbortSignal.timeout(timeout*1000)
        const abort=AbortSignal.any([signal,cancel.signal,deadline])
        result=await agent.run(message.text,event=>emit({...event,turn}),approve,abort)
        if(abort.reason===deadline.reason && deadline.aborted)result.error="Task timed out."
      }catch(e){result={status:'failed',error:e.message}}
      finally{live=null}
      emit({type:'result',turn,...result})
    })()
  }
  async function dispatch(message) {
    if(!message||typeof message.type!=='string')return bad('Expected a message type.')
    if(message.type==='answer'){
      const answer=pending.get(message.id)
      if(!answer||live?.turn!==message.turn)return bad('Expired approval.')
      return answer(message.choice)
    }
    if(message.type==='cancel'){
      if(!live || message.turn!==live.turn)return bad('Unknown turn.')
      stop()
      return
    }
    if(live)return bad('Agent busy.')
    if(message.type==='reset'){
      try{await agent.reset();emit({type:'reset'})}catch{bad('Could not reset the session.')}
      return
    }
    if(message.type==='run')return begin(message)
    return bad('Unsupported command.')
  }
  const quit=()=>stop()
  if(signal.aborted)return
  signal.addEventListener('abort',quit,{once:true})
  try {
    for await(const line of frames(input,signal)) {
      if(signal.aborted)break
      if(line===null){bad('Message too large.');continue}
      let message
      try{message=JSON.parse(line)}catch{bad('Invalid JSON.');continue}
      if(message?.type==='close')break
      await dispatch(message)
    }
  } finally {
    signal.removeEventListener('abort',quit)
    stop()
    await live?.done
  }
}
