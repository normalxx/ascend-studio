// Optional real-model check for directory filters. All input files are temporary.
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {mkdir,mkdtemp,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {randomBytes} from 'node:crypto'
import {openUnified} from '../../src/agents/unified.mjs'
import {bootModels,runtime} from './models.mjs'

const model=process.argv[2]
if(!model)throw Error('Pass a local GGUF model path')
const root=await mkdtemp(join(tmpdir(),'ascend-folder-reconcile-'))
const workspace=join(root,'workspace')
const records=join(workspace,'records')
const name='z-ledger-'+randomBytes(4).toString('hex')+'.csv'
const cores=[],logs=[]
let client
try{
  await mkdir(records,{recursive:true})
  for(let i=0;i<500;i+=20)await Promise.all(Array.from({length:20},(_,j)=>
    writeFile(join(records,String(i+j).padStart(3,'0')+'-closed.csv'),'closed')))
  await writeFile(join(records,'.env.local'),'not for the model')
  await writeFile(join(records,name),'warehouse,opening,shipped,returned\nnorth,921,146,23\nsouth,818,291,51\n')
  const pool=await bootModels(root,'folder-reconcile',cores,[model])
  const question='请在工作区 records 目录中按文件名筛选包含 ledger 的 CSV。读取它，分仓计算期末库存，再计算两仓合计。期末=期初-出库+退回。列出数据源文件名、两行算式和合计，不要读取其他 CSV。'
  let answer='',requests=0
  client=openUnified({pool,runtime,directory:root,workspace,question,policy:'plan',budget:9,
    localOnly:true,offline:true,servers:[],useMemory:false,autoMemory:false,
    ask:async()=>assert.fail('Unexpected approval'),
    notify:e=>{
      if(e.type==='agent:delta')answer+=e.delta
      if(e.type==='agent:tool'&&e.status!=='running'){
        logs.push(e)
        console.log(e.name,e.status,e.args?.slice(0,135),e.message?.slice(0,95))
      }
      if(e.type==='agent:request')requests=e.count
    }})
  const result=await client.run(question)
  console.log(result.status,requests,answer.slice(-480))
  assert.equal(result.status,'completed')
  assert.ok(logs.some(e=>e.name==='list_files' && e.message?.includes(name)))
  assert.ok(logs.filter(e=>e.name==='read_file').length)
  assert.ok(logs.filter(e=>e.name==='read_file').every(e=>e.status==='completed'&&e.args.includes(name)))
  assert.doesNotMatch(JSON.stringify(logs),/\.env\.local|not for the model/)
  assert.ok(answer.includes(name))
  const numbers=answer.replaceAll(',','').match(/\d+/g)??[]
  for(const n of [798,578,1376])assert.ok(numbers.includes(String(n)),String(n))
  console.log('PASS real local, file 501/501, isolated CSV, both warehouses and total')
}finally{
  await client?.close()
  await Promise.allSettled(cores.map(core=>core.close()))
  await rm(root,{recursive:true,force:true,maxRetries:6})
}
