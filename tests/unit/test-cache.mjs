import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {Readable} from 'node:stream'
import {providerCache,recordCache,cacheLines} from '../../src/core/cache.mjs'
import {GraphCache,snapshotKey,snapshotLimit} from '../../src/models/graph-cache.mjs'
import {graphFrames} from '../../src/models/graph-worker.mjs'

for (const [proto,frame] of [
  ['chat',{usage:{prompt_cache_hit_tokens:40,prompt_cache_miss_tokens:60}}],
  ['responses',{response:{usage:{input_tokens:100,input_tokens_details:{cached_tokens:40}}}}],
  ['anthropic',{message:{usage:{input_tokens:55,cache_creation_input_tokens:5,cache_read_input_tokens:40}}}],
  ['gemini',{usageMetadata:{promptTokenCount:100,cachedContentTokenCount:40}}],
]) {
  const turn={}
  const sample=providerCache(proto,e=>recordCache(turn,e))
  sample.observe(frame)
  sample.observe(frame)
  sample.observe({usage:{output_tokens:2}})
  sample.finish()
  sample.finish()
  assert.deepEqual(turn.cache.provider,{matched:40,requests:1,uncached:60,unknown:0,status:'hit'})
  recordCache(turn,{type:'kv:write',status:'committed',matched_tokens:45})
  recordCache(turn,{type:'kv:read',status:'miss',matched_tokens:0,prompt_tokens:10})
  assert.equal(turn.cache.provider.matched,40)
  assert.equal(turn.cache.ssd.matched,0)
  assert.equal(turn.cache.save.matched,0)
  assert.match(cacheLines(turn.cache,(_,en)=>en)[0],/Hit 40 .* Miss 60/)
}
for (const [cached,status] of [[undefined,'unknown'],[-1,'unknown'],[1000,'unknown'],[0,'miss']]) {
  const sample=providerCache('chat',e=>assert.equal(e.status,status))
  sample.observe({usage:{prompt_tokens:100,prompt_tokens_details:{cached_tokens:cached}}})
  sample.finish()
}
const frames=async chunks=>Array.fromAsync(graphFrames(Readable.from(chunks)))
const data=Buffer.from([10,13,0,100,255,1,0,10])
const start=Buffer.from('{"type":"checkpoint","size":8}\n')
const bytes=Buffer.concat([start,data,Buffer.from('{"type":"done"}\n')])
for (const chunks of [[bytes],Array.from(bytes,v=>Buffer.from([v]))]) {
  const got=await frames(chunks)
  assert.deepEqual(got[0].bytes,data)
  assert.equal(got[1].type,'done')
}
await assert.rejects(frames([start]))
await assert.rejects(frames([Buffer.from(JSON.stringify({type:'checkpoint',size:snapshotLimit+1})+'\n')]))
const dir=await mkdtemp(join(tmpdir(),'ascend-cache-'))
try {
  const config={identity:'model-a'}
  const device={backend:'metal',gpu:'Apple',context:4096,architecture:'qwen35',layers:33}
  const file=join(dir,'binary')
  await writeFile(file,'graph v1')
  await assert.rejects(snapshotKey(dir,{isEncryptionAvailable:()=>false})())
  const key=randomBytes(32)
  const store=new GraphCache(dir,()=>key,{free:0,budget:1024})
  const name='agent-'+'a'.repeat(28)
  const worker=store.worker(file,config,device)
  assert.equal(await worker.begin(name,true),undefined)
  const revoke=worker.grant(name,'s1')
  assert.equal(worker.grant('../escape','s1'),undefined)
  const first=await worker.begin(name,true)
  assert.equal(first.read,'miss')
  assert.equal(await first.save(data),'committed')
  const [entry]=await readdir(store.root)
  assert.ok(!(await readFile(join(store.root,entry))).includes(data))
  assert.deepEqual((await worker.begin(name,true)).bytes,data)
  const foreign=async(store,meta=config,gpu=device)=>{
    const w=store.worker(file,meta,gpu)
    w.grant(name,'s1')
    return w.begin(name,true)
  }
  assert.equal((await foreign(store,{identity:'model-b'})).read,'miss')
  for(const change of [{context:8192},{pool:50},{threads:9},{mtpDepth:2},{adaptive:true},{lookahead:3}])
    assert.equal((await foreign(store,config,{...device,...change})).read,'miss')
  assert.equal((await foreign(new GraphCache(dir,()=>randomBytes(32)))).read,'invalid')
  assert.equal((await foreign(new GraphCache(dir,()=>key,{free:Number.MAX_SAFE_INTEGER}))).save,undefined)
  assert.equal(await first.save(Buffer.alloc(2000)),'size_limit')
  assert.equal(await first.save(data,AbortSignal.abort()),'cancelled')
  await writeFile(file,'graph v2')
  assert.equal((await foreign(store)).read,'miss')
  revoke()
  assert.equal(await first.save(data),'cancelled')
  assert.equal(await worker.begin(name,true),undefined)
  await store.clear('s2')
  assert.equal((await readdir(store.root)).length,1)
  await store.clear('s1')
  assert.deepEqual(await readdir(store.root),[])
} finally {await rm(dir,{recursive:true,force:true})}
console.log('PASS provider accounting, binary frame boundaries, encrypted SSD isolation, revoke and quotas')
