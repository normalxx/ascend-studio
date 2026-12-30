import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, writeFile, readdir, rm, link, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { catalog, downloadable, resolveDownload, suitability } from '../../src/models/catalog.mjs'
import { ModelDownloads } from '../../src/desktop/downloads.mjs'
import { downloadModel, inventory } from '../../src/models/download.mjs'

const GiB=1024**3
const [small,large,draft]=catalog
assert.deepEqual(catalog.filter(m=>downloadable(m,false)),[small,large,...catalog.filter(m=>m.graph)])
assert.deepEqual(catalog.filter(m=>downloadable(m,true)),catalog)
const hw={ram:31*GiB,available:24*GiB,gpu:{total:8*GiB,free:7*GiB},cuda:true}
assert.equal(suitability(small,hw),'recommended')
assert.equal(suitability(large,hw),'memory')
assert.equal(suitability(small,{...hw,gpu:null}),'unknown')
assert.equal(suitability(small,{...hw,cuda:false}),'runtime')
assert.equal(suitability(small,{...hw,available:2*GiB}),'busy')
assert.equal(draft.draft,true)
assert.match(resolveDownload(draft.id,'mirror').parts[0].url,/\/MTP\/mtp-/)
assert.throws(()=>resolveDownload('../outside','mirror'))
assert.throws(()=>resolveDownload(small.id,'constructor'))
for (const model of catalog) {
  for(const p of resolveDownload(model.id,'huggingface').parts) {
    assert.match(p.url,/^https:\/\/huggingface\.co\/(?:unsloth|jesdga)\/.*\/resolve\/[a-f0-9]{40}\//)
    assert.match(p.sha256,/^[a-f0-9]{64}$/)
    assert.match(p.name,/^[a-z0-9_.-]+\.(?:gguf|ascend)$/i)
  }
}
const dir=await mkdtemp(join(tmpdir(),'ascend-transfer-'))
const folder=join(dir,'fixture')
const bytes=['GGUFpart1','GGUFpart2'].map(s=>Buffer.from(s))
const model={id:'fixture', parts:bytes.map((b,i)=>({
  url:'https://huggingface.co/'+i,name:i+'.gguf',size:b.length,
  sha256:createHash('sha256').update(b).digest('hex'),
}))}
let requests=[]
const fetcher=async (url,{headers})=>{
  const [,a,b]=headers.Range.match(/^bytes=(\d+)-(\d+)$/)
  const n=+url.pathname.slice(1)
  requests.push([n,+a])
  const content=bytes[n]
  return new Response(content.subarray(+a,+b+1),{
    status:206,headers:{'content-range':`bytes ${a}-${b}/${content.length}`},
  })
}
try {
  await mkdir(folder)
  const first=join(folder,'0.gguf')
  const second=join(folder,'1.gguf')
  await writeFile(first+'.part',bytes[0].subarray(0,4))
  const aborted=new AbortController()
  aborted.abort()
  await assert.rejects(downloadModel(model,dir,{fetcher,signal:aborted.signal}),{name:'AbortError'})
  await assert.rejects(downloadModel(model,dir,{fetcher:async()=>new Response(bytes[0])}),/source/)
  await assert.rejects(downloadModel(model,dir,{fetcher:async()=>Response.redirect('http://localhost/')}),/source/)
  assert.equal((await inventory(folder,model.parts)).saved,4)
  assert.deepEqual(await downloadModel(model,dir,{fetcher}),[first,second])
  assert.deepEqual(requests,[[0,4],[1,0]])
  await downloadModel(model,dir,{fetcher})
  assert.equal(requests.length,2)
  assert.equal((await inventory(folder,model.parts)).complete,true)
  await writeFile(second,Buffer.alloc(bytes[1].length))
  await assert.rejects(downloadModel(model,dir,{fetcher}),/conflict/)
  assert.deepEqual(await readFile(second),Buffer.alloc(bytes[1].length))
  await unlink(second)
  await writeFile(second+'.part','wrong')
  await assert.rejects(downloadModel(model,dir,{fetcher}),/checksum/)
  assert.deepEqual(await readdir(folder),['0.gguf'])
  await link(first,second+'.part')
  await assert.rejects(downloadModel(model,dir,{fetcher}),/conflict/)
  assert.deepEqual(await readFile(first),bytes[0])
  {
    // A managed download registers only after the digest of every shard matches.
    const original = small.parts
    const local = join(dir, small.id)
    const saved=[]
    const downloads = new ModelDownloads({
      directory: () => dir, broadcast: () => {},
      models: () => saved, cacheRoot:dir,
      register: paths => saved.push({path:paths[0]}),
    })
    try {
      small.parts = model.parts
      await mkdir(local)
      for (const [i,part] of model.parts.entries()) await writeFile(join(local,part.name),bytes[i])
      const item = {id:small.id,source:'mirror'}
      downloads.start(item)
      await downloads.pending
      assert.equal(downloads.status.phase,'done')
      const result = await downloads.list([])
      assert.equal(saved.length,1)
      assert.equal(result.models.filter(m=>!m.vision).length,process.platform==='darwin'?4:6)
      assert.deepEqual(result.models.filter(m=>m.vision).map(m=>m.vision),[2560,4096])
      assert.ok(!result.models.find(m=>m.id===result.suggested)?.vision)
      assert.equal(result.models[0].complete,true)
      assert.equal(result.models[0].registered,true)
      await writeFile(join(local,'1.gguf'),Buffer.alloc(bytes[1].length))
      downloads.start(item)
      await downloads.pending
      assert.equal(downloads.status.phase,'conflict')
      assert.equal(saved.length,1)
    } finally { small.parts = original }
    console.log('PASS verified model registration and conflict detection')
  }
  console.log('PASS hardware guidance, pinned downloads, safe redirects, range resume, SHA-256 and collisions')
}finally{ await rm(dir,{recursive:true,force:true}) }
