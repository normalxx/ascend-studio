import { randomUUID } from 'node:crypto'
import { filePrompt, messageText } from '../core/file-references.mjs'

// The queue belongs to one session. Only an active turn can arm auto-dispatch.
export function editQueue(session, {action, key, text, turn, files}, active) {
  const rows = session.queue ??= []
  const index = rows.findIndex(row=>row.id===key)
  const live = active?.session === session && !active.cancelled
  const attachments = action==='edit' ? rows[index]?.files : files
  const prompt = (action==='add' || action==='edit') && typeof text==='string' &&
    text.length<=200000 && filePrompt(text,attachments)
  if (action==='add') {
    if (!live || active.message.id!==turn) throw Error('本轮已结束，草稿已保留。')
    if (!prompt || rows.length>=12 || rows.reduce((n,r)=>n+messageText(r).length,0)+prompt.length>200000)
      throw Error('队列已满，请缩短内容或稍后再试。')
    if (!rows.length) session.queuePaused=false
    rows.push({id:randomUUID(),text:text.trim(),...(files?.length && {files})})
  } else if (action==='pause') session.queuePaused=true
  else if (action==='resume') {
    if (!rows.length || (active && !live) || session.archived || session.provider==='disconnected')
      throw Error('请先选择可用模型并等待当前任务结束。')
    session.queuePaused=false
  } else {
    if (index<0) throw Error('这条消息已不在队列中。')
    if (action==='remove') rows.splice(index,1)
    else if (action==='edit' && prompt) {
      if (rows.reduce((n,r,i)=>n+(i===index?0:messageText(r).length),prompt.length)>200000)
        throw Error('队列已满，请缩短内容或稍后再试。')
      rows[index].text=text.trim()
    } else if (action==='move' && index>0)
      rows.splice(index-1,0,...rows.splice(index,1))
    else throw Error('无法修改这条消息。')
  }
  if (!rows.length) session.queuePaused=true
}

export function canDispatch(session, owner, quitting) {
  return !quitting && !owner && !session.archived && !session.queuePaused &&
    session.queue?.length>0 && session.provider!=='disconnected'
}
