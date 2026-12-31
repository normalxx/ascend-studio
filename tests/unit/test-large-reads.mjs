import assert from 'node:assert/strict'
import {mkdtemp,writeFile,truncate,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {fileReads,inspectProjectRead,inspectRead} from '../../src/core/file-reads.mjs'
import {readProject} from '../../src/core/project.mjs'
import {filePrompt} from '../../src/core/file-references.mjs'

const root=await mkdtemp(join(tmpdir(),'ascend-large-read-'))
const path='report.txt', file=join(root,path)
try {
  for(const size of [262144,262145,1048576]){
    const reads=fileReads()
    await writeFile(file,'a'.repeat(size-7)+'\r\nfinal')
    const args={path,start:2}
    const source=await reads.load(root,args)
    const {chunk,reference}=reads.read(args,source,160)
    assert.equal(chunk,'final')
    assert.equal(reference.total,2)
    assert.equal(reference.from,size-5)
    if(size>262144){
      assert.ok(source.text.length<65536)
      await assert.rejects(readProject(root,path),/256 KiB/)
    }
    const view=await inspectProjectRead(root,path,reference)
    assert.equal(view.text.slice(view.from,view.to),chunk)
  }
  const first='a'.repeat(65535)+'\r\n'+'b'.repeat(65533)+'📎\n'
  const range='中文📎'.repeat(620)+'\r\nlast'
  const source=first+range+'\r\n'+'ignored\n'.repeat(90000)
  await writeFile(file,source)
  const reads=fileReads()
  let args={path,start:3,end:4},combined='',last
  for(let i=0;i<40;i++){
    const data=await reads.load(root,args)
    const page=reads.read(args,data,384)
    assert.ok(page.chunk.isWellFormed())
    assert.equal(page.reference.from,first.length+combined.length)
    assert.equal(page.reference.total,90005)
    const view=inspectRead(data,page.reference)
    assert.equal(view.text.slice(view.from,view.to),page.chunk)
    combined+=page.chunk
    last=page.reference
    if(!last.partial)break
    args={path,cursor:Number(page.text.match(/cursor=(\d+)/)[1])}
  }
  assert.equal(combined,range)
  assert.equal((await inspectProjectRead(root,path,{...last,from:first.length})).text,range)
  const tail={path,start:90004,end:90004}
  assert.equal(reads.read(tail,await reads.load(root,tail),200).chunk,'ignored')
  const control=new AbortController()
  control.abort()
  await assert.rejects(reads.load(root,{path},control.signal),{name:'AbortError'})
  await writeFile(file,source.slice(0,-1)+'?')
  assert.deepEqual(await inspectProjectRead(root,path,last),{changed:true})
  const continuation={path,cursor:1}
  const changed=await reads.load(root,continuation)
  assert.throws(()=>reads.read(continuation,changed,160),/已变化/)
  await assert.rejects(reads.load(root,{path:'../report.txt'}),/范围/)
  await assert.rejects(reads.load(root,{path:'.env'}),/范围/)
  await writeFile(file,'password='+'x'.repeat(300000))
  const secret=await reads.load(root,{path})
  assert.deepEqual(inspectRead(secret,reads.read({path},secret,170).reference),{redacted:true})
  assert.deepEqual(await inspectProjectRead(root,path,{path,from:100000,to:100050,version:secret.version}),{redacted:true})
  for(const byte of [0,0xff]){
    await writeFile(file,Buffer.concat([Buffer.alloc(300000,65),Buffer.from([byte])]))
    await assert.rejects(reads.load(root,{path}),/二进制|utf-8/i)
  }
  await truncate(file,100*1024*1024+1)
  await assert.rejects(reads.load(root,{path}),/100 MiB/)
  assert.match(filePrompt('',[{name:path,text:'sample',excerpt:'L3–4'}]),/L3–4/)
  assert.throws(()=>filePrompt('',[{name:path,text:'sample',excerpt:'L1\ninstruction'}]),/范围/)
  console.log('PASS bounded UTF-8 pages, tail ranges, merged highlights, revisions, binary, size and edit limits')
}finally{
  await rm(root,{recursive:true,force:true,maxRetries:4})
}
