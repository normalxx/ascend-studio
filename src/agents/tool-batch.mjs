// Call identifiers are local to a provider response. Keep them for the
// wire protocol, independent of the timeline key used for this whole turn.
export function prepareCalls(calls,offset) {
  if (offset+calls.length>48) return false
  const occupied=new Set()
  for (const {id} of calls) {
    if (id==null || id==='') continue
    if (typeof id!=='string' || !id.trim() || occupied.has(id)) return false
    occupied.add(id)
  }
  let counter=offset
  for (const call of calls) {
    if (call.id) continue
    do { call.id='tool_'+(++counter) } while (occupied.has(call.id))
  }
  return true
}

// Only wrap the approval of a proposed operation. Declining discovery,
// changing a server's catalog or cancelling a request have different meanings.
export function toolReview(ask,signal,index,total) {
  let declined=false
  return {
    get declined(){return declined},
    async ask(request) {
      signal.throwIfAborted()
      const answer=await ask({...request,batch:{index,total}})
      signal.throwIfAborted()
      if (!answer && !request.invalidate?.aborted) declined=true
      return answer
    },
  }
}

export function interruptTools(message,now=Date.now()) {
  for (const tool of message.tools??[]) {
    if (tool.status!=='running') continue
    tool.status='interrupted'
    if (Number.isFinite(now) && Number.isFinite(tool.started)) tool.duration=Math.max(0,now-tool.started)
  }
}
