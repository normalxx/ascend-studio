// Run against an installed local GGUF worker or an explicitly supplied loopback API.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createInterface} from 'node:readline'

const source=process.argv.slice(2)
if(!source.length || source.includes('--allow-remote') || source.includes('--key-env'))
  throw Error('Supply --gguf FILE [--backend ID --device ID] or a local --api URL --model ID')
const root=await mkdtemp(join(tmpdir(),'ascend-cli-work-'))
const workspace=join(root,'project'),file=join(workspace,'src','invoice.mjs')
const env={...process.env,ASCEND_AGENT_STATE:join(root,'state')}
const original=[
  'export function amount(lines, coupon, delivery) {',
  '  const subtotal = lines.reduce((sum, item) => sum + item.price * item.count, 0)',
  '  return Math.max(0, subtotal + coupon) + delivery',
  '}','',
].join('\n')
await mkdir(join(workspace,'src'),{recursive:true})
await writeFile(file,original)
const check=join(root,'assert.mjs')
await writeFile(check,[
  "import assert from 'node:assert/strict'",
  "import {amount} from './project/src/invoice.mjs'",
  "assert.equal(amount([{price:84,count:3}],17,8),243)",
  "assert.equal(amount([{price:49,count:2},{price:15,count:3}],25,4),122)",
  "assert.equal(amount([{price:10,count:1}],20,4),4)",
  "assert.equal(amount([],0,0),0)",
  "assert.equal(amount([{price:29,count:7}],0,9),212)",
].join('\n'))
const run=['scripts/agent.mjs','--workspace',workspace]
const child=spawn(process.execPath,[...run,...source,'--access','ask','--mode','build','--stdio'],
  {env,windowsHide:true,stdio:['pipe','pipe','inherit']})
const send=s=>child.stdin.write(JSON.stringify(s)+'\n')
const closed=once(child,'close')
const timer=setTimeout(()=>child.kill(),600000)
const events=[],started=performance.now()
let checkpoint,ready
try{
  for await(const line of createInterface({input:child.stdout})){
    const e=JSON.parse(line)
    events.push(e)
    if(e.type==='ready'){
      ready=performance.now()
      console.log(JSON.stringify(e),'load_ms',Math.round(ready-started))
      send({type:'run',text:'修复 src/invoice.mjs 的 amount 函数，优惠券现在会加价。优惠应从商品小计中扣除，小计抵扣后最低为零，再加配送费。请先读取文件，直接修改这一处，保留其余内容，不改接口。重新读取核对结果。'})
    }
    if(e.type==='tool' && e.status!=='running')console.log(e.name,e.status,e.atMs)
    if(e.type==='approval'){
      assert.equal(e.title,'修改 src/invoice.mjs')
      assert.ok(e.detail.includes('subtotal + coupon'))
      assert.ok(e.detail.includes('subtotal - coupon'))
      assert.equal(await readFile(file,'utf8'),original)
      send({type:'answer',turn:e.turn,id:e.id,choice:'allow'})
    }
    if(e.type==='result'){
      console.log('result',e.status,e.calls,Math.round(performance.now()-ready),
        'first_tool',e.firstToolMs,'first',e.firstTextMs,'matched',e.matchedTokens,'prompt',e.promptTokens,'chars',e.text?.length,e.error??'')
      assert.equal(e.status,'completed')
      assert.equal(e.changes.length,1)
      checkpoint=e.changes[0]
      send({type:'close'})
    }
    if(e.type==='closed')child.stdin.end()
  }
  assert.equal((await closed)[0],0)
  assert.ok(checkpoint)
  const order=events.filter(e=>e.type==='tool'&&e.status==='completed').map(e=>e.name)
  assert.equal(order[0],'read_file')
  const revised=order.findIndex(k=>['replace_text','write_file'].includes(k))
  assert.ok(revised>0 && order.lastIndexOf('read_file')>revised,'Missing post-edit read')
  assert.equal(await readFile(file,'utf8'),original.replace('subtotal + coupon','subtotal - coupon'))
  // Only the exact reviewed patch reaches the isolated Node verification.
  for(const args of [
    ['--permission','--allow-fs-read='+root,check],
    [...run,'--undo',checkpoint],
  ]){
    const validation=spawn(process.execPath,args,{env,windowsHide:true,stdio:['ignore','pipe','pipe']})
    const timeout=setTimeout(()=>validation.kill(),12000)
    try{
      validation.stderr.on('data',s=>process.stdout.write(s))
      assert.equal((await once(validation,'close'))[0],0)
    }finally{clearTimeout(timeout)}
  }
  assert.equal(await readFile(file,'utf8'),original)
  console.log('PASS reviewed local order fix, five held-out checks, process restart and undo')
}finally{
  clearTimeout(timer)
  if(child.exitCode===null){child.kill();await closed}
  await rm(root,{recursive:true,force:true,maxRetries:6})
}
