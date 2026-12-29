import assert from 'node:assert/strict'
import {mkdtemp,writeFile,readFile,link,rename,symlink,unlink,rm,mkdir} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {ProjectIndex,compactMatches} from '../../src/core/navigation.mjs'

const temp=await mkdtemp(join(tmpdir(),'ascend-files-'))
const root=join(temp,'shop')
const index=new ProjectIndex(root,resolve('runtime'))
const write=(path,text)=>writeFile(join(root,path),text)
const files=1248
try {
  for(const dir of ['src','generated','src/hidden','src/allow','.git','dist','src/nested','src/no-rules'])
    await mkdir(join(root,dir),{recursive:true})
  for(let first=0;first<files;first+=24) {
    await Promise.all(Array.from({length:Math.min(24,files-first)},(_,i)=>{
      const n=first+i
      return write('src/f'+n.toString().padStart(4,'0')+'.ts','export const price'+n+' = '+n+' // catalog\n')
    }))
  }
  const outside=join(temp,'outside.ts')
  await writeFile(outside,'export const HiddenName = 0')
  const hidden='export function HiddenName() {}'
  await write('.gitignore','/generated/\n*.private.ts\nsrc/allow/*.ts\n')
  await write('src/allow/.gitignore','!open.ts\n')
  await write('src/.gitignore','hidden/\n')
  await write('src/allow/open.ts','export interface OpenOrder {}\n')
  for(const name of ['generated/o.ts','src/hidden/x.ts','src/x.private.ts','src/allow/m.ts','.env','.git/info.ts','dist/compiled.ts'])
    await write(name,hidden)
  await write('src/nested/notes.txt','prefix ' + 'x'.repeat(380)+' expandOrder\n')
  await write('src/nested/junk.js',Buffer.from([0,128,2]))
  await write('src/nested/half.js',Buffer.from([0x80,0xff]))
  await write('src/nested/huge.js','x'.repeat(262145))
  await write('src/nested/secret.txt','api_key = "sample-credential-value-never-share"')
  await write('src/no-rules/.gitignore','!'.repeat(80000))
  await write('src/no-rules/secret.ts',hidden)
  await link(outside,join(root,'src/link.ts'))
  try { await symlink(temp,join(root,'src/back'),process.platform==='win32'?'junction':'dir') }
  catch(e){if(!['EPERM','EACCES','ENOTSUP'].includes(e.code))throw e}
  const target='src/zz-order.ts'
  const body='// export function lookupOrder() {}\nexport async function lookupOrder(key: string) { return key }\n'
  await write(target,body)
  const search=(query,kind='symbol',options={})=>index.query({kind,query,...options})
  const start=performance.now()
  const cold=await search('lookupOrder')
  const warmStart=performance.now()
  assert.deepEqual(cold.matches.map(m=>[m.path,m.line]),[[target,2]])
  assert.ok(cold.filesChecked>files)
  assert.equal(cold.limited,false)
  assert.equal(cold.excluded.binary,2)
  assert.equal(cold.excluded.large,1)
  assert.ok(cold.excluded.links>=1&&cold.excluded.ignored>=4&&cold.excluded.rules===1)
  assert.match(compactMatches(cold).matches[0],/^src\/zz-order.ts:2 /)
  const hot=await search('lookupOrder')
  const end=performance.now()
  assert.equal(hot.parsed,0)
  assert.equal(hot.reused,cold.parsed)
  assert.deepEqual(hot.matches,cold.matches)
  console.log('index',JSON.stringify({files:cold.filesChecked,parsed:cold.parsed,reused:hot.reused,
    first_ms:Math.round(warmStart-start),again_ms:Math.round(end-warmStart)}))
  assert.equal((await search('OpenOrder')).matches[0].path,'src/allow/open.ts')
  assert.equal((await search('HiddenName','text')).matches.length,0)
  assert.equal((await search('HiddenName','text',{path:'src/hidden'})).matches.length,0)
  assert.equal((await search('HiddenName','file')).matches.length,0)
  assert.equal((await search('link.ts','file')).matches.length,0)
  assert.equal((await search('zz-order','file')).matches[0].path,target)
  assert.match((await search('expandOrder','text',{path:'src/nested'})).matches[0].text,/expandOrder/)
  assert.doesNotMatch(JSON.stringify(await search('api_key','text',{path:'src/nested'})),/sample-credential/)
  await write('src/nested/long.txt','password='+'q'.repeat(290)+'markerNonPublic\n'+
    '-----BEGIN TEST PRIVATE KEY-----\nprivateField\n-----END TEST PRIVATE KEY-----\nexport const isSafe = true\n')
  for(const term of ['markerNonPublic','privateField'])
    assert.equal((await search(term,'text',{path:'src/nested'})).matches.length,0)
  assert.equal((await search('isSafe','symbol',{path:'src/nested'})).matches[0].line,5)
  assert.equal((await search('HiddenName','text',{path:'dist'})).excluded.generated,1)
  const p1=await search('price','symbol',{limit:3})
  const p2=await search('price','symbol',{limit:3,start:p1.nextStart})
  assert.equal(p1.nextStart,4)
  assert.equal(p2.nextStart,7)
  assert.equal(new Set([...p1.matches,...p2.matches].map(m=>m.path)).size,6)
  await write(target,body.replaceAll('lookupOrder','refundOrder'))
  const changed=await search('refundOrder')
  assert.equal(changed.parsed,1)
  assert.equal(changed.matches[0].line,2)
  await write('src/.gitignore','hidden/\nzz-order.ts\n')
  assert.equal((await search('refundOrder')).matches.length,0)
  await rename(join(root,target),join(root,'src/new.ts'))
  assert.equal((await search('refundOrder')).matches[0].path,'src/new.ts')
  await unlink(join(root,'src/new.ts'))
  assert.equal((await search('refundOrder')).matches.length,0)
  await write('src/new.ts','// no declaration here\n')
  assert.equal((await search('refundOrder')).matches.length,0)
  for(const path of ['..','../shop','src/../../','.git','src/f0001.ts'])
    await assert.rejects(search('order','file',{path}))
  const controller=new AbortController()
  const pending=index.query({query:'refundOrder'},controller.signal)
  controller.abort()
  await assert.rejects(pending,{name:'AbortError'})
  index.clear()
  assert.equal((await search('OpenOrder','symbol',{path:'src/allow'})).parsed,1)
  assert.match(await readFile(outside,'utf8'),/HiddenName/)
  console.log('PASS project scope, large folders, ignore rules, pagination, symbol refresh, links and cancellation')
}finally{index.clear();await rm(temp,{recursive:true,force:true,maxRetries:4})}
