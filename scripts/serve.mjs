// Run the same worker used by Studio without launching Electron.
import {parseArgs} from 'node:util'
import {resolve,join} from 'node:path'
import {homedir} from 'node:os'
import {AscendCore} from '../src/models/engine.mjs'
import {platform} from '../src/platform/index.mjs'
import {cliRuntime} from '../src/platform/cli-runtime.mjs'
import {readModelProfile} from '../src/models/gguf.mjs'

const {values}=parseArgs({options:{
  model:{type:'string'}, projector:{type:'string'}, backend:{type:'string',default:'auto'}, device:{type:'string'},
  context:{type:'string'}, runtime:{type:'string'}, port:{type:'string'},
  list:{type:'boolean'},help:{type:'boolean'}
}})
const out=row=>console.log(JSON.stringify(row))
async function serve(){
  if(values.help){
    console.log('node scripts/serve.mjs --list | --model FILE [--projector FILE] [--context N] [--backend auto|'+
      platform.backends.join('|')+'] [--device ID] [--port N] [--runtime DIR]')
    return
  }
  const backend=values.backend
  if(backend!=='auto'&&!platform.backends.includes(backend))throw Error('Unsupported backend')
  if(values.device!==undefined&&(!values.device||backend==='auto'))throw Error('Select a backend with the device')
  const port=values.port===undefined?0:Number(values.port)
  if(values.port!==undefined&&(!/^\d+$/.test(values.port)||port<1024||port>65535))throw Error('Invalid port')
  const context=values.context===undefined?null:Number(values.context)
  if(context!==null&&(!Number.isInteger(context)||context<2048||context>(backend==='hip'?262144:131072)))throw Error('Invalid context')
  const runtime=resolve(values.runtime??cliRuntime())
  const core=new AscendCore(runtime,join(homedir(),'.ascend-studio','service'),event=>{
    if(event.type==='diagnostic')console.error(event.message)
    if(event.type==='engine:stopped'&&!stopping){console.error('Worker exited');process.exitCode=1}
  })
  if(values.list)return out(await core.devices())
  if(!values.model)throw Error('Pass --model or --list')
  if(values.projector==='')throw Error('Invalid projector path')
  const profile=await readModelProfile(resolve(values.model))
  let stopping=false
  const stop=async()=>{
    if(stopping)return
    stopping=true
    await core.close()
  }
  process.once('SIGINT',stop)
  process.once('SIGTERM',stop)
  if(process.send)process.once('disconnect',stop)
  try {
    core.port=port
    const active=await core.start({...profile,device:values.device,projectorPath:values.projector&&resolve(values.projector)},backend,context,profile)
    if(stopping)return
    out({type:'ready',baseURL:active.endpoint+'/v1',model:'ascend-local',context:active.context,
      backend:active.backend,device:active.device,vision:!!active.tuning?.vision,route:active.executionPath,layers:active.tuning?.layers,
      hipProfile:active.tuning?.hipProfile,experts:active.tuning?.experts,selection:active.selection})
  }catch(error){
    if(stopping)return
    await stop()
    throw error
  }
}
serve().catch(error=>{console.error(error.message);process.exitCode=1})
