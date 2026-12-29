import assert from 'node:assert/strict'
import {mkdtemp,writeFile,readFile,rm,link,readdir,mkdir,symlink,realpath} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {openEnvelope} from '../../src/agents/runner-seal.mjs'
import {randomUUID,randomBytes} from 'node:crypto'
import {withSession,trimTurns,privateTurn} from '../../src/agents/runner-session.mjs'
import {optionsFor} from '../../src/agents/runner-options.mjs'
import {digest} from '../../src/core/vectors.mjs'

const base=['--workspace','.','--gguf','x','--prompt','hello']
for(const slug of ['', '..','UPPER','CON','a/b','./foo','_x','a'.repeat(49),'file:session','a b'])
  assert.throws(()=>optionsFor([...base,'--session',slug]))
assert.throws(()=>optionsFor([...base,'--session','orders','--allow-remote']))
assert.throws(()=>optionsFor([...base,'--forget-session','orders']))
assert.throws(()=>optionsFor(['--workspace','.','--session','x','--forget-session','orders']))
assert.equal(optionsFor(['--workspace','.','--forget-session','orders']).forget,'orders')
assert.equal(optionsFor([...base,'--session','orders-2']).session,'orders-2')
for(const text of ['不要保存这个客户编号','不用把这条写入记忆','请勿记录','Don’t ever log this.','Do not store this.','api_key=sensitivevalue','bearer abcdefghi'])
  assert.ok(privateTurn(text))
assert.equal(privateTurn('Use cents for currency.'),false)

const turns=Array.from({length:100},(_,i)=>({text:String(i)}))
assert.equal(trimTurns(turns).length,32)
assert.equal(turns[0].text,'68')
assert.deepEqual(trimTurns([{text:'a'},{text:'中'.repeat(180000)}]),[])
const project=await mkdtemp(join(tmpdir(),'runner-state-'))
const scope={directory:join(project,'state'),workspace:join(project,'work')}
const context=['local','build','a']
const secret=randomBytes(32).toString('base64')
const open=(fn,key=secret)=>withSession(scope,'alpha',slot=>fn({
  remove:slot.remove,bind:context=>slot.bind(context,undefined,{secret:key})}))
const enc=await openEnvelope({secret,scope:'one'})
const bytes=enc.seal(Buffer.from('hidden'))
assert.equal(bytes.includes('hidden'),false)
assert.equal((await openEnvelope({secret,scope:'one',bytes})).open().toString(),'hidden')
assert.throws((await openEnvelope({secret,scope:'two',bytes})).open)
await assert.rejects(openEnvelope({secret:'invalid',scope:'one'}))
await assert.rejects(openEnvelope({scope:'one',bytes}))
enc.close()
assert.ok(enc.graph.every(x=>x===0))
try{
  await mkdir(scope.directory)
  await mkdir(scope.workspace)
  if(process.platform==='win32'){
    // A CI TEMP path can contain an 8.3 alias. Force another spelling
    // even on volumes where short file names are disabled.
    scope.directory=join(project,'STATE')
    assert.notEqual(scope.directory,await realpath(scope.directory))
  }
  const id=randomUUID()
  const value='Charge all amounts in integer cents.'
  const vector=Buffer.alloc(1536).toString('base64')
  await open(async slot=>{
    const session=await slot.bind(context)
    assert.equal(session.restored,false)
    await assert.rejects(open(()=>{}),/already in use/)
    const memories=[{id,auto:true,text:value,key:'unit',updated:Date.now(),revision:3,
      fingerprint:digest(value),embedding:vector,shared:true,model:'private',source:'tools'},
      {id:randomUUID(),auto:true,text:'password=tester',key:'pass',updated:Date.now()}]
    const result=await session.save({id,turns:[{text:'hello'},{text:'hi'}],memories})
    assert.equal(result.memories.length,1)
    assert.equal(result.memories[0].shared,false)
    assert.equal(result.memories[0].embedding,vector)
  })
  const root=join(scope.directory,(await readdir(scope.directory))[0])
  const file=join(root,'session.bin')
  const raw=await readFile(file)
  assert.ok(!/tester|private|shared|workspace|tools|integer cents|hello/.test(raw.toString()))
  await assert.rejects(open(slot=>slot.bind(context),randomBytes(32).toString('base64')),/Invalid/)
  await open(async slot=>{
    const session=await slot.bind(context)
    const target={...session.value,turns:[{text:'aborted'},{text:'reply'}]}
    await assert.rejects(session.save(target,AbortSignal.abort()),{name:'AbortError'})
    const control=new AbortController()
    const pending=session.save(target,control.signal)
    control.abort()
    await assert.rejects(pending,{name:'AbortError'})
    assert.deepEqual(await readFile(file),raw)
    assert.ok(!(await readdir(root)).some(f=>f.endsWith('.tmp')))
  })
  const broken=Buffer.from(raw)
  broken[broken.length-1]^=1
  await writeFile(file,broken)
  await assert.rejects(open(slot=>slot.bind(context)),/Invalid/)
  await writeFile(file,raw)
  await assert.rejects(open(slot=>slot.bind(['other'])),/different/)
  const loaded=await open(slot=>slot.bind(context))
  assert.equal(loaded.restored,true)
  assert.equal(loaded.value.turns[1].state,'completed')
  assert.equal(loaded.value.memories[0].id,id)
  const mod=loaded.value
  mod.memories[0].embedding='x'
  mod.memories[0].shared=true
  await open(async slot=>{await (await slot.bind(context)).save(mod)})
  const repaired=await open(slot=>slot.bind(context))
  assert.equal(repaired.value.memories[0].embedding,undefined)
  assert.equal(repaired.value.memories[0].shared,false)
  await writeFile(file,'{')
  await assert.rejects(open(slot=>slot.bind(context)),/Invalid local session/)
  assert.equal(await readFile(file,'utf8'),'{')
  assert.equal(await open(slot=>slot.remove()),true)
  assert.equal(await open(slot=>slot.remove()),false)
  const unrelated=join(scope.workspace,'important.txt')
  await writeFile(unrelated,raw)
  await link(unrelated,file)
  await assert.rejects(open(slot=>slot.remove()),/Invalid local session/)
  assert.deepEqual(await readFile(unrelated),raw)
  const other=join(project,'outside')
  await mkdir(other)
  const escaped=join(project,'linked-state')
  await symlink(other,escaped,process.platform==='win32'?'junction':'dir')
  await assert.rejects(withSession({...scope,directory:escaped},'other',()=>{}),/Invalid local/)
  assert.deepEqual(await readdir(other),[])
  console.log('PASS bounded, exclusively held local sessions, invalid records, private facts and workspace isolation')
}finally{await rm(project,{recursive:true,force:true,maxRetries:4})}
