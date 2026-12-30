// Opt-in Windows release acceptance. Import only installed modules and workers.
// Use --fault on a disposable, idle installation. This holds read handles
// without sharing after a real probe. It never edits installed binaries.
// Comma-separated targets (e.g. cuda,vulkan) test chained fallback.
import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import {createHash} from 'node:crypto'
import {createReadStream} from 'node:fs'
import {mkdtemp,readFile,realpath,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {isAbsolute,join,relative,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {parseArgs} from 'node:util'
import {once} from 'node:events'

assert.equal(process.platform,'win32')
const {values:o}=parseArgs({options:{
  install:{type:'string'},model:{type:'string'},expect:{type:'string'},
  fault:{type:'string'},backup:{type:'string'},tools:{type:'boolean'},verify:{type:'boolean'},
  context:{type:'string',default:'4096'},'expect-profile':{type:'string'}
}})
if(!o.install || !(o.verify || (o.model && o.expect)))throw Error(
  'Pass --install DIR and --verify and/or --model FILE --expect BACKEND')
const folder=await realpath(o.install)
const runtime=join(folder,'resources/runtime')
const json=async p=>JSON.parse(await readFile(join(folder,p),'utf8'))
const pkg=await json('resources/app/package.json')
assert.equal(pkg.name,'ascend-studio')
assert.equal(await realpath(process.execPath),await realpath(join(runtime,'node/node.exe')))
if(o.verify){
  const manifest=await json('resources/backend-manifest.json')
  assert.equal(manifest.format,1)
  assert.equal(manifest.version,pkg.version)
  assert.equal(manifest.target,'win32-x64')
  assert.deepEqual(manifest.backends,['cuda','hip','vulkan','opencl','cpu'])
  assert.ok(manifest.sha256['Ascend Studio.exe'])
  for(const name of manifest.backends)
    assert.ok(manifest.sha256['resources/runtime/ascend/'+name+'/ascend-graph.exe'])
  for(const [name,hash] of Object.entries(manifest.sha256)){
    const file=await realpath(resolve(folder,name))
    const rel=relative(folder,file)
    assert.ok(rel && !rel.startsWith('..') && !isAbsolute(rel))
    const digest=createHash('sha256')
    for await(const block of createReadStream(file))digest.update(block)
    assert.equal(digest.digest('hex'),hash,name)
  }
  console.log(JSON.stringify({verified:Object.keys(manifest.sha256).length,version:pkg.version}))
}
if(!o.model)process.exit(0)
const load=name=>import(pathToFileURL(join(folder,'resources/app/src/models',name+'.mjs')))
const {AscendCore}=await load('engine')
const {readModelProfile}=await load('gguf')
const {createGateway}=await load('gateway')
const power=join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe')
const flags=['-NoProfile','-NonInteractive','-Command']
const locks={
  pack:['cuda/qwen4/ascend-qwen4.exe'],
  cuda:['cuda/ascend-graph.exe','cuda/ascend-server.exe'],
  hip:['hip/ascend-graph-gfx1151.exe','hip/ascend-graph.exe'],
  companion:['hip/ascend-graph-gfx1151.exe'],
  vulkan:['vulkan/ascend-graph.exe','vulkan/ascend-server.exe'],
  opencl:['opencl/ascend-graph.exe']
}
locks.gpu=[...locks.cuda,...locks.hip,...locks.vulkan,...locks.opencl]
let lease
async function failAfterProbe(){
  if(!o.fault || lease)return
  const targets=o.fault.split(',')
  assert.ok(targets.every(key=>Object.hasOwn(locks,key)))
  const binaries=new Set(targets.flatMap(key=>locks[key]))
  const paths=[...binaries].map(name=>join(runtime,'ascend',name))
  lease=spawn(power,[...flags,
    "$ErrorActionPreference='Stop';$files=@();try{foreach($p in ($env:QA_LOCKS|ConvertFrom-Json))"+
    "{$files+=[IO.File]::Open($p,'Open','Read','None')};[Console]::WriteLine('locked');"+
    "[void][Console]::ReadLine()}finally{foreach($f in $files){$f.Dispose()}}"],
    {env:{...process.env,QA_LOCKS:JSON.stringify(paths)},windowsHide:true,stdio:['pipe','pipe','inherit']})
  const signal=AbortSignal.timeout(30000)
  const ready=await Promise.race([once(lease.stdout,'data',{signal}),once(lease,'exit',{signal})])
  assert.equal(String(ready[0]).trim(),'locked')
}
function runtimeModules(pid,backend) {
  assert.ok(Number.isInteger(pid) && pid>0)
  if(!['cuda','hip'].includes(backend))return []
  const pattern=backend==='cuda'?'^(cudart64|cublas)':'^(amdhip64|rocblas|hipblas|libhipblaslt)'
  const raw=execFileSync(power,[...flags,
    '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);'+
    '(Get-Process -Id '+pid+").Modules | Where-Object {$_.ModuleName -match '"+pattern+"'} | "+
    'ForEach-Object {$_.FileName}'],{encoding:'utf8',windowsHide:true,timeout:30000})
  const libs=raw.split(/\r?\n/).filter(Boolean).map(file=>relative(join(runtime,'ascend',backend),file))
  assert.ok(libs.length && libs.every(lib=>!lib.startsWith('..') && !isAbsolute(lib)),
    'Missing or external inference runtime')
  return libs.map(path=>path.split(/[\\/]/).at(-1))
}
const profile=await readModelProfile(resolve(o.model))
if(o.backup){
  assert.equal(o.fault,'pack')
  assert.equal(profile.family,'qwen4-dflash2')
  const main=await readModelProfile(resolve(o.backup))
  assert.equal(main.family,'qwen4')
  profile.ggufFallback={path:main.path,label:main.label}
}
const state=await mkdtemp(join(tmpdir(),'ascend-install-check-'))
const events=[]
const core=new AscendCore(runtime,state,e=>events.push(e))
const devices=core.devices.bind(core)
core.devices=async()=>{
  const all=await devices()
  console.log(JSON.stringify({devices:all.filter(d=>d.names.length).map(d=>[d.backend,
    d.adapters?.map(a=>[a.name,a.description,Math.floor(a.free/2**20),Math.floor(a.total/2**20),a.hipProfile])])}))
  await failAfterProbe()
  return all
}
let gateway
try{
  const start=performance.now()
  if(o.fault==='pack')await failAfterProbe()
  const active=await core.start(profile,'auto',Number(o.context))
  const {backend,device,executionPath,context,tuning,selection,pid}=active
  console.log(JSON.stringify({version:pkg.version,arch:active.profile.architecture,family:active.profile.family,
    size:active.profile.size,shards:active.profile.shards,backend,device,executionPath,context,selection,
    layers:tuning?.layers,direct:active.directGGUF,preflight:tuning?.preflight,profile:tuning?.hipProfile,
    draft:tuning?.drafter,kv:tuning?.kv,loadMs:Math.round(performance.now()-start),
    attempts:events.filter(e=>e.type==='engine:loading').map(e=>e.backend)}))
  assert.equal(backend,o.expect)
  assert.equal(selection.mode,'auto')
  assert.equal(selection.requestedContext,Number(o.context))
  assert.ok(context>=2048 && context<=selection.requestedContext)
  assert.equal(selection.fallback,!!o.fault)
  if(o.backup){
    assert.ok(selection.fromPack)
    assert.equal(active.profile.family,'qwen4')
    assert.equal(active.profile.path,profile.ggufFallback.path)
  }
  assert.equal(tuning?.hipProfile,o['expect-profile'])
  if(executionPath.startsWith('ascend-graph-')){
    assert.ok(backend==='cpu'?tuning.layers===0:tuning.layers>0)
    if(backend!=='cpu'&&!tuning.hipProfile)assert.equal(tuning.preflight,true)
  }
  console.log(JSON.stringify({runtimeModules:runtimeModules(pid,backend)}))
  gateway=await createGateway(active,'installed-acceptance',e=>events.push(e))
  const request=async (messages,tools)=>{
    const res=await fetch(gateway.url+'/chat/completions',{method:'POST',signal:AbortSignal.timeout(180000),
      headers:{'content-type':'application/json'},body:JSON.stringify({model:'ascend-local',messages,
        temperature:0,max_tokens:256,tools})})
    assert.equal(res.status,200)
    const {choices,usage,timings}=await res.json()
    assert.ok(usage.prompt_tokens>0 && usage.completion_tokens>0)
    const {finish_reason:finish,message}=choices[0]
    console.log(JSON.stringify({finish,input:usage.prompt_tokens,output:usage.completion_tokens,
      cached:usage.prompt_tokens_details?.cached_tokens,decode:timings?.predicted_per_second,
      answer:message.content?.trim().slice(0,180),tool:message.tool_calls?.[0]?.function}))
    return choices[0]
  }
  const first=await request([{role:'user',content:'What is 31+48? Give the number only.'}])
  assert.equal(first.finish_reason,'stop')
  assert.match(first.message.content,/\b79\b/)
  if(o.tools){
    const prompt={role:'user',content:'Use get_stock to look up the quantity of item BK42. Call the tool now. No other text.'}
    const stock=new Map([['BK42',137],['PK03',26]])
    const reply=await request([prompt],[{type:'function',function:{
      name:'get_stock',description:'Find warehouse inventory by item',
      parameters:{type:'object',properties:{item:{type:'string'}},required:['item'],additionalProperties:false}}}])
    assert.equal(reply.finish_reason,'tool_calls')
    assert.equal(reply.message.tool_calls.length,1)
    const [call]=reply.message.tool_calls
    assert.equal(call.function.name,'get_stock')
    const args=JSON.parse(call.function.arguments)
    assert.deepEqual(args,{item:'BK42'})
    const record={item:args.item,count:stock.get(args.item)}
    const follow=await request([{role:'user',content:'How many BK42 items are there? Reply with the count.'},
      reply.message,{role:'tool',tool_call_id:call.id,content:JSON.stringify(record)}])
    assert.equal(follow.finish_reason,'stop')
    assert.match(follow.message.content,/\b137\b/)
  }
} finally {
  if(lease && lease.exitCode==null){
    lease.stdin.end('\n')
    await once(lease,'exit',{signal:AbortSignal.timeout(10000)}).catch(()=>lease.kill())
  }
  await gateway?.close()
  await core.close()
  assert.ok(!core.active && !core.packed && !core.process)
  await rm(state,{recursive:true,force:true})
}
console.log('PASS installed automatic inference, local gateway and unload')
