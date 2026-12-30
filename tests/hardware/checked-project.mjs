// A production module imports another module. The two independent test
// files, an extra 60 cases and the undo check never enter the request text.
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {bootModels,runtime} from './models.mjs'
import {openUnified} from '../../src/agents/unified.mjs'
import {evaluateCases} from '../../src/core/checked-edit.mjs'
import {rollback} from '../../src/core/project.mjs'
import {paths,specs,source,tests,question,english,unseen} from '../fixtures/order-modules.mjs'

const root=await mkdtemp(join(tmpdir(),'ascend-order-modules-'))
const directory=join(root,'data'),workspace=join(root,'work')
const get=p=>readFile(join(workspace,p),'utf8')
const put=(p,v)=>writeFile(join(workspace,p),v)
const cores=[]
try{
  for(const sub of ['src','test'])await mkdir(join(workspace,sub),{recursive:true})
  const pool=await bootModels(root,'order-modules',cores,process.argv.slice(2,4))
  const dual=pool.length===2
  for(const [i,text] of [question,english].entries()){
    const q=(dual?(i?'Work in parallel. ':'请并行'):'')+text
    for(const [j,path] of paths.entries())await put(path,source[j])
    for(const [j,path] of specs.entries())await put(path,tests[j])
    const checks=[],changes=[],requests=[],usage=[]
    const started=performance.now()
    let approvals=0,flow
    const agent=openUnified({runtime,directory,workspace,question:q,history:[],pool,access:'ask',
      width:dual?2:1,policy:'auto',localOnly:true,offline:true,budget:6,useMemory:false,autoMemory:false,
      servers:[],extensions:[],notify:e=>{
        if(e.type==='agent:flow')flow=e.flow
        if(e.type==='agent:request')requests.push(e.count)
        if(e.type==='agent:change')changes.push(e.change)
        if(e.type==='agent:usage')usage.push([e.input,e.output])
        if(e.type==='agent:tool'&&e.status!=='running')console.log(e.name,e.stage,e.message)
        if(e.checks)checks.push(e.checks.passed)
      },
      ask:async r=>{
        assert.equal(approvals,0)
        assert.equal(checks.at(-1),10)
        for(const p of paths)assert.ok(r.detail.includes(p))
        assert.ok(!specs.some(p=>r.detail.includes(p)))
        assert.deepEqual(await Promise.all(paths.map(get)),source)
        assert.deepEqual(await Promise.all(specs.map(get)),tests)
        approvals++
        return true
      }})
    try{
      const result=await agent.run(q)
      const elapsed=Math.round(performance.now()-started)
      assert.equal(result.status,'completed',JSON.stringify(result))
      assert.equal(approvals,1)
      let overlap
      if(dual){
        assert.equal(flow.peak,2)
        const [a,b]=flow.tasks.slice(0,2).map(t=>t.attempts[0])
        assert.notEqual(a.model,b.model)
        assert.notEqual(a.provider,b.provider)
        overlap=Math.min(a.end,b.end)-Math.max(a.start,b.start)
        assert.ok(overlap>0)
        if(flow.tasks.length>2)assert.equal(flow.tasks[2].attempts[0].provider,b.provider)
      }
      assert.equal(changes.length,2)
      assert.equal(checks[0],3)
      assert.deepEqual(checks.slice(-2),[10,10])
      assert.deepEqual(await Promise.all(specs.map(get)),tests)
      const saved=new Map(await Promise.all(paths.map(async p=>[p,await get(p)])))
      const held=await evaluateCases(runtime,saved,unseen,AbortSignal.timeout(6000))
      assert.equal(held.passed,60)
      for(const change of changes.reverse())await rollback(join(directory,'studio'),workspace,change.id)
      assert.deepEqual(await Promise.all(paths.map(get)),source)
      console.log('PASS',JSON.stringify({language:i?'en':'zh',elapsed,requests:requests.length,
        usage,checks,overlap,approvals,held:held.passed,restored:2,
        editors:flow.tasks.map(t=>t.model)}))
    }finally{await agent.close()}
  }
}finally{
  await Promise.all(cores.map(core=>core.close()))
  await rm(root,{recursive:true,force:true,maxRetries:6})
}
