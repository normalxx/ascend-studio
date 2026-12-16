import assert from 'node:assert/strict'
import { mkdtempDisposable, mkdir, writeFile, readFile, readdir } from 'node:fs/promises'
import { writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sources } from '../../src/models/catalog.mjs'
import { downloadModel } from '../../src/models/download.mjs'

const bytes = Buffer.from('GGUFabcd')
const part = {name:'sample.gguf',size:bytes.length,url:sources.huggingface+'/file',
  sha256:createHash('sha256').update(bytes).digest('hex')}
const model = {id:'main',parts:[part]}
const receiver = async (url,{headers})=>{
  const start = Number(headers.Range.match(/\d+/)[0])
  return new Response(bytes.subarray(start),{status:206,
    headers:{'content-range':'bytes '+start+'-7/8'}})
}
{
  await using fixture = await mkdtempDisposable(join(tmpdir(),'ascend-download-'))
  const dir = fixture.path
  const folder = join(dir,model.id), file = join(folder,part.name)
  await mkdir(folder)
  for (const start of [0,4]) {
    const dir = join(fixture.path,String(start))
    const folder = join(dir,model.id), file = join(folder,part.name)
    await mkdir(folder,{recursive:true})
    if (start) await writeFile(file+'.part',bytes.subarray(0,start))
    await downloadModel(model,dir,{fetcher:async (...args)=>{
      await assert.rejects(downloadModel(model,dir,{fetcher:receiver}),/conflict/)
      await promisify(execFile)(process.execPath,[
        join(import.meta.dirname,'fixtures','download-contender.mjs'),dir,JSON.stringify(model),
      ],{timeout:6000})
      return receiver(...args)
    }})
    assert.deepEqual(await readFile(file),bytes)
    assert.deepEqual(await readdir(folder),[part.name])
  }
  let edited = false
  await assert.rejects(downloadModel(model,dir,{fetcher:receiver,progress:e=>{
    if (!edited && e.phase==='checking') {
      edited = true
      writeFileSync(file+'.part','GGUFxyz!')
    }
  }}),/checksum/)
  assert.deepEqual(await readdir(folder),[])
  let redirects = 0
  await assert.rejects(downloadModel(model,dir,{fetcher:async ()=>{
    redirects += 1
    return Response.redirect(sources.mirror+'/file')
  }}),/source/)
  assert.equal(redirects,1)
  console.log('PASS cross-process exclusion, resume, disk mutation and redirect boundaries')
}
