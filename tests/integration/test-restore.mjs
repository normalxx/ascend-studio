import assert from 'node:assert/strict'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdir,mkdtemp,readFile,writeFile,rm,stat} from 'node:fs/promises'
import {applyChange,exclusiveEdits,rollback,readCheckpoint} from '../../src/core/project.mjs'
import {previewUndo,restoreSelection} from '../../src/core/restore.mjs'
import {publishChanges} from '../../src/agents/collaboration/integration.mjs'

const runtime=resolve('runtime')
const root=await mkdtemp(join(tmpdir(),'studio-history-'))
const workspace=join(root,'work'),directory=join(root,'studio')
await mkdir(workspace)
const signal=AbortSignal.timeout(50000),changes=[]
const session={workspace,messages:[{id:'turn',changes}]}
let saves=0
const ctx={runtime,session,directory,async save(){saves++}}
const options={workspace,runtime,directory,signal,access:'full'}
const put=(p,s)=>writeFile(join(workspace,p),s)
const get=p=>readFile(join(workspace,p),'utf8')
const exists=p=>stat(join(workspace,p)).then(()=>true,()=>false)
const selection=(preview,pick=()=>true)=>preview.files.map(file=>({id:file.id,
  indices:file.parts.filter(p=>!p.blocked&&pick(file,p)).map(p=>p.index)})).filter(r=>r.indices.length)
