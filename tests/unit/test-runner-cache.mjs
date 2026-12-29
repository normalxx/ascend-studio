import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {mkdtemp,rm,readdir,readFile,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {sessionCache} from '../../src/agents/runner-cache.mjs'

const dir=await mkdtemp(join(tmpdir(),'ascend-snapshot-'))
const scope='agent-'+'a'.repeat(28)
const id='test-one'
const key=randomBytes(32)
const cache=sessionCache(dir,id,async()=>key)
const file=join(dir,'graph.test')
const blob=Buffer.from('fake state prefix '.repeat(12))
const entries=async()=>(await readdir(join(dir,'graph-kv'))).filter(f=>f.endsWith('.kv'))
try{
  await writeFile(file,'synthetic-worker')
  const w=cache.worker(file,{identity:'stable'},{
    backend:'cpu',architecture:'model',context:8192,layers:0,threads:4})
  assert.equal(w.grant(scope,'wrong'),undefined)
  assert.equal(await w.begin(scope,true),undefined)
  let end=w.grant(scope,id)
  const slot=await w.begin(scope,true)
  assert.equal(slot.read,'miss')
  // A short first prompt still consumes this turn's only cache opportunity.
  assert.equal(await w.begin(scope,false),undefined)
  end()
  await cache.finish(true)
  assert.deepEqual(await entries(),[])
  if(slot.save){
    for(const action of ['abort','partial','completed']){
      end=w.grant(scope,id)
      const signal=new AbortController()
      const first=await w.begin(scope,true)
      assert.equal(await first.save(blob,signal.signal),'staged')
      end()
      assert.deepEqual(await entries(),[])
      if(action==='abort')signal.abort()
      const status=await cache.finish(action!=='partial',signal.signal)
      assert.equal(status,action==='completed'?'committed':'cancelled')
    }
    const names=await entries()
    assert.equal(names.length,1)
    assert.equal((await readFile(join(dir,'graph-kv',names[0]))).includes(blob),false)
    end=w.grant(scope,id)
    assert.deepEqual((await w.begin(scope,true)).bytes,blob)
    end()
  }else assert.equal(slot.write,'free_space_reserve')
  await cache.clear()
  assert.deepEqual(await entries(),[])
  console.log('PASS optional encrypted KV holds the first prompt only and commits after a completed turn')
}finally{await rm(dir,{recursive:true,force:true,maxRetries:5})}
