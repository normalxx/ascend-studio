// Non-CI, two real GGUFs. Only the test-owned workspace is approved for changes.
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {spawnSync} from 'node:child_process'
import assert from 'node:assert/strict'
import {openUnified} from '../../src/agents/unified.mjs'
import {bootModels,runtime} from './models.mjs'

const files=process.argv.slice(2)
if (files.length!==2) throw Error('Pass two different local chat GGUF paths')
const source={
  'billing.mjs':'export function net(lines,discount,shipping) { return 0 }\n',
  'warehouse.mjs':'export function allocate(stock,items) { return stock }\n',
}
const suite=`import test from 'node:test'
import assert from 'node:assert/strict'
`
const checks={
  'billing.test.mjs':suite+`import {net} from './billing.mjs'
test('refunds and order level adjustments',()=>assert.equal(net([{price:5500,qty:6,returned:1}],200,400),27700))
test('free items and capped discounts',()=>assert.equal(net([{price:0,qty:3}],700,432),432))
test('invalid return',()=>assert.throws(()=>net([{price:1,qty:1,returned:2}],0,0),RangeError))
test('whole cents',()=>assert.throws(()=>net([{price:0.5,qty:2}],0,0),RangeError))
`,
  'warehouse.test.mjs':suite+`import {allocate} from './warehouse.mjs'
test('independent snapshot',()=>{
  const base=Object.freeze({a:7,b:2})
  const next=allocate(base,[{sku:'a',qty:3},{sku:'a',qty:4}])
  assert.deepEqual(next,{a:0,b:2})
  assert.notEqual(next,base)
})
test('insufficient aggregate amount',()=>assert.throws(()=>allocate({a:2},[{sku:'a',qty:1},{sku:'a',qty:2}]),RangeError))
test('unknown product',()=>assert.throws(()=>allocate({},[{sku:'test',qty:1}]),RangeError))
test('invalid quantity',()=>assert.throws(()=>allocate({a:3},[{sku:'a',qty:0}]),RangeError))
`,
  'acceptance/checkout.test.mjs':suite+`import {allocate} from '../warehouse.mjs'
import {net} from '../billing.mjs'
test('split shipment and return',()=>{
  const order=[{sku:'x',price:845,qty:3,returned:1},{sku:'y',price:250,qty:2},{sku:'x',price:900,qty:2}]
  const initial=Object.freeze({x:6,y:4,z:7})
  assert.deepEqual(allocate(initial,order),{x:1,y:2,z:7})
  assert.equal(net(order,249,19),3760)
})
test('a failed allocation changes nothing',()=>{
  const stock={x:4}
  assert.throws(()=>allocate(stock,[{sku:'x',qty:2},{sku:'y',qty:1}]),RangeError)
  assert.deepEqual(stock,{x:4})
})
test('negative fee and fractional repeat',()=>{
  assert.throws(()=>net([],0,-2),RangeError)
  assert.throws(()=>allocate({a:3},[{sku:'a',qty:1.5}]),RangeError)
})
test('empty shipment, paid delivery',()=>{
  const base={a:5}
  assert.notEqual(allocate(base,[]),base)
  assert.equal(net([],0,100),100)
})
`,
}
const q=`并行开发订单系统，分别修复计费和库存模块，自动拆解任务，合并后运行测试。只改两个现有模块，各自保持 ESM 命名导出，函数之间无依赖。
计费函数 net(lines,discount,shipping) 按整数分算钱，先累加各行的 price 乘以 qty 减退货数 returned 后的数量，再扣整单优惠，最低为零，最后加运费。省略 returned 等于 0。数量必须是正整数，金额、运费、折扣和退货数必须是非负整数，退货不能超过本行数量，非法抛 RangeError。
库存函数 allocate(stock,items) 按每行 sku 扣减 qty，忽略其他字段。返回包含所有商品的新普通对象，不改变输入。重复商品累计扣减，未知商品、非正整数数量、库存不足抛 RangeError。`
const root=await mkdtemp(join(tmpdir(),'ascend-order-'))
const workspace=join(root,'project')
const cores=[]
let client,flow,approvals=0
const read=file=>readFile(join(workspace,file),'utf8')
function verify() {
  const result=spawnSync(process.execPath,['--permission','--allow-fs-read='+workspace,
    '--test','--test-isolation=none','--test-reporter=tap',...Object.keys(checks)],{
    cwd:workspace,timeout:45000,encoding:'utf8',env:{SystemRoot:process.env.SystemRoot}})
  return {code:result.status,pass:Number(result.stdout.match(/# pass (\d+)/)?.[1]??0)}
}
try {
  await mkdir(join(workspace,'acceptance'),{recursive:true})
  for (const [path,code] of Object.entries({...source,...checks})) await writeFile(join(workspace,path),code)
  const initial=verify()
  assert.equal(initial.code,1)
  console.log('Baseline',initial)
  const pool=await bootModels(root,'order-project',cores,files)
  client=openUnified({runtime,directory:join(root,'data'),workspace,pool,policy:'build',question:q,
    localOnly:true,width:2,budget:14,servers:[],
    notify:e=>{
      if(e.type==='agent:flow') flow=e.flow
      if(e.type==='agent:delta') console.log(e.delta)
    },
    ask:async r=>{
      for (const [path,code] of Object.entries(source)) assert.equal(await read(path),code)
      assert.deepEqual(flow.tasks.map(t=>t.path).sort(),Object.keys(source))
      if (approvals===0) {
        assert.equal(r.title,'允许隔离开发与自动验证')
        assert.ok(r.detail.includes(workspace))
      } else {
        assert.equal(approvals,1)
        assert.equal(r.title,'验证通过 · 合并 2 份文件')
        for(const name of Object.keys(source)) assert.ok(r.detail.includes(name))
        assert.equal(flow.verified,12)
      }
      approvals++
      return true
    },
  })
  const result=await client.run(q)
  assert.equal(result.status,'completed')
  assert.equal(approvals,2)
  assert.equal(flow.plan,'model')
  assert.equal(flow.peak,2)
  assert.equal(new Set(flow.tasks.flatMap(t=>t.attempts.map(a=>a.model))).size,2)
  for (const [name,content] of Object.entries(checks)) assert.equal(await read(name),content)
  for (const [name,content] of Object.entries(source)) assert.notEqual(await read(name),content)
  assert.deepEqual((await readdir(workspace)).sort(),['acceptance',...Object.keys(source),
    'billing.test.mjs','warehouse.test.mjs'].sort())
  assert.deepEqual(verify(),{code:0,pass:12})
  console.log('PASS automatic plan, two local models, separate edits, gated merge, 12 tests including 4 held out')
} finally {
  if(flow) console.log(JSON.stringify({plan:flow.plan,phase:flow.phase,peak:flow.peak,
    work:flow.tasks.map(t=>[t.path,t.goal,t.attempts?.map(a=>[a.model,a.error?.slice(0,300)])]),
    checks:flow.checks?.map(t=>[t.name,t.ok,t.count])}))
  await client?.close()
  await Promise.all(cores.map(c=>c.close()))
  await rm(root,{recursive:true,force:true,maxRetries:4})
}
