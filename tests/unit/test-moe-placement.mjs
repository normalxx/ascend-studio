import assert from 'node:assert/strict'
import {verifyDraftTimings} from '../../src/models/graph-worker.mjs'
import {planLookahead} from '../../src/platform/graph.mjs'
import {kvFootprint,rollbackFootprint,replayFootprint} from '../../src/models/gguf.mjs'
import {expertPlan,verifyExpertPlan,planEmbedded} from '../../src/models/moe-placement.mjs'

const layers={
  'block_count':30,
  'attention.head_count_kv':Array.from({length:30},(_,i)=>i%6===5?2:8),
  'attention.sliding_window_pattern':Array.from({length:30},(_,i)=>i%6===5?0:1),
  'attention.key_length':512,'attention.value_length':512,
  'attention.key_length_swa':256,'attention.value_length_swa':256,
}
const measure=(overrides={})=>kvFootprint(k=>({...layers,...overrides})[k.slice(2)],'x')
assert.equal(measure(),225280)
assert.equal(measure({'attention.head_count_kv':[2]}),undefined)
assert.equal(measure({'attention.sliding_window_pattern':Array(30).fill(2)}),undefined)
assert.equal(measure({'attention.key_length_swa':-1}),undefined)
const GiB=2**30
const profile={size:22*GiB,experts:256,blocks:40,kvBytes:20480,shards:2,architecture:'qwen35moe'}
const q4={block_count:41,nextn_predict_layers:1,full_attention_interval:4,
  'attention.key_length':256,'attention.value_length':256,'attention.head_count_kv':2,
  'attention.indexer.key_length':128,'ssm.conv_kernel':4,'ssm.inner_size':4096,'ssm.group_count':16,
  'ssm.state_size':128,'ssm.time_step_rank':32,'ple.layers':[1],'ple.ngram_size':3,
  'hyper_connection.count':4,embedding_length:2048}
const q4meta=(change={})=>name=>({...q4,...change})[name.split('.').slice(1).join('.')]
assert.equal(kvFootprint(q4meta(),'qwen4exp')*8192,200*2**20)
assert.equal(kvFootprint(q4meta({'attention.indexer.key_length':0}),'qwen4exp'),undefined)
const pending=30*(2*4096+3*16*128+64)*4
assert.equal(replayFootprint(q4meta(),'qwen35moe'),pending)
assert.equal(replayFootprint(q4meta(),'qwen4exp'),pending+3*4*2048*4)
for(const bad of [{'ple.layers':[99]},{'ple.layers':undefined},{'ssm.time_step_rank':0},{'ssm.time_step_rank':31}])
  assert.equal(replayFootprint(q4meta(bad),'qwen4exp'),undefined)
const adapter={free:7*GiB,integrated:false}
const plan=(args={})=>expertPlan(args.profile??profile,args.adapter??adapter,args.context??8192,
  args.backend??'cuda',args.layers??10,{ASCEND_GRAPH_EXPERTS:'cache',...args.env})
const req=plan()
assert.equal(expertPlan(profile,adapter,8192,'cuda',10,{}).mode,'resident')
assert.equal(expertPlan({...profile,architecture:'unknown'},adapter,8192,'cuda',10,{}),undefined)
const recurrent={'block_count':41,'nextn_predict_layers':1,'full_attention_interval':4,
  'ssm.conv_kernel':4,'ssm.inner_size':4096,'ssm.group_count':16,'ssm.state_size':128}
for(const architecture of ['qwen35moe','qwen4exp']){
  const bytes=spec=>rollbackFootprint(k=>spec[k.slice(architecture.length+1)],architecture)
  const rollbackBytes=bytes(recurrent)
  assert.equal(rollbackBytes,30*4*(3*8192+4096*128))
  assert.equal(bytes({...recurrent,nextn_predict_layers:2}),undefined)
  const model={...profile,architecture,rollbackBytes}
  assert.ok(planLookahead(model,adapter,8192,'cuda',10,undefined,req)>=3)
  assert.equal(planLookahead(model,adapter,8192,'cuda',10,undefined),0)
  assert.equal(planLookahead(model,adapter,8192,'cuda',10,'0',req),0)
  assert.equal(planLookahead(model,adapter,8192,'cuda',10,'auto',{budgetMiB:1024}),0)
}
assert.equal(plan({env:{ASCEND_GRAPH_EXPERT_MIB:'4096'}}).budgetMiB,4096)
assert.equal(plan({env:{ASCEND_GRAPH_EXPERT_MIB:'999999'}}).budgetMiB,req.budgetMiB)
assert.equal(plan({env:{ASCEND_GRAPH_EXPERT_MIB:'too large'}}).budgetMiB,req.budgetMiB)
assert.equal(req.shards,2)
assert.equal(req.mode,'cache')
assert.ok(req.budgetMiB<7*1024)
assert.ok(plan({context:65536}).budgetMiB<req.budgetMiB)
assert.ok(plan({adapter:{free:5*GiB}}).budgetMiB<req.budgetMiB)
assert.equal(plan({env:{ASCEND_GRAPH_CPU_SHARE:'0.4'}}).share,0.4)
assert.equal(plan({env:{ASCEND_GRAPH_CPU_SHARE:'2'}}).share,0)
for(const args of [{layers:-1},{backend:'cpu'},{backend:'vulkan'},
  {adapter:{free:GiB}},{adapter:{free:10*GiB,integrated:true}},
  {profile:{...profile,experts:0}},{profile:{...profile,draft:true}},
  {profile:{...profile,shards:129}},{env:{ASCEND_GRAPH_EXPERTS:'layers'}}])
  assert.equal(plan(args),undefined)
