import assert from 'node:assert/strict'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {addProjector,projectorChoices,withProjector} from '../../src/desktop/vision-files.mjs'
import {catalog,projectors,resolveDownload,suggestedModel} from '../../src/models/catalog.mjs'
import {inspectModels,readVisionProfile} from '../../src/models/gguf.mjs'

assert.equal(projectors.length,2)
assert.equal(suggestedModel(projectors.map(row=>({...row,enough:true,room:true,fit:'recommended'}))),undefined)
for(const {id,name,revision,vision,parts} of projectors){
  const ref=catalog.find(p=>p.name===name)
  assert.equal(ref.revision,revision)
  assert.equal(vision===2560?name.endsWith('4B'):name.endsWith('9B'),true)
  assert.equal(parts.length,1)
  for(const [key,host] of [['mirror','hf-mirror.com'],['huggingface','huggingface.co']]){
    const [part]=resolveDownload(id,key).parts
    assert.equal(part.url,'https://'+host+'/'+ref.repository+'/resolve/'+revision+'/mmproj-F16.gguf')
    assert.match(part.sha256,/^[a-f0-9]{64}$/)
  }
}

const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);return b}
const u64=n=>Buffer.concat([u32(n),u32(0)])
const str=s=>Buffer.concat([u64(Buffer.byteLength(s)),Buffer.from(s)])
const header=n=>Buffer.concat([
  Buffer.from('GGUF'),u32(3),u64(30),u64(4),
  str('general.architecture'),u32(8),str('clip'),
  str('general.type'),u32(8),str('mmproj'),
  str('clip.projector_type'),u32(8),str('qwen3vl_merger'),
  str('clip.vision.projection_dim'),u32(4),u32(n)])
const temp=await mkdtemp(join(tmpdir(),'ascend-projector-'))
try{
  const path=join(temp,'projector.gguf'),rows=[]
  const model={architecture:'qwen35',embedding:2560}
  await writeFile(path,header(2560))
  await assert.rejects(inspectModels([path]),/视觉/)
  await assert.rejects(addProjector(rows,path,projectors[1]),/匹配/)
  assert.equal(rows.length,0)
  const id=await addProjector(rows,path,projectors[0])
  assert.equal(await addProjector(rows,path),id)
  assert.equal(rows.length,1)
  assert.equal((await readVisionProfile(model,path)).identity,rows[0].identity)
  assert.deepEqual(projectorChoices(rows,model),[{id,label:projectors[0].name}])
  assert.deepEqual(projectorChoices(rows,{...model,embedding:4096}),[])
  assert.equal(withProjector(rows,{visionId:id},model).projectorPath,rows[0].path)
  assert.equal(withProjector(rows,model),model)
  assert.throws(()=>withProjector(rows,{visionId:id},{...model,embedding:4096}))
  await writeFile(path,Buffer.concat([header(4096),u32(0)]))
  const different=await addProjector(rows,path)
  assert.notEqual(id,different)
  assert.equal(rows.length,1)
  assert.throws(()=>withProjector(rows,{visionId:id}))
  await assert.rejects(readVisionProfile(model,path),/matching/)
}finally{await rm(temp,{recursive:true,force:true,maxRetries:3})}
console.log('PASS matching vision assets, mirror digests, stale replacements, opt-in and main model isolation')
