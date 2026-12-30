import {randomUUID,createHash} from 'node:crypto'
import {realpath,stat,mkdir} from 'node:fs/promises'
import {homedir} from 'node:os'
import {isAbsolute,join,relative,resolve,sep} from 'node:path'
import {openUnified,member} from './unified.mjs'
import {rollback} from '../core/project.mjs'
import {terminal} from './runner-io.mjs'
import {trimTurns,privateTurn} from './runner-session.mjs'
import {createEncoder} from '../core/vectors.mjs'
import {runnerProgress} from './runner-progress.mjs'
import {maskSecrets} from '../core/privacy.mjs'
import {AscendCore} from '../models/engine.mjs'
import {readModelProfile} from '../models/gguf.mjs'
import {apiRoutes,credential,fitLocalProfile,normalize} from '../models/connections.mjs'
import {modelLimits} from '../models/model-settings.mjs'
import * as checkKit from '../tools/project-check.mjs'
import {cliRuntime} from '../platform/cli-runtime.mjs'

const runtime=cliRuntime()
const inside=(base,path)=>{
  const part=relative(base,path)
  return !isAbsolute(part) && part!=='..' && !part.startsWith('..'+sep)
}

// Runtime programs and executable configuration always come from Studio.
// The workspace supplies project files, never the CLI's providers or tools.
export async function projectRoot(path) {
  if(!path)throw Error('Specify an existing --workspace directory.')
  const workspace=await realpath(resolve(path))
  if(!(await stat(workspace)).isDirectory())throw Error('Invalid workspace')
  const scope=createHash('sha256').update(workspace).digest('hex').slice(0,32)
  const root=join(resolve(process.env.ASCEND_AGENT_STATE || join(homedir(),'.ascend-studio','agent')),scope)
  if(inside(workspace,root))throw Error('Keep the agent state outside the workspace.')
  await mkdir(root,{recursive:true,mode:0o700})
  const directory=await realpath(root)
  if(inside(workspace,directory))throw Error('Keep the agent state outside the workspace.')
  return {directory,workspace}
}

export async function undo(project,id) {
  await rollback(join(project.directory,'studio'),project.workspace,id)
}

function apiSource(options,context,max) {
  const protocol=options.protocol??'chat'
  if(!Object.hasOwn(apiRoutes,protocol))throw Error('This build does not support that API protocol.')
  if(!options.model)throw Error('An API connection requires --model.')
  let hostname
  try{hostname=new URL(options.api).hostname}
  catch{throw Error('Invalid API URL')}
  const loopback=['127.0.0.1','[::1]','localhost'].includes(hostname)
  const profile=normalize({
    base:options.api,model:options.model,protocol,context,
    max:max??Math.min(4096,Math.floor(context/3)),
    auth:options.keyEnv?'env':'none',env:options.keyEnv,
  })
  if(/(?:[-:]cloud)(?:$|:)/i.test(profile.model))profile.local=false
  if(!options.remote && (!loopback || !profile.local))
    throw Error('Only local endpoints and models are enabled. External APIs require --allow-remote and approval.')
  if(!loopback && profile.local)throw Error('Invalid endpoint classification')
  profile.explicitMax=max!=null
  return {profile,key:credential(profile)}
}

