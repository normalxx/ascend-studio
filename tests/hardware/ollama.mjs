// Explicit opt-in against a local Ollama service with an existing chat GGUF.
// No account, pulls, shell commands or third-party tools are required.
import {mkdtemp,mkdir,rm,readFile,writeFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
import {join,resolve} from 'node:path'
import {spawnSync} from 'node:child_process'
import {tmpdir} from 'node:os'
import {normalize,listModels,check} from '../../src/models/connections.mjs'
import {member,openUnified} from '../../src/agents/unified.mjs'
import {rollback} from '../../src/core/project.mjs'

const base=process.env.ASCEND_OLLAMA_URL || 'http://127.0.0.1:11434'
const model=process.env.ASCEND_OLLAMA_MODEL
assert.match(base,/^http:\/\/127\.0\.0\.1:\d{1,5}\/?$/)
assert.ok(model,'Set ASCEND_OLLAMA_MODEL to an installed local model with tools')
const row=normalize({protocol:'ollama',base,model,context:8192,max:2048})
assert.ok(row.local)
assert.ok((await listModels(row,'')).includes(model))
for(const pass of ['first','warm']) {
  const r=await check(row,'')
  console.log(pass,r.ms,r.timing)
  assert.ok(r.timing?.total>=0)
}
console.log('tools',await check(row,'',true))
const pool=[member({id:'local-chat',profile:row,key:''})]
const dir=await mkdtemp(join(tmpdir(),'ascend-api-check-'))
const workspace=join(dir,'app')
const file=join(workspace,'basket.mjs')
const before='export function quantity(items) { return items.length }\n'
const actions=[],edits=[]
const question='修复 basket.mjs 中的 quantity。先用 read_file 查看，再用 replace_text 改成按所有明细项的整数 qty 求和，空数组返回 0。仅修改当前函数。'
const start=performance.now()
let client,reviews=0
try{
  await mkdir(workspace)
  await writeFile(file,before)
  client=openUnified({pool,runtime:resolve('runtime'),directory:dir,workspace,policy:'build',
    context:row.context,question,servers:[],budget:10,width:1,localOnly:true,autoMemory:false,useMemory:false,
    ask:r=>{
      if(r.title!=='修改 basket.mjs' || !r.detail.includes('qty') || reviews)return false
      reviews++
      return true
    }, notify:e=>{
      if(e.type==='agent:change')edits.push(e.change)
      if(e.type==='agent:tool' && e.status!=='running'){
        console.log(e.name,e.status,e.message?.slice(0,100))
        if(e.status==='completed')actions.push(e.name)
      }
    }})
  const result=await client.run(question)
  assert.equal(result.status,'completed')
  assert.ok(actions.includes('read_file') && actions.indexOf('read_file')<actions.indexOf('replace_text'))
  assert.equal(reviews,1)
  assert.equal(edits.length,1)
  const changed=await readFile(file,'utf8')
  assert.match(changed,/qty/)
  assert.notEqual(changed,before)
  const test=spawnSync(process.execPath,['--permission','--allow-fs-read='+file,'--input-type=module','-e',
    "import assert from 'node:assert/strict';import {quantity} from './basket.mjs';"+
    "assert.equal(quantity([]),0);assert.equal(quantity([{qty:2},{qty:6}]),8);"+
    "assert.equal(quantity([{qty:0},{qty:5},{qty:5}]),10);assert.equal(quantity([{qty:23}]),23)"],
    {cwd:workspace,env:{SystemRoot:process.env.SystemRoot},timeout:5000})
  assert.equal(test.status,0,'Held-out quantity checks failed')
  await rollback(join(dir,'studio'),workspace,edits[0].id)
  assert.equal(await readFile(file,'utf8'),before)
  console.log('PASS local discovery, tool probe, agent edit, one approval, four checks and undo',Math.round(performance.now()-start),'ms')
}finally{
  await client?.close()
  await rm(dir,{recursive:true,force:true,maxRetries:4})
}
