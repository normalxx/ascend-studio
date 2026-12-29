import {ProtocolError,uniqueJson} from './strict-json.mjs'

export const frameLimit=4*1024*1024

// Decode before looking for separators. A CRLF or a UTF-8 sequence may
// cross arbitrary network chunks. Comments and heartbeat lines carry no
// progress. Refuse ambiguous or truncated JSON before calling an SDK.
export async function* eventFrames(response,bad) {
  if(!response.body)throw bad()
  const decoder=new TextDecoder('utf-8',{fatal:true})
  let pending='',name='',data='',cr=false
  const decode=bytes=>{
    try{return bytes?decoder.decode(bytes,{stream:true}):decoder.decode()}
    catch{throw bad()}
  }
  const line=raw=>{
    if(raw===''){
      const body=data.trim(),event=name
      data=name=''
      if(!body)return
      if(body==='[DONE]')return {done:true}
      let value
      try{value=uniqueJson(body)}catch{throw bad()}
      if(!value||typeof value!=='object'||Array.isArray(value))throw bad()
      return {value,event,size:body.length}
    }
    if(raw.startsWith('data:')){
      data+=raw.slice(raw[5]===' '?6:5)+'\n'
      if(data.length>frameLimit)throw bad()
    }else if(raw.startsWith('event:')){
      const type=raw.slice(6).trim()
      if(type.length>128||name&&type!==name)throw bad()
      name=type
    }
  }
  for await(const bytes of response.body){
    let part=decode(bytes)
    if(!part)continue
    if(cr&&part[0]==='\n')part=part.slice(1)
    cr=part.endsWith('\r')
    const lines=part.split(/\r\n?|\n/)
    lines[0]=pending+lines[0]
    pending=lines.pop()
    if(pending.length>frameLimit)throw bad()
    for(const raw of lines){
      if(raw.length>frameLimit)throw bad()
      const frame=line(raw)
      if(frame)yield frame
    }
  }
  pending+=decode()
  if(pending.startsWith('data:'))line(pending)
  else if(pending.trim()&&!pending.startsWith(':'))throw bad()
  const frame=line('')
  if(frame)yield frame
}
