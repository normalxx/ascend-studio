// Real local agent, disposable project, only a single reviewed edit is allowed.
import {mkdir,mkdtemp,readFile,writeFile,rm} from 'node:fs/promises'
import {spawnSync} from 'node:child_process'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'
import {openUnified} from '../../src/agents/unified.mjs'
import {rollback} from '../../src/core/project.mjs'
import {bootModels,runtime} from './models.mjs'

const file=process.argv[2]
if(!file)throw Error('Pass a local tool-capable GGUF path')
const root=await mkdtemp(join(tmpdir(),'ascend-navigate-'))
const directory=join(root,'data'),workspace=join(root,'project')
const target='src/zone-11/parcel.mjs'
const before='// Integer amounts in cents. Shipping is never discounted.\n'+
  'export function payableAfterCredit(subtotal, credit, shipping) {\n'+
  '  return Math.max(0, subtotal + shipping - credit)\n}\n'
const initial=()=>readFile(join(workspace,target),'utf8')
function verify(){
  const result=spawnSync(process.execPath,['--permission','--allow-fs-read='+join(workspace,target),
    '--input-type=module','-e',
    "import {payableAfterCredit as pay} from './"+target+"';"+
    "import assert from 'node:assert/strict';"+
    "for (const [a,b,c,total] of [[100,200,25,25],[0,50,13,13],[1,0,0,1],[100,20,7,87],[100,100,4,4],[0,0,0,0]])assert.equal(pay(a,b,c),total)"],
    {cwd:workspace,encoding:'utf8',timeout:6000,env:{SystemRoot:process.env.SystemRoot}})
  if(result.status==null)throw result.error
  return result.status
}
const cores=[],calls=[],changes=[]
let client,approved=0
try{
  await mkdir(workspace)
  await writeFile(join(workspace,'.gitignore'),'snapshots/\n')
  await mkdir(join(workspace,'snapshots'))
  await writeFile(join(workspace,'snapshots/ignored.mjs'),before)
  for(let d=0;d<12;d++){
    const dir=join(workspace,'src','zone-'+String(d).padStart(2,'0'))
    await mkdir(dir,{recursive:true})
    await Promise.all(Array.from({length:100},(_,n)=>writeFile(join(dir,'item-'+n+'.mjs'),
      'export function getRate'+d+'_'+n+'(units) { return 3 * units }\n')))
  }
  await writeFile(join(workspace,target),before)
  assert.equal(verify(),1)
  const question='修复订单计费函数 payableAfterCredit 的错误。先在项目里用 search_text 按符号找定义，再读源码，只修改该函数。整单抵扣只能抵扣商品金额，余额最低为零，最后加运费。不要修改文件的其他部分。'
  const pool=await bootModels(root,'project-review',cores,[file])
  const start=performance.now()
  client=openUnified({runtime,directory,workspace,pool,question,localOnly:true,policy:'build',
    width:1,budget:10,servers:[],notify:e=>{
      if(e.type==='agent:change')changes.push(e.change)
      if(e.type==='agent:tool' && e.status!=='running'){
        calls.push(e)
        console.log(e.name,e.status,e.args?.slice(0,140),e.message?.slice(0,200))
      }
    },ask:r=>{
      if(r.title!=='修改 '+target || approved)return false
      assert.ok(r.detail.includes('subtotal'))
      approved++
      return true
    }})
  const output=await client.run(question)
  assert.equal(output.status,'completed')
  const done=calls.filter(c=>c.status==='completed').map(c=>c.name)
  assert.ok(done.includes('search_text') && done.indexOf('read_file')>done.indexOf('search_text'))
  assert.equal(approved,1)
  assert.equal(changes.length,1)
  assert.equal(changes[0].path,target)
  assert.ok((await initial()).startsWith(before.split('  return')[0]))
  assert.equal(await readFile(join(workspace,'snapshots/ignored.mjs'),'utf8'),before)
  assert.equal(verify(),0)
  await rollback(join(directory,'studio'),workspace,changes[0].id)
  assert.equal(await initial(),before)
  console.log('PASS 1,201 files, 1 ignored duplicate, 6 held-out checks, undo',Math.round(performance.now()-start),'ms')
} finally {
  await client?.close()
  await Promise.all(cores.map(c=>c.close()))
  await rm(root,{recursive:true,force:true,maxRetries:4})
}
