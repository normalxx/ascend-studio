import assert from 'node:assert/strict'
import {mkdir,mkdtemp,writeFile,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {directoryReader,directoryPage} from '../../src/core/directory.mjs'
import {estimate} from '../../src/core/context.mjs'

const root=await mkdtemp(join(tmpdir(),'ascend-folder-'))
try {
  const dir=join(root,'sales')
  await mkdir(dir)
  await mkdir(join(dir,'node_modules'))
  await writeFile(join(dir,'.env.local'),'')
  await writeFile(join(dir,'client.pem'),'')
  const files=Array.from({length:500},(_,i)=>String(i).padStart(3,'0')+'-到货明细📦.csv')
  for(let i=0;i<500;i+=20)
    await Promise.all(files.slice(i,i+20).map(name=>writeFile(join(dir,name),'')))
  const args={path:'sales'}
  const page=await directoryPage(root,args)
  assert.deepEqual(page.entries,files)
  assert.equal(page.next,null)
  const read=directoryReader(root)
  const info={}
  assert.deepEqual(JSON.parse(await read(args,6500,info)),files)
  assert.ok(!info.listing && !info.excerpt)
  files.push('z-TOTAL.csv')
  await writeFile(join(dir,files.at(-1)),'')
  const changed=await directoryPage(root,{...args,revision:page.revision,start:481})
  assert.equal(changed.changed,true)
  assert.equal(changed.start,1)
  assert.equal(changed.next,501)
  assert.equal((await directoryPage(root,{...args,query:'total',limit:12})).total,1)
  assert.deepEqual(JSON.parse(await read({...args,query:'Total'},160,{})),['z-TOTAL.csv'])
  for(const query of ['','到货','z-','total','CSV','📦','not here']){
    const request={...args,query,limit:12}
    const suggestions=await directoryPage(root,{...request,suggest:true})
    assert.deepEqual(suggestions,{entries:(await directoryPage(root,request)).entries})
  }
  let start=1,seen=[]
  while(start) {
    const step={}
    const text=await read({...args,start},160,step)
    assert.ok(estimate(text)<=160)
    const x=JSON.parse(text)
    assert.equal(step.excerpt,'directory')
    assert.equal(x.total,501)
    assert.equal(x.start,start)
    assert.ok(x.entries.length>0)
    assert.ok(!x.next_start||x.next_start===start+x.entries.length)
    seen.push(...x.entries)
    start=x.next_start
  }
  assert.deepEqual(seen,files)
  await writeFile(join(dir,'000-new.txt'),'')
  await assert.rejects(read({...args,start:501},200,{}),/changed/)
  assert.equal(JSON.parse(await read({...args,limit:3},200,{})).next_start,4)
  for(const invalid of [{start:-1},{start:1.2},{start:'2'},{query:[]},{query:'a'.repeat(161)},{limit:0},{limit:501}])
    await assert.rejects(directoryPage(root,invalid))
  for(const path of ['../','.git','sales/../','sales/node_modules'])
    await assert.rejects(directoryPage(root,{path}))
  console.log('PASS exact 500, full-name filtering, stable pages, 160-token budget, hidden files and invalid inputs')
} finally {
  await rm(root,{recursive:true,force:true,maxRetries:5})
}
