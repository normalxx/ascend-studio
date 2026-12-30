import {estimate} from '../core/context.mjs'

const truncated=Symbol('discarded text proposal')

// A worker can suggest text only for its own disjoint subset. Each sees
// the same immutable snapshot. No worker has a write tool or test authority.
export async function proposals(o,live,input,system,first,rotation) {
  const {primary,flow,publish,signal}=o
  const room=m=>estimate(input)+estimate(system)+512<=m.context-m.max
  const lanes=[primary]
  // A retry has to reconcile all files. Give it to one of the local editors
  // that already received this snapshot. Do not add a provider on a retry.
  if(!first && rotation?.length){
    const i=rotation.findIndex(room)
    if(i>=0){
      lanes[0]=rotation.splice(i,1)[0]
      rotation.push(lanes[0])
    }
  }
  if(!room(lanes[0]))throw Error(/\p{Script=Han}/u.test(o.question)?
    '源码超出模型可用上下文，请减少所选文件。':'The source set exceeds the model window. Select fewer files.')
  if(first&&o.parallel){
    for(const m of o.lanes){
      if(lanes.length>=Math.min(o.width,live.size,3,o.remaining()))break
      if(m.local&&!m.account&&room(m)&&!lanes.some(owner=>o.identity(owner)===o.identity(m)))lanes.push(m)
    }
  }
  if(first && rotation)rotation.push(...lanes.slice(1),primary)
  const paths=[...live.keys()]
  const assignments=lanes.map((model,i)=>{
    const targets=paths.filter((_,j)=>j%lanes.length===i)
    const task={id:'repair-'+(flow.tasks.length+i+1),role:'code',title:targets.join(', '),
      model:model.model,status:'running',deps:[],started:Date.now(),
      attempts:[{model:model.model,provider:model.id,start:Date.now()}]}
    return {model,targets,task}
  })
  flow.tasks.push(...assignments.map(a=>a.task))
  flow.phase='working'
  flow.peak=Math.max(flow.peak,assignments.length)
  publish()
  const replies=await Promise.allSettled(assignments.map(async({model,targets,task})=>{
    const restriction=lanes.length===1?'':'\nYou are one of several editors. Other files are REFERENCE ONLY. Your entire answer can only modify '+JSON.stringify(targets)+'. Return an empty PATCH block if those files need no change.'
    try{
      const answer=await o.generate(model,system+restriction,input+restriction,task)
      signal.throwIfAborted()
      task.status='completed'
      return answer
    }catch(e){
      if(rotation && model.builtin && model.autoContinue!==false && !signal.aborted &&
         e.code==='TEXT_OUTPUT_LIMIT'){
        task.status='partial'
        task.attempts[0].error=/\p{Script=Han}/u.test(o.question)?
          '补丁输出触顶，已整批丢弃。':'Patch output limit reached. Entire batch discarded.'
        return truncated
      }
      task.status=signal.aborted?'interrupted':'failed'
      throw e
    }finally{
      task.finished=Date.now()
      task.attempts[0].end=task.finished
      publish()
    }
  }))
  signal.throwIfAborted()
  const rejected=replies.find(r=>r.status==='rejected')
  if(rejected)throw rejected.reason
  if(replies.some(row=>row.value===truncated))return undefined
  flow.phase='merging'
  publish()
  try{
    const batch=[]
    for(const [i,{value}] of replies.entries()){
      batch.push(...parseProposal(value,assignments[i].targets))
    }
    return batch
  }catch{
    return null
  }
}

// One short line per change. Require the framing, exact file set and
// complete line numbers. Never salvage a fenced or partial response.
export function parseProposal(value,targets) {
  if(typeof value!=='string'||Buffer.byteLength(value)>32768)throw Error('Invalid patch.')
  const rows=value.trim().split(/\r?\n/)
  if(rows.shift()!=='PATCH'||rows.pop()!=='END'||rows.length>12)throw Error('Incomplete patch.')
  return rows.map(line=>{
    const match=/^([^|\s]+)\|([1-9]\d{0,5})\|(.*)$/u.exec(line)
    if(!match||!targets.includes(match[1]))throw Error('Invalid patch target.')
    return [match[1],Number(match[2]),match[3]]
  })
}
