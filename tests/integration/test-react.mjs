import {strict as assert} from 'node:assert'
import {mkdtemp,readFile,readdir,mkdir,rm,writeFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {compileComponent,component} from '../../src/core/react-compiler.mjs'
import {buildReact} from '../../src/agents/react-project.mjs'
import {rollback} from '../../src/core/project.mjs'

const root=await mkdtemp(join(tmpdir(),'studio-react-check-'))
const directory=join(root,'state')
const workspace=join(root,'project')
const runtime=resolve('runtime')
const source=[
  "import { useState } from 'react'",
  'export default function App(){',
  '  const [x, setX]=useState(3)',
  '  return <button onClick={()=>setX(n=>n+1)}>{x}</button>',
  '}',
].join('\n')+'\n'
const ts=async text=>compileComponent(runtime,text)
const toolset=JSON.parse(await readFile(join(runtime,'web-tools/package.json'),'utf8'))
const signal=new AbortController().signal
try{
  await mkdir(workspace)
  await mkdir(directory)
  await assert.rejects(ts('X'.repeat(65537)),/64 KiB/)
  await assert.rejects(ts(source+'\0'),/64 KiB/)
  await assert.rejects(ts(source.replace('n=>n+1',"'1'")),/TS2345/)
  await assert.rejects(ts(source.replace('default ','')),/main.tsx.*TS/)
  await assert.rejects(ts(source.replace("'react'","'node:fs'")),/React imports/)
  await assert.rejects(ts(source+"\nvoid import('./evil.js')"),/runtime/)
  await assert.rejects(ts('// @ts-ignore\n'+source),/override/)
  await assert.rejects(ts('declare global { interface Window {secret:string} }\n'+source),/modules/)
  const interrupt=new AbortController()
  const compiling=compileComponent(runtime,source,interrupt.signal)
  interrupt.abort(Error('cancel check'))
  await assert.rejects(compiling,/cancel check/)
  const result=await ts(source+'\nconst label="</ScRiPt><script>no()</script>"')
  assert.equal(result.version,toolset.dependencies.typescript)
  assert.equal(result.html.match(/<\/script>/gi).length,1)
  assert.ok(result.html.includes('StudioPreview.render'))
  console.log('PASS type checking, entry point, no external modules or overrides, escaping and cancellation')

  let saves=[],calls=0,previews=0,approvals=0
  function options(extra={}){
    return {
      question:'Build a React project. Click "3" expect "4"',goal:'Write a counter',
      flow:{tasks:[],warnings:[],peak:0},workspace,runtime,directory,signal,
      pool:[{account:true,model:'account',local:true},{model:'cloud',local:false},
        {model:'local',local:true,id:'model'}],
      access:'ask',remaining:()=>6,publish:()=>{},
      notify:event=>{if(event.type==='agent:change')saves.push(event.change)},
      generate:async m=>{calls++;assert.equal(m.id,'model');return source},
      ask:async q=>{approvals++;assert.match(q.detail,/App\.tsx/);return true},
      testPreview:async (html,{plan,requireChange})=>{
        previews++
        assert.ok(requireChange)
        assert.equal(plan.length,1)
        assert.equal(plan[0].expect,'4')
        return {ok:true,checks:['click'],trace:[{action:'3',changed:true}]}
      },
      ...extra,
    }
  }
  const create=extra=>buildReact(options(extra),'create')
  await assert.rejects(create({access:'read'}),/disabled/)
  await assert.rejects(create({restricted:true}),/disabled/)
  await assert.rejects(create({pool:[{local:false}]}),/local model/)
  await assert.rejects(create({offline:true}),/local model/)
  await writeFile(join(workspace,'occupied.ts'),'code')
  await assert.rejects(create(),/empty workspace/)
  assert.equal(calls,0)
  await rm(join(workspace,'occupied.ts'))
  await assert.rejects(create({testPreview:async()=>{
    previews++
    return {ok:false,checks:[],trace:[],error:'No visible change'}
  }}),/No files saved/)
  assert.equal(previews,1)
  assert.equal(approvals,0)
  assert.deepEqual(await readdir(workspace),[])
  await assert.rejects(create({ask:async()=>false}),/拒绝/)
  await assert.rejects(create({ask:async()=>{
    await writeFile(join(workspace,'new.txt'),'keep me')
    return true
  }}),/empty workspace/)
  assert.equal(saves.length,0)
  assert.deepEqual(await readdir(workspace),['new.txt'])
  assert.equal(await readFile(join(workspace,'new.txt'),'utf8'),'keep me')
  await rm(join(workspace,'new.txt'))
  const fresh=await create()
  assert.equal(fresh.status,'completed')
  assert.equal(approvals,1)
  assert.equal(saves.length,6)
  const file=join(workspace,component)
  assert.equal(await readFile(file,'utf8'),source)
  const repair=extra=>buildReact(options(extra),'repair')
  const ok=await repair({generate:()=>assert.fail('no repair needed')})
  assert.equal(ok.status,'completed')
  assert.equal(approvals,1)
  await writeFile(file,source.replace('n=>n+1',"'1'"))
  await assert.rejects(repair({ask:async()=>{
    await writeFile(file,'// concurrent edit')
    return true
  }}),/运行期间/)
  assert.equal(await readFile(file,'utf8'),'// concurrent edit')
  assert.equal(saves.length,6)
  await writeFile(file,source)
  for(const change of saves.reverse())
    await rollback(join(directory,'studio'),workspace,change.id)
  assert.deepEqual(await readdir(join(workspace,'src')),[])
  assert.deepEqual(await readdir(workspace),['src'])
  await assert.rejects(create({ask:async()=>false}),/拒绝/)
  await writeFile(file,'// keep me')
  await assert.rejects(create(),/empty workspace/)
  assert.equal(await readFile(file,'utf8'),'// keep me')
  console.log('PASS local-only routing, failed attempts, one approval, concurrent edits, no-op and rollback')
}finally{
  await rm(root,{recursive:true,force:true,maxRetries:5})
}
