import assert from 'node:assert/strict'
import {createGateway} from '../../src/models/gateway.mjs'
import {startLocalApi} from '../../src/models/qwen4-http.mjs'
import {GraphWorker,clientCacheMiB,verifyCheckpoint} from '../../src/models/graph-worker.mjs'

for(const [free,opt,limit] of [[-1,'8',0],[3072,'256',0],[3328,'128',64],[8192,'999',256],
  [8192,'0',0],[8192,'32',32],[32768,'auto',256],[8192,'',256]])
  assert.equal(clientCacheMiB(free*2**20,opt),limit)

// Keep older host-only workers working. New workers must report the
// checkpoint size, restore source and validated batch edge consistently.
verifyCheckpoint({}, {}, true)
assert.throws(()=>verifyCheckpoint({anchor_n:1},{},true),/checkpoint/)
assert.throws(()=>verifyCheckpoint({reparked:true},{},true),/checkpoint/)
const state={checkpoint_device:true,checkpoint_mib:94,device_cache_n:0,
  anchor_position:512,anchor_n:512,anchor_device:true,anchor_mib:94,cache_n:512,prompt_n:780,disk_n:0,memory_n:0}
const capable={deviceState:true,rewind:true}
verifyCheckpoint({...state,checkpoint_device:false,anchor_device:false},{rewind:true},true)
verifyCheckpoint(state,capable,true)
verifyCheckpoint({...state,anchor_position:0,anchor_n:0,anchor_mib:0,anchor_device:false,device_cache_n:512,memory_n:512},capable,true)
for(const delta of [{anchor_mib:129},{anchor_device:'true'},{anchor_mib:0},{state_trimmed:2},{reparked:'true'},{anchor_position:511},{anchor_position:1024},{anchor_n:513},
  {checkpoint_mib:129},{device_cache_n:1},{checkpoint_device:undefined},{checkpoint_mib:0},
  {device_cache_n:-1},{anchor_n:NaN},{anchor_n:0.1},{disk_n:512},{memory_n:512}])
  assert.throws(()=>verifyCheckpoint({...state,...delta},capable,true),/checkpoint/)
assert.throws(()=>verifyCheckpoint(state,{},true),/checkpoint/)
assert.throws(()=>verifyCheckpoint(state,capable,false),/checkpoint/)
const graph=new GraphWorker('',{},'')
graph.info={prefix:true,architecture:'qwen35'}
graph.context=2048
let writes=0,grants=0,payload
graph.disk={begin(){grants++}}
graph.send=msg=>{writes++;payload=msg}
graph.next=()=>({id:payload.id,type:'done',reason:'stop',
  timings:{prompt_n:123,predicted_n:0,cache_n:0}})
const handler=await startLocalApi(graph)
const key='agent-'+'e'.repeat(28)
const post=(options={},path='/responses',headers={})=>fetch(handler.endpoint+'/v1'+path,
  {method:'POST',headers,body:JSON.stringify({input:'hello',...options}),signal:AbortSignal.timeout(3000)})
try{
  const props=await (await fetch(handler.endpoint+'/props')).json()
  assert.equal(props.capabilities.prompt_cache_key,'memory-v1')
  assert.equal(props.capabilities.encrypted_snapshots,false)
  assert.equal((await post({max_output_tokens:131072,prompt_cache_key:key})).status,200)
  assert.equal(payload.max,2047)
  const masked=payload.scope
  assert.match(masked,/^client-[a-f0-9]{32}$/)
  assert.ok(!masked.includes(key))
  assert.ok(!JSON.stringify(payload).includes(key))
  assert.equal((await post({prompt_cache_key:key},'/chat/completions')).status,200)
  assert.equal(payload.scope,masked)
  assert.equal((await post({prompt_cache_key:'another'})).status,200)
  assert.notEqual(payload.scope,masked)
  assert.equal((await post({},'/responses',{'x-ascend-cache-scope':masked})).status,200)
  assert.equal(payload.scope,'')
  assert.equal(grants,0)
  assert.equal(writes,4)
  for(const bad of [{max_tokens:0},{max_output_tokens:131073},{max_completion_tokens:'7'},
    ...['',' ','🙃'.repeat(65),'a\n',123,{}].map(prompt_cache_key=>({prompt_cache_key}))]){
    assert.equal((await post(bad)).status,400)
  }
  assert.equal(writes,4)
  assert.equal((await post({prompt_cache_key:'another'},'/responses',{'x-ascend-cache-scope':key})).status,200)
  assert.notEqual(payload.scope,key)
  assert.equal(grants,0)
  const lease=handler.grantMemory(key)
  assert.throws(()=>handler.grantMemory(masked))
  assert.ok(!lease.id.includes(key))
  const granted=()=>post({prompt_cache_key:'another'},'/responses',{'x-ascend-cache-scope':lease.id})
  assert.equal((await granted()).status,200)
  assert.equal(payload.scope,key)
  assert.equal(grants,1)
  lease.revoke()
  assert.equal((await granted()).status,200)
  assert.notEqual(payload.scope,key)
  assert.equal(grants,1)
  const active=handler.grantMemory(key)
  const other=await startLocalApi(graph)
  try{
    const denied=await fetch(other.endpoint+'/v1/responses',{method:'POST',
      headers:{'x-ascend-cache-scope':active.id},
      body:JSON.stringify({input:'hello'}),signal:AbortSignal.timeout(3000)})
    assert.equal(denied.status,200)
    assert.equal(payload.scope,'')
    assert.equal(grants,1)
    active.revoke()
    const res=await fetch(other.endpoint+'/v1/responses',{method:'POST',
      body:JSON.stringify({input:'hello',prompt_cache_key:key}),signal:AbortSignal.timeout(3000)})
    assert.equal(res.status,200)
    assert.notEqual(payload.scope,masked)
  }finally{other.close()}
  let live=0
  const engine={
    endpoint:handler.endpoint,kvCapability:false,tuning:{prefix:true},
    grantMemory(scope){
      ++live
      const grant=handler.grantMemory(scope)
      return {id:grant.id,revoke(){if(grant.revoke())--live}}
    },
    enableSnapshots(){throw Error('test unavailable')},
  }
  await assert.rejects(createGateway(engine,'failed',undefined,undefined,'owner'),/unavailable/)
  assert.equal(live,0)
  const gate=await createGateway(engine,'valid')
  assert.equal(live,1)
  try{
    const last=writes
    for(const base of [gate.url,handler.endpoint+'/v1']){
      for(const headers of [{origin:'null'},{'sec-fetch-site':'cross-site'}]){
        const refused=await fetch(base+'/responses',{method:'POST',headers,body:JSON.stringify({input:'hello'})})
        assert.equal(refused.status,403)
      }
    }
    assert.equal(writes,last)
    const allowed=await fetch(gate.url+'/responses',{method:'POST',body:JSON.stringify({input:'hello'})})
    assert.equal(allowed.status,200)
    assert.match(payload.scope,/^agent-[a-f0-9]{28}$/)
    assert.equal(writes,last+1)
  }finally{await gate.close()}
  assert.equal(live,0)
  console.log('PASS ephemeral key isolation, internal grant precedence and bounded output limits')
}finally{
  handler.close()
  await graph.close()
}
