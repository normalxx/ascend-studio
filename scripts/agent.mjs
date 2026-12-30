#!/usr/bin/env node
import {help,optionsFor} from '../src/agents/runner-options.mjs'
import {withSession} from '../src/agents/runner-session.mjs'
import {projectRoot,openRunner,undo} from '../src/agents/runner.mjs'
import {confirm,serveAgent,promptText,terminal} from '../src/agents/runner-io.mjs'
import {maskSecrets} from '../src/core/privacy.mjs'

// Do not pass the local storage key to models or tool subprocesses.
const storageKey=process.env.ASCEND_AGENT_SESSION_KEY
delete process.env.ASCEND_AGENT_SESSION_KEY
const args=process.argv.slice(2)
const machine=args.includes('--stdio')||args.includes('--json')
const control=new AbortController()
const {signal}=control
for(const name of ['SIGINT','SIGTERM'])process.on(name,()=>control.abort())
process.stdout.on('error',()=>control.abort())

function emit(event) {
  if(process.stdout.destroyed)return
  if(machine)process.stdout.write(JSON.stringify(event)+'\n')
  else if(event.type==='result'){
    if(event.text)console.log(terminal(event.text))
    if(event.error)console.error(terminal(event.error))
    if(event.forgotten!=null)console.error(event.forgotten?'Local session removed.':'No local session found.')
    if(event.undone)console.error('Restored checkpoint '+event.undone)
    if(event.status!=='completed')console.error('Task '+event.status)
  }else if(event.type==='change')console.error('Checkpoint '+event.id+' · '+terminal(event.path))
  else if(event.type==='tool'&&event.status!=='running'){
    const {stage,checks}=event
    const detail=checks?checks.passed+'/'+checks.total+' passed':event.status
    console.error([terminal(event.name),stage,detail].filter(Boolean).join(' · '))
  }else if(process.stderr.isTTY){
    if(event.type==='request')console.error('Model request '+event.count)
    if(event.type==='progress'&&event.phase==='plan')console.error('Plan '+event.completed+'/'+event.total)
  }
}

async function main() {
  const o=optionsFor(args)
  if(o.help){console.log(help);return}
  if(o.checks&&!o.stdio&&(o.prompt==='-'||!process.stdin.isTTY||!process.stderr.isTTY))
    throw Error('Use an interactive terminal or --stdio to review project checks.')
  if(o.remote&&!o.stdio && (o.prompt==='-'||!process.stdin.isTTY||!process.stderr.isTTY))
    throw Error('Use an interactive terminal or --stdio to approve external requests.')
  const project=await projectRoot(o.workspace)
  if(o.undo){
    await undo(project,o.undo)
    emit({type:'result',status:'completed',undone:o.undo})
    return
  }
  if(o.forget){
    const forgotten=await withSession(project,o.forget,slot=>slot.remove())
    emit({type:'result',status:'completed',forgotten})
    return
  }
  const prompt=o.stdio?null:await promptText(o.prompt,signal)
  if(!o.stdio&&(!prompt.trim()||Buffer.byteLength(prompt)>256*1024))throw Error('Pass a prompt up to 256 KiB.')
  signal.throwIfAborted()
  if(!machine&&process.stderr.isTTY&&o.gguf)console.error('Loading local weights…')
  return withSession(project,o.session,slot=>execute(o,project,prompt,slot))
}

async function execute(o,project,prompt,slot) {
  const agent=await openRunner(o,project,signal,slot,storageKey)
  try{
    emit({type:'ready',version:1,access:o.access,...agent.describe})
    if(o.stdio){
      await serveAgent({agent,input:process.stdin,emit,signal,timeout:o.timeout})
      await agent.close()
      emit({type:'closed'})
      return
    }
    const timeout=AbortSignal.timeout(o.timeout*1000)
    const approve=o.prompt==='-' || !process.stdin.isTTY ? ()=>false : confirm
    const result=await agent.run(prompt,emit,approve,AbortSignal.any([signal,timeout]))
    if(timeout.aborted)result.error='Task timed out.'
    emit({type:'result',...result})
    process.exitCode={completed:0,partial:2,interrupted:130}[result.status]??1
  }finally{await agent.close()}
}

try{await main()}catch(e){
  emit({type:'result',status:signal.aborted?'interrupted':'failed',
    error:signal.aborted?'Cancelled':maskSecrets(e.message).slice(0,900)})
  process.exitCode=signal.aborted?130:1
}
