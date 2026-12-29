import assert from 'node:assert/strict'
import {rollbackFootprint} from '../../src/models/gguf.mjs'
import {planLookahead} from '../../src/platform/graph.mjs'

const values={'qwen35.block_count':32,'qwen35.full_attention_interval':4,
  'qwen35.ssm.conv_kernel':4,'qwen35.ssm.inner_size':4096,'qwen35.ssm.group_count':16,
  'qwen35.ssm.state_size':128}
const calc=meta=>rollbackFootprint(k=>meta[k],'qwen35')
const bytes=calc(values)
assert.equal(bytes,24*4*(3*(4096+2*16*128)+4096*128))
for(const key of Object.keys(values)){
  for(const n of [0,-4,1.5,undefined,Number.MAX_SAFE_INTEGER])assert.equal(calc({...values,[key]:n}),undefined)
}
assert.equal(calc({...values,'qwen35.full_attention_interval':7}),undefined)
assert.equal(rollbackFootprint(k=>values[k],'qwen35moe'),undefined)
const profile={architecture:'qwen35',size:4*2**30,kvBytes:32768,rollbackBytes:bytes}
const device={free:8*2**30}
const choose=(settings,adapter=device,model=profile,backend='cuda',layers=-1,ctx=8192)=>
  planLookahead(model,adapter,ctx,backend,layers,settings)
assert.equal(choose(),8)
assert.equal(choose('auto'),8)
assert.equal(choose('auto',device,profile,'vulkan'),8)
assert.equal(choose('auto',{...device,integrated:true},profile,'vulkan'),0)
assert.equal(choose('3'),3)
for(const unsupported of ['0','1','-1','9','5.3','5x','unlimited'])assert.equal(choose(unsupported),0)
for(const field of ['size','kvBytes','rollbackBytes']){
  for(const invalid of [0,-1,undefined,Infinity,1.1])assert.equal(choose('auto',device,{...profile,[field]:invalid}),0)
}
assert.equal(choose('auto',device,{...profile,architecture:'qwen4exp'}),0)
assert.equal(choose('auto',{...device,integrated:true}),0)
assert.equal(choose('auto',device,profile,'cuda',21),0)
assert.equal(choose(undefined,device,profile,'cuda',-1,131072),0)
assert.equal(choose(undefined,device,profile,'metal'),0)
assert.equal(choose('auto',device,profile,'cpu',0),3)
assert.equal(choose('auto',{free:5*2**30}),0)
assert.equal(choose('auto',{free:8*2**30},profile,'cpu',0),3)
const widths=Array.from({length:200},(_,i)=>choose('auto',{free:(4600+i*10)*2**20}))
assert.deepEqual([...new Set(widths)],[0,3,5,7,8])
assert.deepEqual(widths,widths.slice().sort((a,b)=>a-b))
console.log('PASS hybrid rollback geometry, memory headroom, explicit opt-out and conservative fallback')
