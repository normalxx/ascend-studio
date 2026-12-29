import {randomUUID,createHash} from 'node:crypto'
import {realpath,stat,mkdir} from 'node:fs/promises'
import {homedir} from 'node:os'
import {isAbsolute,join,relative,resolve,sep} from 'node:path'
import {openUnified,member} from './unified.mjs'
import {rollback} from '../core/project.mjs'
import {terminal} from './runner-io.mjs'
import {runnerProgress} from './runner-progress.mjs'
import {maskSecrets} from '../core/privacy.mjs'
import {AscendCore} from '../models/engine.mjs'
import {readModelProfile} from '../models/gguf.mjs'
import {apiRoutes,credential,fitLocalProfile,normalize} from '../models/connections.mjs'
import {modelLimits} from '../models/model-settings.mjs'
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

export async function openRunner(options,project,signal) {
  const {directory,workspace}=project
  const {access,mode,budget}=options
  const context=options.context??8192
  const limits=modelLimits({context,max:options.max},!!options.gguf)
  if(!!options.gguf===!!options.api)throw Error('Choose --gguf or --api.')
  let core,source,sessionId=randomUUID(),history=[],current,closing
  if(options.gguf){
    const profile=await readModelProfile(resolve(options.gguf))
    signal.throwIfAborted()
    core=new AscendCore(runtime,directory,()=>{})
    const abort=()=>{void core.close().catch(()=>{})}
    signal.addEventListener('abort',abort,{once:true})
    try {
      const active=await core.start({...profile,device:options.device},options.backend??'auto',context,profile)
      signal.throwIfAborted()
      if(options.device && active.device!==options.device)throw Error('The selected device is unavailable.')
      const effective=modelLimits({context:active.context,max:options.max},true,profile.limit)
      source={active,limits:effective}
    } catch(e) {
      await core.close()
      throw e
    } finally {signal.removeEventListener('abort',abort)}
  }else{
    source=apiSource(options,limits.context,options.max)
    if(source.profile.local&&source.profile.model==='ascend-local'){
      source.profile=await fitLocalProfile(source.profile)
      signal.throwIfAborted()
    }
  }
  const clean=value=>maskSecrets(source.key ? String(value??'').replaceAll(source.key,'***') : value)
  const describe=source.active?{
    source:'gguf',backend:source.active.backend,device:source.active.device,
    route:source.active.executionPath,context:source.active.context,
    max:source.limits.max,
  }:{source:'api',protocol:source.profile.protocol,local:source.profile.local,
    context:source.profile.context,max:source.profile.max}

  async function run(text,emit,approve,stop) {
    if(current||closing)throw Error('Agent busy or closed')
    if(typeof text!=='string'||!text.trim()||Buffer.byteLength(text)>256*1024)
      throw Error('Pass a prompt up to 256 KiB.')
    const lane=member({id:'primary',...source,sessionId})
    const start=performance.now(),changes=[]
    let answer='',calls=0,denied=false,first,firstTool
    const progress=runnerProgress(emit,source.active?'worker':'provider')
    function notify(event) {
      const atMs=Math.round(performance.now()-start)
      const details=progress.observe(event,atMs)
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
    const report=()=>({text:clean(answer),calls,changes,elapsedMs:Math.round(performance.now()-start),
      firstTextMs:first,firstToolMs:firstTool,...progress.summary()})
    const aborted=AbortSignal.any([stop,signal])
    aborted.throwIfAborted()
    const client=openUnified({
      runtime,directory,workspace,question:text,history,policy:mode,
      pool:[lane],budget,width:1,access:access==='workspace'?'full':access,
      localOnly:lane.local,offline:!!options.gguf,
      useMemory:false,autoMemory:false,parallelEdits:false,servers:[],extensions:[],notify,
      async ask(req) {
        // A CLI workspace grant never approves network, scripts or MCP programs.
        if(denied||aborted.aborted)return false
        const net=!!req.transfer
        const localPatch=/^(?:修改|创建) /.test(req.title)
        if(!(net&&options.remote || localPatch&&access!=='read')){denied=true;return false}
        // Never consent to a diff whose changed lines cannot be shown in full.
        if(localPatch && [req.title,req.detail].some(value=>{
          const normalized=value.replace(/\r\n/g,'\n')
          return terminal(normalized)!==normalized || clean(value)!==value
        })){denied=true;return false}
        const decision=await approve({
          title:clean(req.title),detail:clean(req.detail),preview:req.preview?clean(req.preview):undefined,
          choices:req.choices?.map(({id,label})=>({id,label:clean(label)})),
        },aborted)
        if(!decision)denied=true
        return decision
      },
    })
    const cancel=()=>{void client.cancel().catch(()=>{})}
    aborted.addEventListener('abort',cancel,{once:true})
    const finished=Promise.withResolvers()
    current=finished.promise
    try{
      const result=await client.run(text)
      aborted.throwIfAborted()
      const status=denied?'partial':result.status
      if(status==='completed'&&answer){
        history.push({role:'user',text:clean(text)},{role:'assistant',text:clean(answer),state:'completed'})
        let size=history.reduce((n,r)=>n+Buffer.byteLength(r.text),0)
        while(history.length>32||size>512*1024)
          for(const row of history.splice(0,2))size-=Buffer.byteLength(row.text)
      }
      return {status,...report()}
    } catch(e) {
      return {status:aborted.aborted?'interrupted':'failed',error:aborted.aborted?'Cancelled':clean(e.message),
        ...report()}
    } finally {
      aborted.removeEventListener('abort',cancel)
      try{await client.close()}finally{current=null;finished.resolve()}
    }
  }
  return {describe,run,
    reset(){
      if(current||closing)throw Error('Agent busy or closed')
      history=[]
      sessionId=randomUUID()
    },
    close(){
      return closing??=(async()=>{await current;await core?.close()})()
    },
  }
}
