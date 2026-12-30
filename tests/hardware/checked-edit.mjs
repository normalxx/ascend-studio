// Model-in-the-loop. The harness must reject bad edits, preserve the
// public tests and independently validate the file after the write.
import assert from 'node:assert/strict'
import {mkdir,mkdtemp,writeFile,readFile,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {bootModels,runtime} from './models.mjs'
import {openUnified} from '../../src/agents/unified.mjs'
import {evaluateCases} from '../../src/core/checked-edit.mjs'
import {rollback} from '../../src/core/project.mjs'

const root=await mkdtemp(join(tmpdir(),'ascend-checked-'))
const directory=join(root,'data'),workspace=join(root,'workspace')
const cores=[]
const tasks=[
  {
    name:'freight',source:`export function freight(grams, base, step) {
  if (grams <= 500) return base
  return base + Math.floor((grams - 500) / 250) * step
}
`,
    question:'修复 src/freight.mjs 的运费计算。前 500 克收基础运费，超出后每 250 克加一次费用，不足 250 克的部分也算一次。运行 test/freight.test.mjs 验证。',
    rows:[[250,990,300],[500,999,400],[501,600,175],[750,510,101],[751,450,200]],
    hidden:Array.from({length:30},(_,i)=>[321+81*i,400+12*i,93+i]),
    expected:([g,b,s])=>b+Math.max(0,Math.trunc((g-500+249)/250))*s,
  },
  {
    name:'refund',source:`export function refund(lines, fee) {
  const cents = lines.reduce((sum, row) => sum + row.price * row.count, 0)
  return Math.max(0, cents - fee)
}
`,
    question:'Fix src/refund.mjs and run test/refund.test.mjs. Deduct already returned units on each line. Charge the fee once, with a zero minimum on the total. Keep the existing signature.',
    rows:[[[{price:800,count:3,returned:2}],50],[[{price:77,count:5,returned:1},{price:125,count:2,returned:2}],10],
      [[{price:23,count:1,returned:0}],60],[[],0],[[{price:32,count:1,returned:0}],0]],
    hidden:Array.from({length:30},(_,i)=>[[{price:301+i,count:7,returned:i%8},
      {price:142,count:13,returned:i%11}],i*35]),
    expected:([lines,fee])=>Math.max(0,lines.map(r=>r.price*(r.count-r.returned)).reduce((x,y)=>x+y,0)-fee),
  },
]
try{
  for(const sub of ['src','test'])await mkdir(join(workspace,sub),{recursive:true})
  const pool=await bootModels(root,'checked-run',cores,[process.argv[2]])
  for(const task of tasks){
    const {name,source,question,expected}=task
    const path='src/'+name+'.mjs',spec='test/'+name+'.test.mjs'
    const read=p=>readFile(join(workspace,p),'utf8')
    const fixture="import assert from 'node:assert/strict'\nimport {"+name+"} from '../"+path+"'\n"+
      task.rows.map(args=>'assert.equal('+name+'('+args.map(v=>JSON.stringify(v)).join(',')+'),'+expected(args)+')').join('\n')
    await writeFile(join(workspace,path),source)
    await writeFile(join(workspace,spec),fixture)
    const changes=[],checks=[]
    const start=performance.now()
    let requests=0,reviewed=0
    const agent=openUnified({runtime,directory,workspace,question,history:[],pool,
      access:'ask',width:1,policy:'auto',localOnly:true,offline:true,budget:8,
      useMemory:false,autoMemory:false,servers:[],extensions:[],
      notify:e=>{
        if(e.type==='agent:change')changes.push(e.change)
        if(e.type==='agent:request')requests++
        if(e.checks)checks.push(e.checks.passed)
        if(e.type==='agent:tool'&&e.status!=='running')console.log(e.name,e.status,e.args?.slice(0,680),e.message?.slice(0,200))
      },
      ask:r=>{
        assert.equal(checks.at(-1),task.rows.length)
        if(r.title!=='修改 '+path||reviewed||!r.detail.includes('@@'))return false
        reviewed++
        return true
      }})
    try{
      const output=await agent.run(question)
      const elapsed=Math.round(performance.now()-start)
      assert.equal(output.status,'completed')
      assert.equal(reviewed,1)
      assert.equal(changes.length,1)
      assert.equal(changes[0].path,path)
      assert.ok(checks[0]<task.rows.length)
      assert.deepEqual(checks.slice(-2),[task.rows.length,task.rows.length])
      assert.equal(await read(spec),fixture)
      const unseen=task.hidden.map(args=>({args,name,expected:expected(args)}))
      const holdout=await evaluateCases(runtime,await read(path),unseen,AbortSignal.timeout(5000))
      assert.equal(holdout.passed,unseen.length)
      await rollback(join(directory,'studio'),workspace,changes[0].id)
      assert.equal(await read(path),source)
      console.log('PASS',name,JSON.stringify({checks,heldOut:holdout.passed,requests,elapsed}))
    }finally{await agent.close()}
  }
}finally{
  await Promise.all(cores.map(core=>core.close()))
  await rm(root,{recursive:true,force:true,maxRetries:5})
}
