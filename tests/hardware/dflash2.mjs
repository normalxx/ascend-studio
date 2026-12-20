// Opt-in parity run. Keep benchmark texts, weights and native binaries external.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { AscendCore } from '../../src/models/engine.mjs'
import { readModelProfile } from '../../src/models/gguf.mjs'
import { packFamily, packContext } from '../../src/models/qwen4-pack.mjs'

const { ASCEND_TEST_NVFP4: path, ASCEND_TEST_BENCH: bench, ASCEND_TEST_CACHE: cache } = process.env
assert(path && bench && cache,'Set ASCEND_TEST_NVFP4, ASCEND_TEST_BENCH and ASCEND_TEST_CACHE')
const reference = process.env.ASCEND_TEST_REFERENCE
const state = resolve(cache)
await mkdir(state,{recursive:true})
const profile = await readModelProfile(path)
assert.equal(profile.family,packFamily)
const hash = ids=>createHash('sha256').update(ids.join(',')).digest('hex').slice(0,16)
const read = async name=>(await readFile(join(bench,name+'.ids'),'utf8')).trim()
  .split(/\r?\n/).filter(Boolean).map(line=>line.split(',').map(Number))
const [prefix,body,suffix] = await read('prefill')
// Four nonce tokens from seed 121, identical at both lengths.
const prefill = n=>[...prefix,23885,58187,105268,47255,...Array(n).fill(body).flat(),...suffix]
const chinese = [248045,846,198,139054,99986,96237,115669,96716,98309,3709,98832,101825,
  96168,99499,95802,96468,111049,95793,136251,103910,96919,109153,98630,112861,99555,
  10992,96737,97889,98660,110639,102177,3709,126176,138357,96356,112233,127613,1710,
  248046,198,248045,74455,198,248068,271,248069,271]
const cases = [
  ['conv',(await read('conv'))[0],1200,'0a8a12c516869bb7'],
  ['pp16',prefill(1),32,'4f628fd71ca43136'],
  ['pp64',prefill(4),1,'b97f9455b73f5a87'],
  ['struct',(await read('struct'))[0],8192,'29c9855c95fd902a'],
  ['prose',(await read('prose'))[0],1200,'4f827cd2c960bbeb'],
  ['zh',chinese,1200,'02e5328557e51508'],
]
for (const [name,ids,,expected] of cases) assert.equal(hash(ids),expected,name+' prompt changed')
const core = new AscendCore(resolve(process.env.ASCEND_RUNTIME_ROOT || 'runtime'),state,()=>{})
const rows = []
try {
  const started = performance.now()
  const engine = await core.start(profile,'cuda',packContext)
  const loadMs = performance.now()-started
  const {tuning} = engine
  console.log({tuning,loadMs})
  for (const [name,ids,max] of cases) {
    const prefill = name.startsWith('pp')
    const request = {ids,max,temperature:prefill || name==='struct' ? 0 : 0.6,
      top_p:0.95,top_k:20,seed:prefill ? undefined : 121}
    const output = []
    const {text,finish_reason,timings:t} = await core.packed.generate(request,{onToken:id=>output.push(id)})
    assert.equal(t.prompt_n,ids.length)
    assert.equal(t.cache_n,0)
    assert(t.predicted_n>0 && t.predicted_n<=max && t.predicted_n===output.length)
    assert(t.prompt_ms>0 && t.predicted_ms>0)
    assert(['stop','length'].includes(finish_reason))
    if (!prefill) assert(t.draft_accepted>0)
    if (name==='struct') {
      const expected = Array.from({length:200},(_,i)=>{
        const id = i+1
        return {id,name:'item_'+id,category:['alpha','beta','gamma','delta'][i%4],
          value:id*7,active:id%2===0,tags:['t1','t2']}
      })
      assert.equal(t.predicted_n,7230)
      assert.equal(hash(output),'d377ff3292b0f212','Structured output tokens changed')
      assert(JSON.stringify(JSON.parse(text))===JSON.stringify(expected),'Invalid ordered JSON records')
    }
    if (reference) {
      const original = JSON.parse(await readFile(join(reference,name+'.ids'),'utf8'))
      assert(Array.isArray(original) && original.length === output.length &&
        output.every((id,i)=>id===original[i]),name+' differs from the reference token sequence')
    }
    const rate = prefill ? t.prompt_per_second : t.predicted_per_second
    rows.push({name,verified:reference ? true : undefined,inputHash:hash(ids),outputHash:hash(output),finish_reason,rate,...t})
    console.log(name,t.prompt_n,t.predicted_n,finish_reason,rate.toFixed(2))
    await writeFile(join(state,'results.json'),JSON.stringify({tuning,loadMs,rows},null,2))
  }
} finally { await core.close() }
assert.equal(core.active,null)