export async function openRunner(options,project,signal,slot,storageKey) {
  const {directory,workspace}=project
  const {access,mode,budget}=options
  const context=options.context??8192
  const limits=modelLimits({context,max:options.max},!!options.gguf)
  const checks=options.checks===true
  if(checks){
    if(access!=='ask'||!['auto','build'].includes(mode)||slot||options.session||options.remote||
      options.api!=null||options.keyEnv!=null||options.model!=null||options.protocol!=null||options['disk-cache'])
      throw Error('Checks require one-time approval, without APIs or saved sessions.')
    if(typeof checkKit.checkKind!=='function')throw Error('This build lacks reviewed project checks.')
  }else if(!!options.gguf===!!options.api)throw Error('Choose --gguf or --api.')
  if(!!options.session!==!!slot||slot&&options.remote)throw Error('Local session unavailable.')
  const cache=slot&&options['disk-cache'] ? slot.cache : undefined
  let store,memories=[],encoder
  let core,source,sessionId=randomUUID(),history=[],current,closing
  if(options.gguf){
    const profile=await readModelProfile(resolve(options.gguf))
    signal.throwIfAborted()
    core=new AscendCore(runtime,directory,()=>{},cache)
    const abort=()=>{void core.close().catch(()=>{})}
    signal.addEventListener('abort',abort,{once:true})
    try {
      const active=await core.start({...profile,device:options.device},options.backend??'auto',context,profile)
      signal.throwIfAborted()
      if(options.device && active.device!==options.device)throw Error('The selected device is unavailable.')
      const effective=modelLimits({context:active.context,max:options.max},true,profile.limit)
      // Only the authenticated graph cache supports CLI persistence.
      if(slot&&active.kvCapability)active.kvCapability=false
      source={active,limits:effective}
    } catch(e) {
      await core.close()
      throw e
    } finally {signal.removeEventListener('abort',abort)}
  }else if(checks){
    source={}
  }else{
    source=apiSource(options,limits.context,options.max)
    if(source.profile.local&&source.profile.model==='ascend-local'){
      source.profile=await fitLocalProfile(source.profile)
      signal.throwIfAborted()
    }
  }
  const clean=value=>maskSecrets(source.key ? String(value??'').replaceAll(source.key,'***') : value)
  if(slot){
    try{
      if(source.profile&&!source.profile.local)throw Error('Local session unavailable.')
      const target=source.active?['gguf',source.active.identity]:
        ['api',source.profile.protocol,source.profile.base,source.profile.model,options.keyEnv]
      store=await slot.bind([workspace,access,target],clean,{runtime,secret:storageKey})
      signal.throwIfAborted()
      sessionId=store.value.id
      history=store.value.turns
      memories=store.value.memories
      encoder=createEncoder(runtime)
    }catch(e){await core?.close();throw e}
  }
  const counts=()=>({turns:history.length/2,memories:memories.length})
  const describe=source.active?{
    source:'gguf',backend:source.active.backend,device:source.active.device,
    ...(cache?{workerPid:source.active.pid}:{}),
    route:source.active.executionPath,context:source.active.context,
    max:source.limits.max,
  }:checks?{source:'checks'}:{source:'api',protocol:source.profile.protocol,local:source.profile.local,
    context:source.profile.context,max:source.profile.max}

  if(checks)describe.checks=true
  if(store)describe.session={restored:store.restored,...counts()}

  async function run(text,emit,approve,stop) {
    if(current||closing)throw Error('Agent busy or closed')
    if(typeof text!=='string'||!text.trim()||Buffer.byteLength(text)>256*1024)
      throw Error('Pass a prompt up to 256 KiB.')
    const kind=checks?checkKit.checkKind(text):null
    if(checks&&!['direct','repair'].includes(kind))
      throw Error('Enter one supported project check or a named repair. Shell expressions and free-form tasks are disabled.')
    if(kind==='repair'&&!source.active)throw Error('A named repair requires a local --gguf model.')
    const persist=!!store&&!privateTurn(text,clean)
    const working=store?structuredClone(memories):undefined
    const owner=persist&&source.active?.enableSnapshots?cache?.id:undefined
    const lane=kind==='direct'?null:member({id:'primary',...source,sessionId,snapshotOwner:owner})
    const disk=cache?{enabled:!!owner}:undefined
    const start=performance.now(),changes=[]
    let command,recall=0,learned=0,semantic=0,learning
    let answer='',calls=0,denied=false,first,firstTool
    const progress=runnerProgress(emit,source.active?'worker':'provider')
    function notify(event) {
      const atMs=Math.round(performance.now()-start)
      const details=progress.observe(event,atMs)
      if(owner&&event.type==='kv:read'&&['hit','miss','mismatch','invalid','unavailable'].includes(event.status)){
        const used=event.matched_tokens,input=event.prompt_tokens
        if(Number.isSafeInteger(used)&&Number.isSafeInteger(input)&&used>=0&&used<input){
          disk.read=event.status
          disk.matched=used
          disk.input=input
        }
      }
      if(owner&&event.type==='kv:write'&&['size_limit','skipped','free_space_reserve','unavailable'].includes(event.status))
        disk.write=event.status
      if(checks&&event.type==='agent:flow'&&event.flow?.command){
        const c=event.flow.command
        command={command:clean(c.command),exit:c.exit,ms:c.ms,bytes:c.bytes,expired:c.expired,
          cancelled:c.cancelled,truncated:c.truncated,empty:c.empty}
      }
      if(store&&event.type==='agent:flow'){
        if(Array.isArray(event.flow?.memoryIds))recall=event.flow.memoryIds.length
        const kind=event.flow?.learning?.mode
        if(['model','fallback','skipped'].includes(kind))learning=kind
        const hits=event.flow?.retrieval?.hits
        if(Array.isArray(hits))semantic=hits.filter(h=>['semantic','hybrid'].includes(h.via)).length
      }
      if(event.type==='agent:delta'){
        first??=atMs
        answer+=event.delta
      }
      if(event.type==='agent:request') {
        calls=event.count
        emit({type:'request',count:calls})
      }
      if(event.type==='agent:tool'){
        firstTool??=atMs
        emit({type:'tool',name:clean(event.name),status:event.status,atMs,...details})
      }
      if(event.type==='agent:change'){
        const {id,path}=event.change
        changes.push(id)
        emit({type:'change',id,path:clean(path)})
      }
      if(event.type==='agent:catalog')emit({type:'catalog',selected:event.selected,
        total:event.total,estimate:event.tokens,measured:event.measured})
    }
    const report=()=>({...(command?{command}:{}),...(disk?{disk}:{}),text:clean(answer),calls,changes,elapsedMs:Math.round(performance.now()-start),
      firstTextMs:first,firstToolMs:firstTool,...progress.summary()})
    const aborted=AbortSignal.any([stop,signal])
    aborted.throwIfAborted()
    async function request(req) {
      // A CLI workspace grant never approves network, scripts or MCP programs.
      if(denied||aborted.aborted)return false
      const check=checks&&req.projectCheck===true&&!req.transfer&&!req.choices
      const net=!!req.transfer
      const localPatch=/^(?:修改|创建) /.test(req.title)
      if(checks?!check:!(net&&options.remote || localPatch&&access!=='read')){denied=true;return false}
      // Never consent to a diff whose changed lines cannot be shown in full.
      if((localPatch||check)&&[req.title,req.detail,req.preview??''].some(value=>{
        if(typeof value!=='string')return true
        const normalized=value.replace(/\r\n/g,'\n')
        return terminal(normalized)!==normalized || clean(value)!==value
      })){denied=true;return false}
      const decision=await approve({
        ...(check?{projectCheck:true}:{}),title:clean(req.title),detail:clean(req.detail),preview:req.preview?clean(req.preview):undefined,
        choices:req.choices?.map(({id,label})=>({id,label:clean(label)})),
      },aborted)
      if(!decision||check&&decision!==true)denied=true
      return denied?false:decision
    }
    const client=kind==='direct'?checkKit.projectCheckRun({
      runtime,workspace,question:text,policy:mode,access,ask:request,notify,
      signal:aborted,english:!/[\p{Script=Han}]/u.test(text),
    }):openUnified({
      runtime,directory,workspace,question:text,history,policy:mode,
      pool:[lane],budget,width:1,access:access==='workspace'?'full':access,
      localOnly:lane.local,offline:!!options.gguf&&kind!=='repair',projectChecks:kind==='repair',
      useMemory:!!store,autoMemory:persist,memories:working,encoder,
      parallelEdits:false,servers:[],extensions:[],notify,ask:request,
    })
    const cancel=()=>{void client.cancel().catch(()=>{})}
    aborted.addEventListener('abort',cancel,{once:true})
    const finished=Promise.withResolvers()
    current=finished.promise
    try{
      const result=await client.run(text)
      aborted.throwIfAborted()
      const status=denied?'partial':result.status
      let saved=false
      if(!checks&&!result.privateReport&&status==='completed'&&answer.trim()&&(!store||persist&&!privateTurn(answer,clean))){
        const turns=trimTurns([...history,{role:'user',text:clean(text)},
          {role:'assistant',text:clean(answer),state:'completed'}])
        if(store&&turns.length){
          try{
            const next=await store.save({id:sessionId,turns,memories:working},aborted)
            history=next.turns
            memories=next.memories
            learned=result.learning?.length??0
            saved=true
          }catch{
            aborted.throwIfAborted()
            return {status:'partial',error:'Task completed but the local session could not be saved.',...report()}
          }
          if(owner)disk.write=await cache.finish(true,aborted).catch(()=>'failed')??disk.write
        }else if(!store)history=turns
      }
      return {status,...report(),...(store?{session:{saved,recall,semantic,learned,learning,...counts()}}:{})}
    } catch(e) {
      return {status:aborted.aborted?'interrupted':'failed',error:aborted.aborted?'Cancelled':clean(e.message),
        ...report()}
    } finally {
      aborted.removeEventListener('abort',cancel)
      try{await client.close()}finally{
        await cache?.finish(false)
        current=null
        finished.resolve()
      }
    }
  }
  return {describe,run,
    async reset(){
      if(current||closing)throw Error('Agent busy or closed')
      if(store)await store.remove()
      history=[]
      memories=[]
      sessionId=randomUUID()
    },
    close(){
      return closing??=(async()=>{await current;encoder?.close();await core?.close()})()
    },
  }
}
