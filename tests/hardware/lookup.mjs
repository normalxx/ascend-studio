import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {AscendCore} from '../../src/models/engine.mjs'
import {readModelProfile} from '../../src/models/gguf.mjs'

import {prompts,expected} from './lookup-fixture.mjs'

const profile=await readModelProfile(resolve(process.argv[2]))
const backend=process.env.ASCEND_BACKEND || 'cuda'
const device=process.env.ASCEND_DEVICE || ({cpu:'CPU',cuda:'CUDA0',vulkan:'Vulkan0'})[backend]
const runtime=resolve(process.env.ASCEND_GRAPH_RUNTIME||'runtime')
const state=await mkdtemp(join(tmpdir(),'ascend-proposal-'))
const baseline=new Map()
try{
  for(const width of (process.argv.length>3?process.argv.slice(3):['0','auto','auto','0'])){
    process.env.ASCEND_GRAPH_LOOKAHEAD=width
    const core=new AscendCore(runtime,state,()=>{})
    try {
      const engine=await core.start({...profile,device},backend,8192)
      assert.equal(engine.executionPath,'ascend-graph-'+backend)
      for(const [idx,content] of prompts.entries()){
        if(process.env.ASCEND_FIXTURE_ONLY==='1' && idx!==2 && idx!==0)continue
        const begin=performance.now()
        const reply=await fetch(engine.endpoint+'/v1/chat/completions',{method:'POST',
          headers:{'content-type':'application/json'},signal:AbortSignal.timeout(200000),
          body:JSON.stringify({messages:[{role:'user',content}],stream:false,max_tokens:1600,temperature:0})})
        const data=await reply.json()
        assert.ok(reply.ok,data.error?.message)
        const {message,finish_reason}=data.choices[0]
        const text=message.content
        const hash=createHash('sha256').update(text).digest('hex')
        let verified
        if(idx===2){
          try{assert.deepEqual(JSON.parse(text),expected);verified=true}catch{verified=false}
        }
        if(!baseline.has(idx))baseline.set(idx,hash)
        const t=data.timings
        console.log(JSON.stringify({idx,width,backend,device,layers:engine.tuning.layers,
          hash:hash.slice(0,16),same:hash===baseline.get(idx),finish_reason,
          verified,ms:Math.round(performance.now()-begin),...t}))
        assert.equal(t.lookup_resets,0)
        assert.equal(t.lookup_max,engine.tuning.lookahead)
        assert.equal(finish_reason,'stop')
        assert.equal(hash,baseline.get(idx))
        if(idx===2){
          assert.equal(verified,true)
          if(t.lookup_max){
            assert.ok(t.lookup_trials>0 && t.lookup_accepted>0)
            assert.ok(t.lookup_offered>=t.lookup_accepted)
          }
        } else assert.equal(t.lookup_trials,0)
        if(width==='0')assert.equal(t.lookup_offered,0)
        if(idx===0)assert.match(text,/\b79\b/)
      }
    }finally{await core.close()}
  }
}finally{await rm(state,{recursive:true,force:true,maxRetries:3})}
