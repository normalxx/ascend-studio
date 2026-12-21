import assert from 'node:assert/strict'
import {packBudget,freeMiB,fitContext,ggufContext,parseResize,observeMemory} from '../../src/models/vram.mjs'
import {graphContext} from '../../src/platform/graph.mjs'
import {Qwen4Worker} from '../../src/models/qwen4-worker.mjs'

const M=2**20
const gpu=(free,total=16384)=>({free:free*M,total:total*M})
for(const g of [null,{},gpu(-1),gpu(100,99),gpu(NaN)])assert.equal(freeMiB(g),null)
assert.equal(freeMiB(gpu(0)),0)
assert.throws(()=>packBudget(gpu(4500),66661),/显存不足/)
assert.throws(()=>fitContext(8192,0,12288),/显存不足/)
assert.throws(()=>fitContext(8192,1e9,0),/Invalid/)
let previous=0
for(let free=4600;free<8000;free+=7) {
  const budget=packBudget(gpu(free),66661)
  assert.deepEqual(budget,packBudget(gpu(free,8171),66661))
  assert(budget.context>=previous && budget.context<=66661)
  assert(budget.reserveMiB+budget.kvMiB+4288<=free)
  previous=budget.context
}
assert.equal(previous,66661)
assert.equal(packBudget(gpu(5000),66661).context,38912)
assert(packBudget(gpu(6900),8192).segmented)
assert(!packBudget(gpu(6900),66661).segmented)
assert.equal(ggufContext(gpu(4096),66661),16384)
assert.equal(graphContext({size:4096*M,blocks:32},gpu(1024),32768,'vulkan'),6144)
assert.equal(graphContext({size:4096*M,blocks:32},gpu(1024),32768,'metal'),32768)
const sample='VRAM expert_slots=1550 expert_slots_full=1780 expert_cache_mib=2000 vram_free_mib=560'
assert.equal(parseResize(sample).expertSlots,1550)
for(const bad of ['ERR','VRAM ',sample.replace('1550','1781'),sample.replace('560','a')])
  assert.throws(()=>parseResize(bad))
const w=new Qwen4Worker()
w.info={...packBudget(gpu(6800),8192),expertSlots:1780,minimumSlots:1780,fullSlots:1780}
const requests=[]
w.resize=async n=>{requests.push(n);w.info.expertSlots=n===256?1780:1550}
for (const n of [260,150,255,560,560]) {
  w.sampledAt=0
  w.sample=async()=>gpu(n)
  await w.rebalance()
  await w.rebalance()
}
assert.deepEqual(requests,[384,256])
observeMemory(w.info,'elastic KV: 512 -> 4096 cells backed, expert cache 1780 -> 1456 slots')
assert.equal(w.info.peakKVCells,4096)
assert.equal(w.info.minimumSlots,1456)
console.log('PASS free VRAM, context and KV budgets, resize counters and hysteresis')
