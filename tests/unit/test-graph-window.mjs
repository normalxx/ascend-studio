import assert from 'node:assert/strict'
import {startLocalApi} from '../../src/models/qwen4-http.mjs'
import {GraphWorker,clientCacheMiB} from '../../src/models/graph-worker.mjs'

for(const [free,opt,limit] of [[-1,'8',0],[3072,'256',0],[3328,'128',64],[8192,'999',256],
  [8192,'0',0],[8192,'32',32],[32768,'auto',256],[8192,'',256]])
  assert.equal(clientCacheMiB(free*2**20,opt),limit)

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
  assert.equal(payload.scope,key)
  assert.equal(grants,1)
  const other=await startLocalApi(graph)
  try{
    const res=await fetch(other.endpoint+'/v1/responses',{method:'POST',
      body:JSON.stringify({input:'hello',prompt_cache_key:key}),signal:AbortSignal.timeout(3000)})
    assert.equal(res.status,200)
    assert.notEqual(payload.scope,masked)
  }finally{other.close()}
  console.log('PASS ephemeral key isolation, internal grant precedence and bounded output limits')
}finally{
  handler.close()
  await graph.close()
}
