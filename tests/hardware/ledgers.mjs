// Real local model + loopback only. The model sees column names, never
// transaction rows. Validate the exported tables without another model.
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,readFile,writeFile,readdir,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createHash} from 'node:crypto'
import {bootModels,runtime} from './models.mjs'
import {openUnified} from '../../src/agents/unified.mjs'
import {rollback} from '../../src/core/project.mjs'
import {zh,en,inputs,outputs,left,right} from '../fixtures/ledgers.mjs'

const root=await mkdtemp(join(tmpdir(),'local-ledgers-'))
const workspace=join(root,'work'),directory=join(root,'data')
const cores=[]
const get=p=>readFile(join(workspace,p),'utf8')
const onlySources=async()=>assert.deepEqual((await readdir(workspace)).sort(),inputs)
try{
  await mkdir(workspace)
  const pool=await bootModels(root,'ledger',cores,process.argv.slice(2,3))
  for(const [i,q] of [zh,en].entries()){
    const a=i?left:left.replace('order_id,amount,notes,ccy','订单号,应收金额,备注,币种')
    const b=i?right:right.replace('reference\tpaid\tcurrency','交易号\t实收金额\t货币')
    for(const [j,t] of [a,b].entries())await writeFile(join(workspace,inputs[j]),t)
    let approvals=0,requests=0,summary=''
    const changes=[],tools=[],usage=[]
    const agent=openUnified({workspace,directory,runtime,question:q,pool,access:'ask',policy:'auto',
      localOnly:true,offline:true,budget:3,autoMemory:true,memories:[],servers:[],
      notify(e){
        if(e.type==='agent:tool'&&e.status==='completed')tools.push(e.name)
        if(e.type==='agent:request')requests=e.count
        if(e.type==='agent:usage')usage.push([e.input,e.output])
        if(e.type==='agent:change')changes.push(e.change)
        if(e.type==='agent:delta')summary+=e.delta
      },
      ask:async r=>{
        assert.equal(approvals++,0)
        await onlySources()
        for(const name of [...inputs,...outputs])assert.ok(r.detail.includes(name))
        assert.match(r.detail,/-0\.01/)
        assert.doesNotMatch(r.detail,/ignore this cell|=1\+1|=2\+3/)
        return true
      }})
    const start=performance.now()
    try{
      const result=await agent.run(q)
      const ms=Math.round(performance.now()-start)
      assert.equal(result.status,'completed',summary)
      assert.ok(requests>=1&&requests<=2)
      assert.equal(usage.length,requests)
      assert.equal(approvals,1)
      assert.deepEqual(tools,['csv_reconcile'])
      assert.equal(changes.length,2)
      assert.equal(result.learning,undefined)
      assert.ok(changes[0].batch&&changes[0].batch===changes[1].batch)
      const csv=await get(outputs[0]),md=await get(outputs[1])
      for(const v of [a,b])assert.ok(md.includes(createHash('sha256').update(v).digest('hex')))
      assert.doesNotMatch(csv+md,/ignore this cell|=1\+1|=2\+3/)
      const rows=csv.trim().split(/\r?\n/).slice(1)
      assert.equal(rows.length,10)
      const classes=rows.map(r=>r.split(',')[1].replaceAll('"',''))
      assert.deepEqual(classes,['match','match','mismatch','duplicate','match','invalid',
        'invalid','left_only','invalid','right_only'])
      assert.match(rows[2],/"L5","L3","0\.30","0\.31","","","-0\.01"/)
      assert.match(rows[3],/"L6 L7"/)
      for(const price of ['1304.96','1312.21','-7.25','-7.24','-0.01'])assert.ok(md.includes(price))
      for(const change of changes.reverse())await rollback(join(directory,'studio'),workspace,change.id)
      await onlySources()
      assert.deepEqual(await Promise.all(inputs.map(get)),[a,b])
      console.log('PASS',JSON.stringify({language:i?'en':'zh',requests,usage,approvals,ms,
        compared:17,groups:10,exceptions:7,changed:2,restored:2}))
    }finally{await agent.close()}
  }
}finally{
  await Promise.all(cores.map(c=>c.close()))
  await rm(root,{recursive:true,force:true,maxRetries:5})
}
