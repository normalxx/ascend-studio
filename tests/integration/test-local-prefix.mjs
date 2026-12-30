import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {member} from '../../src/agents/unified.mjs'
import {normalize,fitLocalProfile} from '../../src/models/connections.mjs'

const seen=[]
let props={n_ctx_seq:4096,execution_path:'ascend-graph-cpu',capabilities:{prompt_cache_key:'memory-v1'}}
const api=createServer(async(req,res)=>{
  res.setHeader('content-type','application/json')
  if(req.url==='/props'){
    assert.equal(req.headers.authorization,undefined)
    return res.end(JSON.stringify(props))
  }
  let data=''
  for await(const chunk of req)data+=chunk
  seen.push(JSON.parse(data))
  if(seen.at(-1).input==='busy'){
    res.statusCode=429
    return res.end(JSON.stringify({error:{code:'local_busy'}}))
  }
  const output=req.url==='/v1/responses'
    ? {id:'resp',object:'response',status:'completed',output:[{type:'message',role:'assistant',status:'completed',
      content:[{type:'output_text',text:'yes'}]}],usage:{input_tokens:40,input_tokens_details:{cached_tokens:20}}}
    : {id:'answer',choices:[{message:{role:'assistant',content:'yes'},finish_reason:'stop'}],
      usage:{prompt_tokens:40,prompt_tokens_details:{cached_tokens:20}}}
  res.end(JSON.stringify(output))
}).listen(0,'127.0.0.1')
await once(api,'listening')
const base='http://127.0.0.1:'+api.address().port+'/v1'
const saved=process.env.ASCEND_API_PREFIX
delete process.env.ASCEND_API_PREFIX
async function ask(profile,{sessionId='private-chat',phase='final',cacheScope='grant',id='a'}={}) {
  const lane=member({profile,sessionId,cacheScope,id})
  const events=[]
  const relay=await lane.connect(phase,e=>events.push(e))
  try{
    const res=await fetch(relay.url+(profile.protocol==='chat'?'/chat/completions':'/responses'),{
      method:'POST',signal:AbortSignal.timeout(4000),
      body:JSON.stringify({input:'hello',prompt_cache_key:'forged',prompt_cache_retention:'24h',kv_cache:{write:true}}),
    })
    assert.equal(res.status,200,await res.text())
    const body=seen.at(-1)
    assert.equal(body.prompt_cache_retention,undefined)
    assert.equal(body.kv_cache,undefined)
    assert.notEqual(body.prompt_cache_key,'forged')
    assert.ok(!JSON.stringify(body).includes(sessionId))
    assert.ok(!JSON.stringify(events).includes('private-chat'))
    return body.prompt_cache_key
  }finally{await relay.close()}
}
try{
  for(const protocol of ['chat','responses']){
    const row=normalize({base,protocol,model:'ascend-local',context:8192})
    const approved=await fitLocalProfile(row)
    assert.equal(approved.context,4096)
    assert.equal(row.context,8192)
    const link=await member({profile:approved,sessionId:'queue'}).connect('final')
    try{
      const busy=await fetch(link.url+(protocol==='chat'?'/chat/completions':'/responses'),
        {method:'POST',body:JSON.stringify({input:'busy'})})
      assert.match(await busy.text(),/本地模型队列已满/)
    }finally{await link.close()}
    const first=await ask(approved)
    assert.match(first,/^[a-f0-9]{64}$/)
    assert.equal(await ask(await fitLocalProfile(row)),first)
    for(const opts of [{sessionId:'new-session'},{cacheScope:'other'},{id:'reviewer'}])
      assert.notEqual(await ask(approved,opts),first)
    for(const phase of ['verify','analysis','scratch'])assert.equal(await ask(approved,{phase}),undefined)
    for(const other of [row,{...approved},{...row,local:true,prompt_cache_key:true},
       await fitLocalProfile({...row,model:'another'})])assert.equal(await ask(other),undefined)
    process.env.ASCEND_API_PREFIX='0'
    assert.equal(await ask(approved),undefined)
    delete process.env.ASCEND_API_PREFIX
    const good=props
    for(const override of [{n_ctx_seq:448},{execution_path:'another'},{capabilities:{prompt_cache:true}}]){
      props={...good,...override}
      assert.equal(await ask(await fitLocalProfile(row)),undefined)
    }
    props=good
  }
  console.log('PASS local API memory opt-in, per-session isolation, no forged keys, no disk or scratch requests')
}finally{
  if(saved===undefined)delete process.env.ASCEND_API_PREFIX
  else process.env.ASCEND_API_PREFIX=saved
  api.closeAllConnections()
  api.close()
}
