// Real GGUF, trusted fixtures and native check runners. In place of a human
// reviewer this test authorizes ONLY arithmetic in known return expressions.
// Never execute general model output on the host.
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {openUnified} from '../../src/agents/unified.mjs'
import {rollback} from '../../src/core/project.mjs'
import {projectCheckRun} from '../../src/tools/project-check.mjs'
import {bootModels,runtime} from './models.mjs'
import {js,py} from '../fixtures/repair-checks.mjs'

function review(spec,diff){
  if(!diff.includes(spec.source)||diff.includes(spec.test))return false
  const edits=diff.split('\n').filter(l=>l.startsWith('+')&&!l.startsWith('+++ ')).map(l=>l.slice(1))
  if(edits.length<1||edits.length>3)return false
  for(const edit of edits){
    const match=spec===js?/^  const (?:net|tax) = (.+)$/.exec(edit):/^    (?:available = |return )(.+)$/.exec(edit)
    if(!match)return false
    const value=match[1]
    if(value.length>170||/[*]{2}|\/\*|\*\/|[+\-]{2}/.test(value))return false
    const digits=spec===js?value.replace(/\b(?:taxable|discount|net|exempt|taxPercent|Math\.round|Math\.max)\b/g,'1'):
      value.replace(/\b(?:stock|reserved|incoming|pack|needed|target|max|min)\b/g,'1')
    if(!/^[0-9 ,()+*/-]+$/.test(digits))return false
  }
  return true
}
function extra(spec){
  if(spec===js){
    const rows=[]
    for(let i=0;i<71;i++){
      const base=7*i+11,qty=i%4+1,discount=(i*187)%881,shipping=(5*i)%17,rate=i%20
      const net=Math.max(0,base*qty-discount)
      const tax=Math.floor((net*rate+50)/100)
      const expected=net+tax+2*i+shipping
      rows.push('assert.equal(total([item('+base+','+qty+'),item('+i+',2,false)],'+
        [discount,shipping,rate].join(',')+'),'+expected+')')
    }
    return spec.tests+"test('unseen',()=>{\n"+rows.join('\n')+'\n})\n'
  }
  const rows=[]
  for(let i=0;i<83;i++){
    const stock=(7*i)%17,reserved=(5*i)%15,incoming=i%13,target=(3*i)%31,pack=i%6+1
    const n=Math.ceil(Math.max(0,target-stock+reserved-incoming)/pack)*pack
    rows.push('        self.assertEqual(reorder('+[stock,reserved,incoming,target,pack].join(',')+'),'+n+')')
  }
  return spec.tests+'    def test_other_orders(self):\n'+rows.join('\n')+'\n'
}
const root=await mkdtemp(join(tmpdir(),'ascend-hw-check-'))
const directory=join(root,'data'),workspace=join(root,'fixtures')
const cores=[]
let failed=0
try{
  for(const dir of ['tests','src'])await mkdir(join(workspace,dir),{recursive:true})
  const pool=await bootModels(root,'project-check',cores,[process.argv[2]])
  for(const lang of ['zh','en'])for(const spec of [js,py]){
    const {source,test,code,tests}=spec
    const put=(file,value)=>writeFile(join(workspace,file),value)
    const get=file=>readFile(join(workspace,file),'utf8')
    await put(source,code)
    await put(test,tests)
    const question=spec[lang]
    const started=performance.now()
    const events=[]
    let approvals=0
    const client=openUnified({runtime,workspace,directory,question,history:[],policy:'auto',width:1,budget:4,
      access:'ask',projectChecks:true,pool,offline:false,localOnly:true,servers:[],extensions:[],
      autoMemory:false,useMemory:false,notify:e=>events.push(e),
      ask:async r=>{
        approvals++
        assert.ok(r.projectCheck)
        if(approvals===1)return r.title.includes(test.split('/').at(-1))
        assert.ok(approvals<=4)
        const permitted=review(spec,r.detail)
        console.log(permitted?'Reviewed arithmetic':'No approval for proposed change',r.detail.split('\n').filter(l=>l.startsWith('+')&&!l.startsWith('+++')).join('\n').slice(0,760))
        return permitted
      }})
    try{
      const result=await client.run(question)
      const ms=Math.round(performance.now()-started)
      const receipts=events.filter(e=>e.checks)
      assert.equal(result.status,'completed',events.filter(e=>e.delta).at(-1)?.delta)
      assert.ok(result.privateReport)
      assert.ok(approvals>=2&&approvals<=4)
      assert.equal(receipts.length,approvals)
      assert.equal(receipts[0].stage,'before')
      for(const r of receipts.slice(1))assert.equal(r.stage,'saved')
      assert.equal(receipts.at(-1).exit,0)
      const changes=events.filter(e=>e.type==='agent:change')
      assert.equal(changes.length,1)
      assert.equal(changes[0].change.path,source)
      assert.notEqual(await get(source),code)
      assert.equal(await get(test),tests)
      await put(test,extra(spec))
      const more=projectCheckRun({runtime,workspace,notify:()=>{},access:'ask',policy:'auto',
        ask:async r=>r.projectCheck,question:spec.command})
      try{assert.equal((await more.run()).status,'completed','Unseen inputs failed')}
      finally{await more.close()}
      await put(test,tests)
      await rollback(join(directory,'studio'),workspace,changes[0].change.id)
      assert.equal(await get(source),code)
      const calls=events.filter(e=>e.type==='agent:request').length
      assert.ok(calls>0&&calls<=3)
      console.log('PASS',lang,source,receipts.map(e=>e.checks),spec===js?71:83,'extra checks',calls,'model calls',ms,'ms, disk retest and undo')
    }catch(e){
      failed++
      console.log('FAILED',lang,source,e.message.slice(0,508),events.filter(e=>e.checks).map(e=>e.checks),events.filter(e=>e.type==='agent:request').length,'calls')
    }finally{await client.close()}
  }
  assert.equal(failed,0)
}finally{
  await Promise.allSettled(cores.map(c=>c.close()))
  await rm(root,{recursive:true,force:true,maxRetries:5})
}