const make=async(path,before,after)=>{
  if(before!=null)await put(path,before)
  const c=await applyChange(options,path,after)
  changes.push(c)
  return {messageId:'turn',changeId:c.id}
}
async function review(q,pick) {
  const view=await previewUndo(ctx,q)
  return {view,confirm:{...q,proof:view.proof,selection:selection(view,pick)}}
}
const save=payload=>restoreSelection(ctx,payload)
async function checkDenied(query){
  const n=saves
  await assert.rejects(save(query))
  assert.equal(saves,n)
}
const base='\uFEFFalpha\r\nold one\r\nmiddle\r\ncontext\r\nold two\r\nend\r\nlast'
const Studio=base.replace('old one','new one').replace('old two','new two')
try{
  const f='test.txt',g='empty.md',created='generated.js'
  const q=await make(f,base,Studio)
  const {view,confirm}=await review(q,(_,p)=>p.index===1)
  assert.equal(view.files[0].parts.length,2)
  assert.match(view.files[0].parts[0].patch,/\+old one/)
  assert.ok(!JSON.stringify(view).includes('context'))
  for(const selection of [[],[{}],[{id:q.changeId,indices:[-1]}],[{id:q.changeId,indices:[0,0]}],
    [...confirm.selection,...confirm.selection],[{id:q.changeId,indices:['0']}],[{id:'unknown',indices:[0]}]]){
    await checkDenied({...confirm,selection})
  }
  await checkDenied({...confirm,proof:'stale'})
  await checkDenied({...confirm,messageId:'missing'})
  await checkDenied({...confirm,group:true})
  await exclusiveEdits(workspace,()=>checkDenied(confirm))
  assert.equal(await get(f),Studio)
  await save(confirm)
  assert.equal(await get(f),Studio.replace('new two','old two'))
  assert.equal(changes[0].undone,false)
  assert.deepEqual(changes[0].restored,[1])
  await checkDenied(confirm)
  const restarted={...ctx,session:JSON.parse(JSON.stringify(session))}
  const again=await previewUndo(restarted,q)
  assert.equal(again.files[0].parts.length,1)
  assert.equal(again.files[0].parts[0].index,0)
  await save((await review(q)).confirm)
  assert.equal(await get(f),base)
  assert.equal(changes[0].undone,true)
  await assert.rejects(previewUndo(ctx,q))

  const c=await make(g,null,'')
  const original=await review(c)
  await put(g,'new text')
  assert.ok((await review(c)).view.files[0].parts[0].blocked)
  await checkDenied(original.confirm)
  assert.equal(await get(g),'new text')
  await put(g,'')
  await save(original.confirm)
  assert.ok(!await exists(g))

  // A newer edit in a different area survives, even after an insertion
  // shifts both changes. A modification on the same line blocks that part.
  const r=await make('work.mjs',base,Studio)
  const live='intro\n'+Studio.replace('new two','user edit')
  await put('work.mjs',live)
  const preview=await review(r)
  const file=preview.view.files[0]
  assert.deepEqual(file.parts.map(p=>p.blocked),[false,true])
  assert.match(file.external,/user edit/)
  await checkDenied({...preview.confirm,selection:[{id:r.changeId,indices:[1]}]})
  await save(preview.confirm)
  assert.equal(await get('work.mjs'),live.replace('new one','old one'))
  assert.ok((await review(r)).view.files[0].parts[0].blocked)
  await put('work.mjs',Studio.replace('new one','old one'))
  await save((await review(r)).confirm)
  assert.equal(await get('work.mjs'),base)

  // Multi-line insert, deletion and a subsequent edit to a distant line.
  const path='mixed.txt'
  const x='first\nremove\nnext\nmiddle\nhere\nlast\ntrail\n'
  const y=x.replace('remove\n','').replace('here\n','here\nextra\nmore\n')
  const v=await make(path,x,y)
  await put(path,y+'user-added\n')
  const one=await review(v,(_,p)=>p.index===0)
  assert.deepEqual(one.view.files[0].parts.map(p=>p.blocked),[false,false])
  await save(one.confirm)
  assert.equal(await get(path),y.replace('first\n','first\nremove\n')+'user-added\n')
  await save((await review(v)).confirm)
  assert.equal(await get(path),x+'user-added\n')

  const secret=await make('sample.md','old\n','password=example-value-here\n')
  assert.ok(!JSON.stringify((await review(secret)).view).includes('example-value-here'))
  const more=await make('sample.md',await get('sample.md'),'added\n')
  await assert.rejects(previewUndo(ctx,secret))
  await save((await review(more)).confirm)
  await save((await review(secret)).confirm)

  const batch=new Map([['orders.mjs','original\n'],['invoice.mjs','old\n']])
  for(const [p,s] of batch)await put(p,s)
  const next=new Map([['orders.mjs','changed\n'],[created,'created\n'],['invoice.mjs','new\n']])
  const refresh=async()=>new Map(await Promise.all([...batch].map(async([p])=>[p,await get(p)])))
  await publishChanges({...options,directory:root,ask:async()=>true,notify:e=>changes.push(e.change)},batch,next,refresh)
  const group={messageId:'turn',changeId:changes.at(-1).id,group:true}
  const groupView=await review(group)
  assert.equal(groupView.view.files.length,3)
  assert.ok(changes.slice(-3).every(c=>!c.undone&&c.batch&&c.batch===changes.at(-1).batch))
  await put('invoice.mjs','user invoice\n')
  await checkDenied(groupView.confirm)
  assert.equal(await get('orders.mjs'),'changed\n')
  assert.equal(await get(created),'created\n')
  assert.equal(await get('invoice.mjs'),'user invoice\n')
  await put('invoice.mjs','new\n')
  // OS errors and persistence failures compensate the completed writes.
  await assert.rejects(restoreSelection({...ctx,save:async()=>{throw Error('disk full')}},groupView.confirm),/disk full/)
  for(const [p,s] of next)assert.equal(await get(p),s)
  assert.ok(changes.slice(-3).every(c=>!c.undone&&!c.restored))
  let visits=0
  await assert.rejects(restoreSelection({...ctx,active:()=>++visits<3},groupView.confirm))
  for(const [p,s] of next)assert.equal(await get(p),s)
  await save(groupView.confirm)
  assert.deepEqual(await refresh(),batch)
  assert.ok(!await exists(created))
  assert.ok(changes.slice(-3).every(c=>c.undone))
  await checkDenied(groupView.confirm)
  await assert.rejects(readCheckpoint(directory,workspace,'../record'))
  await assert.rejects(rollback(directory,workspace,r.changeId))
  console.log('PASS selected hunks, live conflicts, group undo, stale approval, restart, compensation and write lease')
}finally{
  await rm(root,{recursive:true,force:true,maxRetries:5})
}
