// Run identical alternating tasks in both orders. Compare only valid
// responses with matching work. An optional six-log replay lets reviewers
// audit a completed run without a GPU.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'

const fixture=fileURLToPath(new URL('./exchanges.mjs',import.meta.url))
const modes=['baseline','auto','host','host','auto','baseline']
const [arg,...files]=process.argv.slice(2)
const replay=arg==='--logs'
assert.ok(arg&&(replay?files.length===modes.length:files.length===0),'Expected a GGUF path or --logs with six outputs')
const groups=new Map()
let signature,backend
for(const [i,mode] of modes.entries()){
  const env={...process.env,ASCEND_GRAPH_PREFIX_MIB:mode==='baseline'?'0':'256',
    ASCEND_GRAPH_CHECKPOINT:mode==='auto'?'auto':'host'}
  if(mode!=='auto'){
    delete env.ASCEND_REQUIRE_DEVICE_STATE
    delete env.ASCEND_REQUIRE_REWIND
  }
  const raw=replay?readFileSync(files[i],'utf8'):
    execFileSync(process.execPath,[fixture,arg],{env,encoding:'utf8',windowsHide:true,timeout:1200000})
  const passed=raw.match(/^PASS (\w+ [\w.]+) streamed /m)?.[1]
  assert.ok(passed,'Invalid or incomplete run')
  backend??=passed
  assert.equal(passed,backend)
  const rows=raw.split(/\r?\n/).filter(l=>l.startsWith('sample ')).map(l=>JSON.parse(l.slice(7)))
  assert.equal(rows.length,20)
  assert.equal(rows[0].kind,'warm')
  assert.equal(rows.filter(r=>r.kind==='resume').length,5)
  assert.equal(rows.filter(r=>r.kind==='revision').length,3)
  for(const r of rows){
    assert.ok(Number.isFinite(r.elapsed)&&r.elapsed>=r.first&&r.first>0)
    assert.ok([r.input,r.output].every(n=>Number.isSafeInteger(n)&&n>0))
    assert.match(r.hash,/^[a-f0-9]{64}$/)
    if(mode!=='auto')assert.ok(!r.rewind&&!r.checkpoint&&!r.device)
    if(r.kind==='resume')assert.equal(r.bank,mode==='baseline'?0:r.input-1)
  }
  const fingerprint=rows.map(({task,kind,input,output,hash})=>[task,kind,input,output,hash])
  signature??=fingerprint
  assert.deepEqual(fingerprint,signature,'Outputs or token counts differ. Keep these results unranked.')
  if(!groups.has(mode))groups.set(mode,[])
  groups.get(mode).push(rows.slice(1))
  if(!replay)console.log('sample set',i,mode,raw.trim())
}
const median=a=>{
  a.sort((a,b)=>a-b)
  return (a[Math.floor(a.length/2)]+a[Math.floor((a.length-1)/2)])/2
}
for(const [mode,sets] of groups){
  const samples=sets.flat()
  const first=kind=>median(samples.filter(r=>r.kind===kind).map(r=>r.first))
  const total=sets.map(a=>a.reduce((ms,r)=>ms+r.elapsed,0)/1000)
  console.log(JSON.stringify({backend,mode,total,meanSeconds:median(total),
    firstMs:Object.fromEntries(['cold','repeat','resume','follow','revision'].map(kind=>[kind,first(kind)])),
    deviceHits:samples.filter(r=>r.device>0).length,rewinds:samples.filter(r=>r.rewind>0).length}))
}
console.log('PASS 120 matched responses including six warmups')
