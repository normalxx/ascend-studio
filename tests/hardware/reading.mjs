// Opt-in real inference. No cloud providers, external servers or credentials.
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {mkdtemp,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {openUnified} from '../../src/agents/unified.mjs'
import {bootModels,runtime} from './models.mjs'

const model=process.argv[2]
if(!model)throw Error('Pass a local GGUF model path')
const root=await mkdtemp(join(tmpdir(),'ascend-inventory-'))
const path='inventory.txt'
const ledger=['Opening stock = 1493 units. The final adjustments follow the audit trail.',
  ...Array.from({length:151},(_,i)=>'Bay '+(i+1)+'    physical count verified    no adjustment'),
  'Final adjustments: shipped 267 units, returned to stock 19 units. End of audit.'].join('\n')
const question='请顺序阅读工作区 inventory.txt，从开头的期初库存和末尾的最终调整计算期末库存。若返回部分内容，请用同一路径和工具给出的 cursor 继续读取，直到看到 End of audit。只返回有具体数值的算式和结果。'
const cores=[]
let client
try{
  await writeFile(join(root,path),ledger)
  const pool=await bootModels(root,'inventory',cores,[model])
  const reads=[]
  let answer='',calls=0
  client=openUnified({pool,runtime,directory:root,workspace:root,question,policy:'plan',budget:10,
    localOnly:true,servers:[],useMemory:false,autoMemory:false,
    ask:async()=>assert.fail('Read-only task unexpectedly requested approval'),
    notify:e=>{
      if(e.type==='agent:delta')answer+=e.delta
      if(e.type==='agent:tool'&&e.status!=='running'){
        console.log(e.name,e.status,e.args?.slice(0,100),e.read&&[e.read.start,e.read.last,e.read.partial])
        if(e.name==='read_file'&&e.status==='completed')reads.push(e)
      }
      if(e.type==='agent:request')calls=e.count
      if(e.type==='kv:memory')console.log('KV',e.matched_tokens,e.prompt_tokens)
    }})
  const result=await client.run(question)
  console.log(result.status,calls,answer.slice(-450))
  assert.equal(result.status,'completed')
  assert.ok(reads[0]?.read.partial&&reads.length>1,'Expected a paged read')
  assert.ok(reads.slice(1).every((e,i)=>e.read.continued&&e.read.from===reads[i].read.to))
  assert.equal(reads.map(e=>e.message).join('')===ledger,true,'Missing or duplicated text')
  const numbers=answer.replaceAll(',','').match(/\d+/g)??[]
  for(const n of [1493,267,19,1245])assert.ok(numbers.includes(String(n)))
  console.log('PASS local inventory reconciliation across consecutive file reads')
}finally{
  await client?.close()
  await Promise.allSettled(cores.map(core=>core.close()))
  await rm(root,{recursive:true,force:true,maxRetries:6})
}
