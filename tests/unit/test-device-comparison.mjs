import assert from 'node:assert/strict'
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {graphPath} from '../../src/platform/graph.mjs'
import {compareDevices,preferMeasured} from '../../src/models/device-comparison.mjs'

const state=await mkdtemp(join(tmpdir(),'ascend-select-'))
const profile={size:2**30,identity:'local',blocks:24,family:'auto'}
const context=8192
const gpu={name:'CUDA0',description:'A',free:7*2**30,total:8*2**30}
const cpu={name:'CPU',description:'B',free:9*2**30,total:16*2**30,integrated:true}
const devices=[{backend:'cpu',adapters:[cpu]},{backend:'cuda',adapters:[gpu]}]
const run=(overrides={})=>compareDevices({profile,context,devices,runtime:state,state,createWorker,
  signal:new AbortController().signal,...overrides})
let active=0,peak=0,mode,controller
function createWorker(){
  let live=false,name
  return {
    async start(_,__,backend){
      name=backend
      live=true
      peak=Math.max(peak,++active)
      if(mode==='cancel')controller.abort()
      if(mode==='bad'&&name==='cpu')throw Error('load')
      return {layers:name==='cpu'?0:25}
    },
    prompt:x=>x,
    async generate({max,prompt,allowLookup,scope},{signal}){
      signal.throwIfAborted()
      assert.equal(allowLookup,false)
      assert.equal(scope,undefined)
      if(max===8)return {}
      const answer=Array.from(prompt.messages[0].content.matchAll(/amount (\d+)/g),m=>Number(m[1]))
      if(name==='cpu')await delay(25)
      if(mode==='bad-values'&&name==='cuda')answer[0]++
      return {text:(mode==='diff'&&name!=='cuda'?' ':'')+JSON.stringify(answer),
        finish_reason:'stop',timings:{prompt_n:220,predicted_n:33,cache_n:0,lookup_offered:0}}
    },
    async close(){if(live){active--;live=false}},
  }
}
try{
  for(const d of devices){
    const file=graphPath(state,d.backend)
    await mkdir(dirname(file),{recursive:true})
    await writeFile(file,'fixture')
  }
  const {choice,rows}=await run()
  assert.equal(peak,1)
  assert.equal(active,0)
  assert.equal(choice.backend,'cuda')
  assert.equal(rows[1].output,33)
  const rank=(list=devices,p=profile,c=context)=>preferMeasured(list,choice,state,p,c)
  assert.equal((await rank())[0].backend,'cuda')
  assert.equal(devices[0].backend,'cpu')
  assert.equal((await rank(devices,{...profile,identity:'changed'}))[0].backend,'cpu')
  assert.equal((await rank(devices,profile,4096))[0].backend,'cpu')
  assert.equal((await rank([devices[0]]))[0].backend,'cpu')
  for(const change of [{description:'another card'},{free:850*2**20}]){
    const next=[devices[0],{...devices[1],adapters:[{...gpu,...change}]}]
    assert.equal((await rank(next))[0].backend,'cpu')
  }
  for(const name of ['ASCEND_GRAPH_THREADS','ASCEND_GRAPH_POOL']){
    const saved=process.env[name]
    process.env[name]=saved==='4'?'3':'4'
    try{assert.equal((await rank())[0].backend,'cpu')}
    finally{if(saved===undefined)delete process.env[name];else process.env[name]=saved}
  }
  await writeFile(graphPath(state,'cuda'),'new binary')
  assert.equal((await rank())[0].backend,'cpu')
  for(mode of ['bad','diff','bad-values']){
    assert.equal((await run()).choice,null)
    assert.equal(active,0)
  }
  mode='diff'
  const gpu2={...gpu,name:'CUDA1'}
  const cuda2={...devices[1],adapters:[gpu,gpu2]}
  const match=await run({devices:[devices[0],cuda2]})
  assert.equal(match.choice.backend,'cuda')
  assert.equal(match.rows[0].status,'different')
  assert.deepEqual(match.rows.slice(1).map(row=>row.status),['ok','ok'])
  const vkPath=graphPath(state,'vulkan')
  await mkdir(dirname(vkPath),{recursive:true})
  await writeFile(vkPath,'fixture')
  const vk={backend:'vulkan',adapters:[{...gpu,name:'Vulkan0'},{...gpu,name:'Vulkan1'}]}
  const split=await run({devices:[vk,cuda2]})
  assert.equal(split.choice,null)
  assert.ok(split.rows.every(r=>r.status==='different'))
  mode='cancel'
  controller=new AbortController()
  await assert.rejects(run({signal:controller.signal}),/abort/i)
  assert.equal(active,0)
  await assert.rejects(run({profile:{...profile,experts:16}}),/稠密/)
  await assert.rejects(run({devices:devices.slice(0,1)}),/两个/)
  console.log('PASS device comparison, matching outputs, cancellation, capacity and identity drift')
}finally{await rm(state,{recursive:true,force:true})}
