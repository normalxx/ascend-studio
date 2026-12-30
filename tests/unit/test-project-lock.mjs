import assert from 'node:assert/strict'
import {mkdtemp,mkdir,rm,readdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {join} from 'node:path'
import {exclusiveEdits} from '../../src/core/project.mjs'

const root=await mkdtemp(join(tmpdir(),'ascend-writer-'))
const first=join(root,'Orders'),other=join(root,'invoice')
const conflict={code:'WORKSPACE_BUSY'}
let lease
try{
  await mkdir(first)
  await mkdir(other)
  await exclusiveEdits(first,async token=>{
    lease=token
    assert.equal(await exclusiveEdits(first,async()=>1,token),1)
    await assert.rejects(exclusiveEdits(other,()=>true,token),/no longer valid/)
    await assert.rejects(exclusiveEdits(first,()=>true),conflict)
    assert.equal(await exclusiveEdits(other,async()=>7),7)
  })
  await assert.rejects(exclusiveEdits(first,()=>true,lease),/no longer valid/)
  await assert.rejects(exclusiveEdits(first,()=>true,{}),/no longer valid/)
  await assert.rejects(exclusiveEdits(first,()=>{throw Error('Stopped')}),/Stopped/)
  const mod=new URL('../../src/core/project.mjs',import.meta.url).href
  const code="import {exclusiveEdits} from "+JSON.stringify(mod)+
    "; await exclusiveEdits(process.argv[1],async()=>{process.stdout.write('locked');await new Promise(()=>{})})"
  const owner=spawn(process.execPath,['--input-type=module','--eval',code,first],{windowsHide:true,stdio:['ignore','pipe','inherit']})
  const exit=once(owner,'close')
  try{
    const [data]=await once(owner.stdout,'data',{signal:AbortSignal.timeout(12000)})
    assert.equal(String(data),'locked')
    const alias=process.platform==='win32'?join(root,'ORDERS'):first
    await assert.rejects(exclusiveEdits(alias,()=>true),conflict)
    await exclusiveEdits(other,()=>true)
    assert.deepEqual(await readdir(first),[])
  }finally{owner.kill();await exit}
  await exclusiveEdits(first,()=>true)
  console.log('PASS independent workspaces, no lease forgery or replay, cross-process exclusion and crash release')
}finally{await rm(root,{recursive:true,force:true,maxRetries:4})}
