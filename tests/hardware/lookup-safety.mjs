// Test bounds and state transitions in the real native worker on loopback.
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {createHash} from 'node:crypto'
import {AscendCore} from '../../src/models/engine.mjs'
import {readModelProfile} from '../../src/models/gguf.mjs'
import {prompts,holdout} from './lookup-fixture.mjs'

const state=await mkdtemp(join(tmpdir(),'ascend-window-'))
const profile=await readModelProfile(resolve(process.argv[2]))
const backend=process.env.ASCEND_BACKEND || 'cuda'
const device=process.env.ASCEND_DEVICE || ({cpu:'CPU',cuda:'CUDA0',vulkan:'Vulkan0'})[backend]
const runtime=resolve(process.env.ASCEND_GRAPH_RUNTIME || 'runtime')
const core=new AscendCore(runtime,state,()=>{})
const scope=i=>'agent-'+createHash('sha256').update('fixture'+i).digest('hex').slice(0,28)
const leases=new Map()
try{
  const engine=await core.start({...profile,device},backend,8192)
  const depth=engine.tuning.lookahead
  assert.ok(depth>=2 && depth<=32,'Choose a supported model and leave room for verification')
  const adapt=process.env.ASCEND_GRAPH_MTP==='adaptive'
  const mtp=adapt?4:Number(process.env.ASCEND_GRAPH_MTP||0)
  assert.ok(Number.isInteger(mtp)&&mtp>=0&&mtp<=4)
  if(adapt)assert.equal(engine.tuning.adaptive,true)
  if(mtp){
    assert.equal(engine.tuning.mtpDepth,mtp)
    assert.equal(engine.mtp,true)
  }
  const checkMtp=(t,enabled=true)=>{
    if(!mtp)return
    assert.equal(t.mtp_failures,0)
    if(adapt){
      assert.equal(t.mtp_widths.length,4)
      assert.equal(t.mtp_widths.reduce((n,width,i)=>n+width*(i+1),0),t.mtp_offered)
    }
    if(!enabled){
      assert.equal(t.mtp_offered,0)
      assert.equal(t.mtp_device_rows,false)
    }else{
      if(t.predicted_n>2)assert.ok(t.mtp_rounds>0 && t.mtp_offered>0)
      assert.ok(t.mtp_accepted>=0 && t.mtp_accepted<=t.mtp_offered)
      assert.ok(t.mtp_offered<=t.mtp_rounds*mtp)
      assert.equal(t.lookup_resets,0)
    }
  }
  const header=session=>{
    if(!leases.has(session))leases.set(session,engine.grantMemory(scope(session)))
    return leases.get(session).id
  }
  const request=(body,session=1,route='chat/completions',signal=AbortSignal.timeout(90000))=>
    fetch(engine.endpoint+'/v1/'+route,{method:'POST',signal,headers:{
      'content-type':'application/json','x-ascend-cache-scope':header(session)},
      body:JSON.stringify({temperature:0,...body})})
  const chat=async(content,extra={},session)=>{
    const r=await request({messages:[{role:'user',content}],max_tokens:124,...extra},session)
    const data=await r.json()
    assert.ok(r.ok,data.error?.message)
    checkMtp(data.timings,!extra.tools && !extra.temperature)
    return data
  }
  const original=await chat(prompts[2])
  assert.equal(original.choices[0].finish_reason,'length')
  assert.equal(original.usage.completion_tokens,124)
  assert.ok(original.timings.lookup_accepted>0)
  assert.equal(original.timings.lookup_resets,0)
  assert.ok(original.timings.lookup_peak<=depth)
  if(depth>8)assert.ok(original.timings.lookup_peak>8)
  const repeated=await chat(prompts[2])
  assert.equal(repeated.timings.cache_n,original.timings.prompt_n-1)
  assert.equal(repeated.choices[0].message.content,original.choices[0].message.content)
  if(mtp){
    assert.ok(original.timings.mtp_accepted>0)
    assert.ok(repeated.timings.mtp_accepted>0)
    assert.equal(original.timings.mtp_device_rows,repeated.timings.mtp_device_rows)
    console.log('MTP cold and warm',mtp,original.timings.mtp_accepted,original.timings.mtp_offered,
      repeated.timings.cache_n,repeated.timings.prompt_n)
  }
  const asResponse=await request({input:prompts[2],max_output_tokens:123},2,'responses')
  const r=await asResponse.json()
  assert.ok(asResponse.ok,r.error?.message)
  assert.equal(r.status,'incomplete')
  checkMtp(r.timings)
  assert.equal(r.incomplete_details.reason,'max_output_tokens')
  assert.equal(r.usage.output_tokens,123)
  assert.equal(r.timings.cache_n,0)
  assert.ok(r.timings.lookup_accepted>0)
  assert.ok(original.choices[0].message.content.startsWith(r.output[0].content[0].text))
  // This edit repeats a substitution but changes surrounding numbers.
  // At least one proposed continuation should diverge from the target.
  const changed=await chat(holdout[0].prompt,{max_tokens:600},5)
  assert.equal(changed.choices[0].finish_reason,'stop')
  assert.ok(holdout[0].validate(changed.choices[0].message.content))
  const t=changed.timings
  assert.ok(t.lookup_offered>t.lookup_accepted && t.lookup_accepted>0)
  assert.equal(t.lookup_resets,0)
  const tool={type:'function',function:{name:'lookup',description:'Check availability',
    parameters:{type:'object',properties:{item:{type:'string'}},required:['item'],additionalProperties:false}}}
  for(const opts of [{temperature:0.4,seed:7},{tools:[tool]}]) {
    const result=await chat(prompts[2],{...opts,max_tokens:58},3)
    assert.equal(result.timings.lookup_max,0)
    assert.equal(result.timings.lookup_peak,0)
    assert.equal(result.timings.lookup_offered,0)
    assert.ok(!result.choices[0].message.tool_calls)
  }
  const controller=new AbortController()
  const response=await request({messages:[{role:'user',content:prompts[2]}],max_tokens:800,stream:true},
    4,'chat/completions',AbortSignal.any([controller.signal,AbortSignal.timeout(90000)]))
  assert.ok(response.ok)
  const reader=response.body.getReader()
  let seen=''
  while((seen.match(/"content":/g)||[]).length<75){
    const {done,value}=await reader.read()
    assert.ok(!done)
    seen+=Buffer.from(value).toString()
  }
  assert.doesNotMatch(seen,/\[DONE\]/)
  controller.abort()
  await reader.cancel().catch(()=>{})
  const fresh=await chat(prompts[0],{},4)
  assert.equal(fresh.timings.cache_n,0)
  assert.match(fresh.choices[0].message.content,/\b79\b/)
  console.log('PASS',backend,depth,'mtp',mtp,'length, cache, Responses, stochastic, tools, cancellation and next request')
}finally{
  for(const lease of leases.values())lease.revoke()
  await core.close()
  await rm(state,{recursive:true,force:true,maxRetries:3})
}
