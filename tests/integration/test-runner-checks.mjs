import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdtemp,mkdir,writeFile,readFile,stat,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import * as checkKit from '../../src/tools/project-check.mjs'

const root=await mkdtemp(join(tmpdir(),'ascend-cli-check-'))
const workspace=join(root,'client 项目')
await mkdir(workspace)
const args=['scripts/agent.mjs','--workspace',workspace,'--allow-checks','--access','ask']
const env={...process.env,ASCEND_AGENT_STATE:join(root,'state'),PRIVATE_TEST_VAR:'not-a-dependency'}
function start(options){
  const p=spawn(process.execPath,[...args,...options],{env,windowsHide:true,stdio:'pipe'})
  const exit=once(p,'close')
  const rows=createInterface({input:p.stdout})[Symbol.asyncIterator]()
  const log=[]
  const send=o=>p.stdin.write(JSON.stringify(o)+'\n')
  const next=async type=>{
    for(;;){
      const row=await rows.next()
      assert.ok(!row.done,'Expected '+type)
      const e=JSON.parse(row.value)
      log.push(e)
      if(e.type===type)return e
      assert.ok(!['result','approval','error'].includes(e.type),e.error??e.type)
    }
  }
  return {p,exit,send,next,log}
}
const cmd='node --test cost.test.mjs'
const source=[
  'import {test} from "node:test"',
  'import {writeFileSync} from "node:fs"',
  'test("total",()=>{if(process.env.PRIVATE_TEST_VAR)throw Error("bad env");writeFileSync("amount.txt","239")})',
  'console.log("API_KEY=never-in-the-receipt")',
].join('\n')
const present=()=>stat(join(workspace,'amount.txt')).then(()=>true,()=>false)
const test=join(workspace,'cost.test.mjs')
let cli
try{
  await writeFile(test,source)
  const flat=start(['--prompt',cmd,'--json'])
  assert.match((await flat.next('result')).error,/interactive terminal/)
  assert.equal((await flat.exit)[0],1)
  assert.equal(await present(),false)

  cli=start(['--stdio'])
  const {send,next,log}=cli
  if(!checkKit.checkKind){
    assert.match((await next('result')).error,/lacks reviewed project checks/)
    assert.equal((await cli.exit)[0],1)
    console.log('PASS checks fail closed on a build without project-check support')
  }else{
    const ready=await next('ready')
    assert.equal(ready.source,'checks')
    assert.equal(ready.checks,true)
    for(const text of [cmd+' && echo other','Do not run '+cmd,'Run '+cmd+' and fix cost.mjs, then rerun']){
      send({type:'run',text})
      assert.equal((await next('result')).status,'failed')
    }
    for(const choice of ['cancel','other','allow','allow']){
      send({type:'run',text:cmd})
      const q=await next('approval')
      assert.ok(q.projectCheck)
      assert.ok(q.title.includes(cmd)&&q.detail.includes('network'))
      assert.equal(await present(),false)
      if(choice==='cancel')send({type:'cancel',turn:q.turn})
      else{
        if(q.turn===6)await writeFile(test,source+'\n')
        send({type:'answer',turn:q.turn,id:q.id,choice})
      }
      const result=await next('result')
      assert.equal(result.status,choice==='cancel'?'interrupted':q.turn===7?'completed':'partial')
      assert.deepEqual(result.changes,[])
      assert.equal(result.calls,0)
      if(q.turn===6)assert.match(result.text,/changed after approval/)
      if(q.turn===7){
        assert.equal(result.command.command,cmd)
        assert.equal(result.command.exit,0)
        assert.ok(result.command.bytes>10)
        assert.equal(await readFile(join(workspace,'amount.txt'),'utf8'),'239')
      }
    }
    assert.ok(!JSON.stringify(log).includes('never-in-the-receipt'))
    send({type:'close'})
    await next('closed')
    assert.equal((await cli.exit)[0],0)
    console.log('PASS CLI named checks, no free-form execution, cancel, deny, stale approval, receipt and project environment')
  }
}finally{
  if(cli?.p.exitCode===null){cli.p.stdin.end();await cli.exit}
  await rm(root,{recursive:true,force:true,maxRetries:5})
}
