import {maskSecrets} from '../core/privacy.mjs'
import {estimate} from '../core/context.mjs'

const phases={plan:'拆解任务',worker:'协作分析',final:'生成回答',verify:'验证项目',
  develop:'编写与修复',review:'独立复核',page:'生成与测试页面',memory:'提取记忆'}
const switched=()=>Object.assign(Error('余下任务已切至本机。'),{code:'LOCAL_ONLY'})

export function historyFor(history,privateAllowed) {
  return history.map((row,i)=>{
    // A protected response must also exclude its paired question from a
    // shared summary, including the flat text used by account clients.
    const other=history[i+(row.role==='user'?1:-1)]
    const blocked = entry=>entry?.localOnly || (!privateAllowed && entry?.privateContext)
    return blocked(row) || blocked(other) ? {...row,localOnly:true} : row
  })
}

export function transferScope(body,meta={}) {
  const wire=typeof body==='string'?body:JSON.stringify(body)
  const tags=['当前请求']
  if (meta.instructions) tags.push('会话约束')
  if (meta.history) tags.push('对话参考')
  if (meta.memory) tags.push('共享记忆')
  if (meta.derived) tags.push('协作产出')
  if (['develop','page','review','verify'].includes(meta.phase)) tags.push('项目材料')
  if (body.tools?.length || body.functions?.length) tags.push('工具定义')
  if (/"(?:role|type)"\s*:\s*"(?:tool|function_call_output|tool_result)"|"functionResponse"\s*:/.test(wire))
    tags.push('工具结果')
  // The preview never includes HTTP headers or CLI environment variables.
  // Known credentials in the actual payload are blocked, not merely hidden.
  if (/\b(?:gh[pousr]_|github_pat_|sk-(?:proj-)?|xox[baprs]-)[A-Za-z0-9_-]{14,}|\bBearer +[A-Za-z0-9_./+=-]{14,}|-----BEGIN (?:\w+ )?PRIVATE KEY-----/i.test(wire))
    throw Object.assign(Error('待发送内容含疑似密钥，已拦截。请移除敏感内容或使用本机模型。'),{code:'SENSITIVE'})
  const preview=maskSecrets(typeof body==='string' ? body : JSON.stringify(body,null,2))
  return {tags,preview,bytes:Buffer.byteLength(wire),tokens:estimate(wire),large:preview.length>16000}
}

// A gate lives for one task only. The request is checked after wire-format
// conversion, immediately before dispatch. Concurrent requests queue approvals
// and recheck revocation before starting any network or client process.
export function transferGate({ask,pool,signal,flow,publish,localOnly=false,access}) {
  const grants=new Map(), denied=new Set(), stop=new AbortController()
  const canLocal=pool.some(m=>m.local && !m.account)
  let pending=Promise.resolve(), locked=localOnly
  const serialize=fn=>{
    const next=pending.then(fn)
    pending=next.catch(()=>{})
    return next
  }
  const check=(m,requestSignal)=>{
    signal.throwIfAborted()
    requestSignal?.throwIfAborted()
    if (m.local) return
    if (locked) throw switched()
    if (denied.has(m.id)) throw Object.assign(Error('本任务已拒绝此服务。'),{code:'DECLINED'})
  }
  const useLocal=()=>{
    if (locked) return
    if (!canLocal) throw Error("No local model available")
    locked=true
    stop.abort(switched())
    grants.clear()
    flow.location='local'
    flow.warnings.push('余下步骤只用本机模型。已经发送的内容无法撤回。')
    publish()
  }
  const choices=canLocal?[{id:'step',label:'此步改本机'},{id:'local',label:'余下全在本机'}]:[]
  const record=(m,phase,scope,status)=>{
    ;(flow.transfers??=[]).push({phase,model:m.model,service:m.service??m.model,
      tags:scope.tags,bytes:scope.bytes,status,at:Date.now()})
    publish()
  }
  const before=(m,meta,body,requestSignal)=>serialize(async()=>{
    check(m,requestSignal)
    if (m.local) return
    const data=transferScope(body,meta)
    const name=m.service || m.model
    const key=JSON.stringify([m.id,name,m.model,m.protocol,m.endpoint,meta.phase,data.tags])
    const reuse=access!=='ask' && !m.account && !meta.revised && !data.large && !data.tags.includes('工具结果')
      && !['develop','page','memory','review','verify'].includes(meta.phase)
    const covered=reuse && grants.get(key)>=data.bytes
    if (!covered) {
      const revisions=(meta.optional ?? []).map(key=>({
        id:'omit-'+key,label:{history:'移除历史',memory:'移除共享记忆',drafts:'移除协作草稿'}[key]
      }))
      const answer=await ask({
        transfer:true,title:(m.account?'使用客户端 · ':'发送至 ')+name,
        detail:[(phases[meta.phase]??meta.phase)+' · '+m.model,data.tags.join('、'),
          data.bytes+' B · 约 '+data.tokens+' 输入 tokens · 费用以服务商为准',
          m.account?'客户端使用自己的账户与配置。只请求文本回复，Studio 无法控制客户端自身的联网行为。':
            '不包含连接密钥。授权仅限本次任务、当前服务、模型、用途和数据类别。',
          reuse?'同范围授权只覆盖不大于本次的请求。':'本次需要单独确认。',
          revisions.length?'移除后重新预览，确认前不会发送此请求。':'',
          meta.revised?'已重建请求，请检查新的发送内容。':''].filter(Boolean).join('\n'),
        preview:data.preview,reviewed:!!meta.revised,
        choices:[...(reuse?[{id:'task',label:'本任务同范围'}]:[]),...choices,...revisions]})
      check(m,requestSignal)
      if (answer?.choice?.startsWith('omit-')) {
        if (!revisions.some(r=>r.id===answer.choice)) throw Error('无效的审批选项。')
        throw Object.assign(Error('正在更新预览。'),{code:'REVISE',key:answer.choice.slice(5)})
      }
      if (answer?.choice==='local') useLocal()
      if (!answer || ['step','local'].includes(answer.choice)) {
        if (!answer) denied.add(m.id)
        record(m,meta.phase,data,answer?'local':'declined')
        throw Object.assign(Error(answer?'此步改用本机模型。':'用户拒绝本次外发。'),
          {code:answer?'USE_LOCAL':'DECLINED'})
      }
      if (answer.choice==='task' && reuse) grants.set(key,data.bytes)
    }
    check(m,requestSignal)
    record(m,meta.phase,data,covered?'reused':'approved')
  })
  const recover=(m,phase,error)=>serialize(async()=>{
    signal.throwIfAborted()
    if (!canLocal || m.local) return false
    if (locked || ['USE_LOCAL','LOCAL_ONLY'].includes(error.code)) return true
    if (denied.has(m.id) || error.code==='DECLINED') return false
    const answer=await ask({transfer:true,title:'远程步骤未完成 · '+m.model,
      detail:(phases[phase]??phase)+'\n'+maskSecrets(error.message).slice(0,350)+
        '\n仅重试尚未执行工具、尚未输出的步骤。已发送的请求可能计费。',
      confirm:'此步改本机',choices:[{id:'local',label:'余下全在本机'}]})
    signal.throwIfAborted()
    if (answer?.choice==='local') useLocal()
    return locked || Boolean(answer)
  })
  return {before,check,recover,useLocal,canSwitch:()=>canLocal&&!locked&&pool.some(m=>!m.local),signal:stop.signal,local:()=>locked,
    available:m=>m.local || (!locked && !denied.has(m.id))}
}