assert.equal(plan({backend:'vulkan',env:{ASCEND_GRAPH_EXPERTS:'resident'}}).mode,'resident')
const report={mode:'cache',hostGroups:40,deviceGroups:0,weightsMiB:1800,cacheMiB:2080,requestedCacheMiB:2083}
assert.deepEqual(verifyExpertPlan(req,report),report)
for(const change of [{hostGroups:0},{hostGroups:513},{mode:'host'},{deviceGroups:2},{cacheMiB:-1},
  {cacheMiB:req.budgetMiB},{requestedCacheMiB:1},{requestedCacheMiB:req.budgetMiB},{weightsMiB:'100'}])
  assert.throws(()=>verifyExpertPlan(req,{...report,...change}))
assert.throws(()=>verifyExpertPlan(null,report))
assert.equal(verifyExpertPlan(req,{mode:'layers'}),undefined)
const main={architecture:'qwen4exp',family:'qwen4',blocks:41,nextn:1}
const head=(data={},mode='resident',budgetMiB=4608,env='3',width=8,backend='cuda',context=8192)=>
  planEmbedded({...main,...data},{mode,budgetMiB},backend,context,width,env)
assert.deepEqual(head(),{depth:3,overheadMiB:288})
assert.deepEqual(head({},'resident',4608,'adaptive'),{depth:4,overheadMiB:288,adaptive:true})
assert.deepEqual(head({},'resident',4608,'adaptive',3),{depth:2,overheadMiB:288})
for(const args of [[{family:'auto'}],[{nextn:0}],[{draft:true}],[{blocks:40}],[{},'cache'],
  [{},'resident',3000],[{},'resident',4500,'0'],[{},'resident',4500,'5'],
  [{},'resident',4500,'2',0],[{},'resident',4500,'2',3,'vulkan'],[{},'resident',4500,'2',3,'cuda',65536]])
  assert.equal(head(...args),undefined)
const telemetry={predicted_n:9,lookup_max:8,lookup_trials:1,lookup_offered:4,lookup_accepted:3,
  mtp_offered:6,mtp_accepted:3,mtp_device_rows:true,mtp_rounds:3,mtp_failures:0}
const variable={lookahead:8,mtpDepth:4,adaptive:true}
const measured={predicted_n:9,lookup_max:8,mtp_rounds:3,mtp_accepted:4,mtp_offered:7,mtp_widths:[1,1,0,1]}
verifyDraftTimings(measured,variable,true)
for(const mtp_widths of [undefined,'7',null,[1,2],[-1,0,0,2],[1.5,1,0,1],[1,1,0,0],[1,0,1,1]])
  assert.throws(()=>verifyDraftTimings({...measured,mtp_widths},variable,true))
assert.throws(()=>verifyDraftTimings(measured,{...variable,mtpDepth:2},true))
const info={lookahead:8,mtpDepth:2}
verifyDraftTimings(telemetry,info,true)
verifyDraftTimings({predicted_n:1},{},false)
for(const changed of [{predicted_n:6},{lookup_max:9},{lookup_trials:0},{mtp_accepted:7},
  {mtp_rounds:1},{mtp_device_rows:1},{mtp_failures:-1},{mtp_offered:undefined},{lookup_accepted:-1}])
  assert.throws(()=>verifyDraftTimings({...telemetry,...changed},info,true))
assert.throws(()=>verifyDraftTimings(telemetry,{lookahead:8},true))
assert.throws(()=>verifyDraftTimings(telemetry,info,false))
verifyDraftTimings({predicted_n:1,expert_row_ops:120},{rowSpan:0},false)
verifyDraftTimings({predicted_n:1,expert_row_ops:0},{rowSpan:-1},false)
for(const [span,n] of [[0,-1],[0,2**32],[0,0.5],[-1,1],[undefined,1]])
  assert.throws(()=>verifyDraftTimings({predicted_n:1,expert_row_ops:n},{rowSpan:span},false))
console.log('PASS sliding-window KV geometry, bounded MoE placement and draft counters')
