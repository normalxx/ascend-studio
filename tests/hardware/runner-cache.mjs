// Fresh processes. The application, not this test, generates the encryption key.
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {createInterface} from 'node:readline'
import {mkdtemp,readFile,writeFile,mkdir,readdir,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'

const [file,backend,device]=process.argv.slice(2)
assert.ok(file&&backend&&device,'Supply GGUF, backend and device')
const root=await mkdtemp(join(tmpdir(),'runner-restore-'))
const workspace=join(root,'project')
const state=join(root,'state')
const env={...process.env,ASCEND_AGENT_STATE:state}
const args=['--gguf',resolve(file),'--backend',backend,'--device',device,'--mode','chat',
  '--context','8192','--max-output','64','--session','shipments','--steps','1','--disk-cache']
await mkdir(workspace)
const pid=new Set()
const keys=async()=> (await readdir(state,{recursive:true})).filter(f=>f.endsWith('.kv')).map(f=>join(state,f))
async function invoke(query){
  const child=spawn(process.execPath,['scripts/agent.mjs','--workspace',workspace,'--json',
    ...(query?[...args,'--prompt',query]:['--forget-session','shipments'])],
    {env,windowsHide:true,stdio:['ignore','pipe','inherit']})
  const done=once(child,'close')
  const timer=setTimeout(()=>child.kill(),180000)
  let result
  try{
    for await(const line of createInterface({input:child.stdout,crlfDelay:Infinity})){
      const event=JSON.parse(line)
      if(event.type==='result')result=event
      if(event.type==='ready'){
        assert.equal(event.device,device)
        assert.equal(event.context,8192)
        if(event.workerPid)pid.add(event.workerPid)
      }
    }
    assert.equal((await done)[0],0,JSON.stringify(result))
    assert.equal(result.status,'completed')
    console.log('process',child.pid,JSON.stringify({text:result.text,session:result.session,
      disk:result.disk,ms:result.elapsedMs,first:result.firstTextMs}))
    return result
  }finally{
    clearTimeout(timer)
    if(child.exitCode==null){child.kill();await done}
  }
}
try{
  const rows=Array.from({length:48},(_,i)=>'Order '+(100+i)+' has '+(i+5)+' parcels.').join('\n')
  const q='Use this ledger. Only output a number.\n'+rows+'\nHow many parcels for order 147?'
  const initial=await invoke(q)
  assert.equal(initial.text.trim(),'52')
  assert.equal(initial.disk.write,'committed')
  const resumed=await invoke('In the previous ledger, how many parcels for order 100? Only output the number.')
  assert.equal(resumed.text.trim(),'5')
  assert.equal(resumed.disk.read,'hit')
  assert.ok(resumed.disk.matched>=256)
  const paths=await keys()
  assert.equal(paths.length,1)
  const hash=async()=>createHash('sha256').update(await readFile(paths[0])).digest('hex')
  const before=await hash()
  const privateResult=await invoke('Do not record this. How much is 4 + 4? Only output the number.')
  assert.equal(privateResult.disk.enabled,false)
  assert.equal(privateResult.session.saved,false)
  assert.equal(await hash(),before)
  await writeFile(paths[0],Buffer.alloc(100))
  const rebuilt=await invoke('In the previous ledger, how many parcels for order 101? Only output the number.')
  assert.equal(rebuilt.text.trim(),'6')
  assert.equal(rebuilt.disk.read,'invalid')
  assert.equal(rebuilt.disk.write,'committed')
  assert.equal((await invoke()).forgotten,true)
  assert.equal((await keys()).length,0)
  assert.equal(pid.size,4)
  console.log('PASS restart, worker PIDs',...pid,'encrypted KV hit, private-turn isolation, corruption recovery and deletion')
}finally{await rm(root,{recursive:true,force:true,maxRetries:5})}
