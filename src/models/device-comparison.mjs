import {createHash} from 'node:crypto'
import {mkdir,stat} from 'node:fs/promises'
import {join} from 'node:path'
import {GraphWorker} from './graph-worker.mjs'
import {graphContext,graphPath,graphOptions,planLayers,planLookahead} from '../platform/graph.mjs'

// Fixed local work. Never benchmark with a real request, session ID, account,
// workspace file or persistent prompt cache.
const amounts=[27,81,19,45,62,37,53,90,16,48,24,75,86,11,38,94]
const question='Extract the amounts in the original order. Return only a compact JSON array of integers, no Markdown.\n'+
  amounts.map((n,i)=>'Order '+(31+i)+' -> amount '+n).join('\n')
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const valid=(profile,context)=>profile.family==='auto'&&!profile.experts&&!profile.draft&&
  !!profile.identity && Number.isSafeInteger(context)&&context>=2048&&context<=Math.min(profile.limit||131072,131072)

async function fingerprint(runtime,profile,context,backend,adapter) {
  if(graphContext(profile,adapter,context,backend)!==context)throw Error('capacity')
  const layers=planLayers(profile,adapter,context,backend)
  const depth=planLookahead(profile,adapter,context,backend,layers,process.env.ASCEND_GRAPH_LOOKAHEAD)
  const {size,mtimeMs}=await stat(graphPath(runtime,backend))
  return digest(['devices-v1',profile.identity,context,backend,adapter.name,adapter.description,
    adapter.total,layers,depth,size,mtimeMs,process.env.ASCEND_GRAPH_SAMPLING,
    process.env.ASCEND_GRAPH_THREADS,process.env.ASCEND_GRAPH_POOL])
}

// Preserve automatic fallback. A recommendation never pins the loading path,
// and cannot select a missing or unprobed device.
export async function preferMeasured(candidates,record,runtime,profile,context) {
  if(!record?.key || !valid(profile,context))return candidates
  const device=candidates.find(d=>d.backend===record.backend)
  const adapter=device?.adapters?.find(d=>d.name===record.device)
  if(!adapter)return candidates
  try {
    if(await fingerprint(runtime,profile,context,device.backend,adapter)!==record.key)return candidates
  } catch {return candidates}
  return [{...device,adapters:[adapter,...device.adapters.filter(a=>a!==adapter)]},
    ...candidates.filter(d=>d!==device)]
}

async function measure(worker,signal){
  const prompt=worker.prompt({messages:[{role:'user',content:question}]})
  const start=performance.now()
  const {text,finish_reason,timings:t}=await worker.generate(
    {prompt,temperature:0,max:144,allowLookup:false},{signal})
  const wall=performance.now()-start
  let answer
  try{answer=JSON.parse(text)}catch{}
  if(finish_reason!=='stop'||JSON.stringify(answer)!==JSON.stringify(amounts)||
     !Number.isSafeInteger(t.prompt_n)||t.prompt_n<=0||!Number.isSafeInteger(t.predicted_n)||
     t.predicted_n<=0 || t.cache_n!==0 || t.lookup_offered>0 || !(wall>0))return null
  return {hash:digest([text,t.prompt_n,t.predicted_n]),wall,input:t.prompt_n,output:t.predicted_n}
}

export async function compareDevices({profile,context,runtime,state,devices,signal,report=()=>{},
  createWorker=(...args)=>new GraphWorker(...args)}) {
  if(!valid(profile,context))throw Error('仅支持未加载的稠密 GGUF 主模型。')
  signal.throwIfAborted()
  // A slow experimental plugin must never join an automatic calibration.
  const jobs=devices.filter(d=>d.backend!=='openvino').flatMap(d=>(d.adapters??[]).map(adapter=>({backend:d.backend,adapter})))
  if(jobs.length<2)throw Error('至少需要两个可用的本地推理设备。')
  const dir=join(state,'logs')
  await mkdir(dir,{recursive:true})
  const rows=[]
  const groups=new Map()
  for(const {backend,adapter} of jobs){
    signal.throwIfAborted()
    const row={backend,device:adapter.name,status:'failed'}
    rows.push(row)
    report({backend,device:adapter.name,index:rows.length,total:jobs.length})
    let worker
    const deadline=AbortSignal.any([signal,AbortSignal.timeout(240000)])
    const interrupt=()=>{worker?.close().catch(()=>{})}
    try {
      const key=await fingerprint(runtime,profile,context,backend,adapter)
      deadline.throwIfAborted()
      const file=graphPath(runtime,backend)
      worker=createWorker(file,graphOptions(file,backend,adapter),join(dir,'compare-'+backend+'-'+Date.now()+'.log'))
      deadline.addEventListener('abort',interrupt,{once:true})
      const start=performance.now()
      const ready=await worker.start(profile,context,backend,adapter)
      row.loadMs=Math.round(performance.now()-start)
      row.layers=ready.layers
      await worker.generate({prompt:worker.prompt({messages:[{role:'user',content:'Answer with one word. Ready?'}]}),
        temperature:0,max:8,allowLookup:false},{signal:deadline})
      const first=await measure(worker,deadline)
      const second=first&&await measure(worker,deadline)
      deadline.throwIfAborted()
      if(!second || first.hash!==second.hash){row.status='invalid';continue}
      if(!groups.has(first.hash))groups.set(first.hash,[])
      groups.get(first.hash).push(row)
      const elapsed=(first.wall+second.wall)/2
      Object.assign(row,{status:'ok',key,input:first.input,output:first.output,
        ms:Math.round(elapsed),rate:Math.round(10000*first.output/elapsed)/10})
    } catch(error) {
      signal.throwIfAborted()
      if(deadline.aborted)row.status='timeout'
      else if(error.message==='capacity')row.status='capacity'
    } finally {
      deadline.removeEventListener('abort',interrupt)
      await worker?.close()
    }
  }
  signal.throwIfAborted()
  // Do not let one anomalous first adapter veto a consistent pair.
  // Equal conflicting groups are inconclusive. Within 3%, keep the
  // preferred device order to avoid selecting a winner on timing noise.
  const sets=[...groups.values()].sort((a,b)=>b.length-a.length)
  const good=sets.length>1 && sets[0].length===sets[1].length ? [] : sets[0]??[]
  for(const row of rows)if(row.status==='ok'&&!good.includes(row))row.status='different'
  const fastest=Math.min(...good.map(r=>r.ms))
  const winner=good.length>=2 ? good.find(r=>fastest>=r.ms*0.97) : null
  return {context,rows:rows.map(({key,...row})=>row),
    choice:winner&&{backend:winner.backend,device:winner.device,key:winner.key,context}}
}
