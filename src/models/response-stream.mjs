import {isDeepStrictEqual} from 'node:util'
import {ProtocolError,uniqueJson} from './strict-json.mjs'
import {eventFrames,frameLimit} from './event-frames.mjs'
import {validArguments} from '../tools/arguments.mjs'

const invalid=()=>new ProtocolError('Responses 消息不完整或不一致，请检查服务。')
const rejected=()=>new ProtocolError('Responses 工具调用或参数不完整，本批次未执行。')
const id=v=>typeof v==='string'&&v.length<=256&&/^[^\s|\x00-\x1f\x7f]+$/.test(v)
const indexed=n=>Number.isSafeInteger(n)&&n>=0&&n<256
const kind=item=>item?.type==='function_call'
const supported=item=>kind(item)||item?.type==='message'||item?.type==='reasoning'
const complete=item=>item.status==null||item.status==='completed'
function argumentsOf(text){
  if(typeof text!=='string'||text.length>frameLimit)throw rejected()
  try{return uniqueJson(text)}catch{throw rejected()}
}

// The terminal aggregate must seal the same records seen on the wire. In
// particular, a second interrupted call cannot authorize the first one.
export function validatedResponse(response,body){
  const status=response?.status,output=response?.output
  if(response?.error||!['completed','incomplete'].includes(status)||
    !Array.isArray(output)||output.length>256)throw invalid()
  const tools=new Map(),ids=new Set(),calls=new Set()
  let size=0
  if(body.tool_choice!=='none')for(const tool of body.tools??[]){
    if(tool?.type!=='function')continue
    if(!id(tool.name)||tools.has(tool.name))throw rejected()
    tools.set(tool.name,tool)
  }
  for(const item of output){
    if(!supported(item))throw invalid()
    if(item.id!=null){
      if(!id(item.id)||ids.has(item.id))throw invalid()
      ids.add(item.id)
    }
    if(item.type==='message'&&(!Array.isArray(item.content)||item.content.some(p=>
        p?.type==='output_text'?typeof p.text!=='string':p?.type!=='refusal'||typeof p.refusal!=='string')))throw invalid()
    if(!kind(item))continue
    if(status!=='completed'||response.incomplete_details!=null||!complete(item)||
       !id(item.id)||!id(item.call_id)||calls.has(item.call_id)||item.namespace!=null||
       !id(item.name)||typeof item.arguments!=='string'||(size+=item.arguments.length)>frameLimit||
       (body.tool_choice?.type==='function'&&body.tool_choice.name!==item.name)||
       (body.tool_choice?.type==='allowed_tools'&&
        !body.tool_choice.tools?.some(t=>t.type==='function'&&t.name===item.name))||
       !validArguments(tools.get(item.name),argumentsOf(item.arguments)))throw rejected()
    calls.add(item.call_id)
    if(calls.size>48||calls.size>1&&body.parallel_tool_calls===false)throw rejected()
  }
  return response
}

// Some gateways deliver text only in item.done or the final aggregate.
// Fill only the suffix the SDK has not seen, never replay a delta twice.
const textEvent=/^response\.(output_text|refusal)\.(delta|done)$/
function partText(p){
  const text=p?.type==='output_text'?p.text:p?.type==='refusal'?p.refusal:null
  if(typeof text!=='string')throw invalid()
  return text
}
class Transcript {
  parts=[]
  size=0
  append(slot,type,delta){
    if(typeof delta!=='string'||!indexed(slot)||slot>this.parts.length||
      (this.size+=delta.length)>8*frameLimit)throw invalid()
    const part=this.parts[slot]??={type,value:''}
    if(part.type!==type||part.closed||slot!==this.parts.length-1)throw invalid()
    part.value+=delta
  }
  *seal(where,type,text){
    const i=where.content_index
    const part=this.parts[i]
    const seen=part?.value??''
    if(typeof text!=='string'||!text.startsWith(seen)||part&&type!==part.type)throw invalid()
    const delta=text.slice(seen.length)
    if(!part||delta)this.append(i,type,delta)
    this.parts[i].closed=true
    if(delta)yield {type:'response.'+type+'.delta',...where,delta}
  }
  *update(frame,row){
    if(row?.type!=='message'||row.done||frame.item_id!=null&&frame.item_id!==row.id)throw invalid()
    const {content_index=0,output_index}=frame
    const [,type,action]=textEvent.exec(frame.type)
    if(action==='delta')this.append(content_index,type,frame.delta)
    else yield* this.seal({output_index,content_index,item_id:row.id},type,
      frame[type==='refusal'?'refusal':'text'])
  }
  *complete(item,output_index){
    if(!Array.isArray(item.content)||item.content.length<this.parts.length||item.content.length>256)throw invalid()
    for(const [content_index,p] of item.content.entries()){
      yield* this.seal({output_index,content_index,item_id:item.id},p?.type,partText(p))
    }
  }
}

// No function name or argument bytes reach the provider SDK until all calls
// pass validation. Text can continue streaming while that decision is pending.
class Batch {
  constructor(){
    this.rows=new Map()
    this.ids=new Set()
    this.bytes=0
    this.calls=0
  }
  record(frame){
    const {type,output_index:index,item}=frame
    if(!indexed(index))throw invalid()
    const row=this.rows.get(index)
    if(type==='response.output_item.added'){
      if(row||!supported(item)||!id(item.id)||this.ids.has(item.id))throw invalid()
      this.ids.add(item.id)
      const data={id:item.id,type:item.type,done:false}
      if(item.type==='message')data.text=new Transcript()
      this.rows.set(index,data)
      if(!kind(item))return true
      if(++this.calls>48||!id(item.name)||!id(item.call_id)||item.namespace!=null||
         item.arguments!=null&&typeof item.arguments!=='string')throw rejected()
      data.name=item.name
      data.call=item.call_id
      data.args=item.arguments||''
      if((this.bytes+=data.args.length)>frameLimit)throw rejected()
      return false
    }
    if(!row||row.done)throw invalid()
    if(type==='response.output_item.done'){
      if(item?.id!==row.id||item.type!==row.type)throw invalid()
      row.done=true
      if(!kind(item))return true
      if(!complete(item)||item.name!==row.name||item.call_id!==row.call||
         item.namespace!=null||typeof item.arguments!=='string')throw rejected()
      this.confirm(row,item.arguments)
      return false
    }
    if(!kind(row)||frame.item_id!==row.id||row.sealed||
       frame.name!=null&&frame.name!==row.name)throw rejected()
    if(type==='response.function_call_arguments.delta'){
      if(typeof frame.delta!=='string'||(this.bytes+=frame.delta.length)>frameLimit)
        throw rejected()
      row.args+=frame.delta
    }else{
      this.confirm(row,frame.arguments)
      row.sealed=true
    }
    return false
  }
  confirm(row,args){
    if(!row.args){
      if(typeof args!=='string'||(this.bytes+=args.length)>frameLimit)throw rejected()
      row.args=args
    }else if(row.args!==args && !isDeepStrictEqual(argumentsOf(row.args),argumentsOf(args)))throw rejected()
  }
  finish(output){
    for(const [index,row] of this.rows){
      const item=output[index]
      if(row.id!==item?.id||row.type!==item.type)throw invalid()
      if(row.text&&row.done&&(
        row.text.parts.length!==item.content.length||
        item.content.some((p,i)=>p.type!==row.text.parts[i].type||partText(p)!==row.text.parts[i].value)
      ))throw invalid()
      if(kind(row)){
        if(!row.done||row.name!==item.name||row.call!==item.call_id)throw rejected()
        this.confirm(row,item.arguments)
      }
    }
    if(this.rows.size&&output.filter(kind).length!==this.calls)throw rejected()
  }
}

function* completedItem(item,index,added=false){
  const fields={output_index:index,item_id:item.id}
  if(!added){
    const initial=kind(item)?{...item,status:'in_progress',arguments:''}:
      item.type==='message'?{...item,status:'in_progress',content:[]} : item
    yield {type:'response.output_item.added',output_index:index,item:initial}
  }
  if(kind(item)){
    yield {type:'response.function_call_arguments.delta',...fields,delta:item.arguments}
    yield {type:'response.function_call_arguments.done',...fields,arguments:item.arguments,name:item.name}
  }else if(item.type==='message'&&!added){
    for(const [content_index,part] of (item.content??[]).entries()){
      const key=part.type==='refusal'?'refusal':'text'
      if(typeof part[key]!=='string')throw invalid()
      const position={...fields,content_index}
      yield {type:'response.content_part.added',...position,part:{...part,[key]:''}}
      yield {type:'response.'+part.type+'.delta',...position,delta:part[key]}
      yield {type:'response.'+part.type+'.done',...position,[key]:part[key]}
      yield {type:'response.content_part.done',...position,part}
    }
  }
  yield {type:'response.output_item.done',output_index:index,item}
}

function* tail(response,batch){
  for(const [index,item] of response.output.entries()){
    const row=batch?.rows.get(index)
    if(row?.text&&!row.done)yield* row.text.complete(item,index)
    if(kind(item)||!row?.done)yield* completedItem(item,index,!!row&&!kind(item))
  }
  yield {type:'response.'+response.status,response}
}

export function* jsonResponseFrames(response,body){
  validatedResponse(response,body)
  if(!body.stream){yield response;return}
  let sequence_number=0
  yield {type:'response.created',sequence_number:sequence_number++,response:{
    object:'response',status:'in_progress',id:response.id,model:response.model,
    created_at:response.created_at,output:[],
  }}
  for(const value of tail(response))yield {...value,sequence_number:sequence_number++}
}

export async function* responseFrames(up,body,progress){
  const batch=new Batch()
  let current,created=false,last=-1,sequence_number=0
  for await(const {value:f,event,done} of eventFrames(up,invalid)){
    if(done)break
    const {type,response}=f
    if(f.error||typeof type!=='string'||!type.startsWith('response.')||
       event&&event!=='message'&&event!==type)throw invalid()
    if(f.sequence_number!=null){
      if(!Number.isSafeInteger(f.sequence_number)||f.sequence_number<=last)throw invalid()
      last=f.sequence_number
    }
    if(response?.id!=null){
      if(!id(response.id)||current&&current!==response.id)throw invalid()
      current=response.id
    }
    if(type==='response.completed'||type==='response.incomplete'){
      if(response?.status!==type.slice(9))throw invalid()
      validatedResponse(response,body)
      batch.finish(response.output)
      progress()
      if(body.stream){
        for(const frame of tail(response,batch))yield {...frame,sequence_number:sequence_number++}
      }else yield response
      return
    }
    if(response?.error||response?.output?.length)throw invalid()
    if(type==='response.created'){
      if(created||batch.rows.size)throw invalid()
      created=true
    }else if(type==='response.output_item.added'||type==='response.output_item.done'||
      type==='response.function_call_arguments.delta'||type==='response.function_call_arguments.done'){
      const send=batch.record(f)
      if(!send){progress();continue}
      if(type==='response.output_item.done'&&f.item.type==='message'){
        for(const part of batch.rows.get(f.output_index).text.complete(f.item,f.output_index))
          if(body.stream)yield {...part,sequence_number:sequence_number++}
      }
    }else if(textEvent.test(type)){
      const row=batch.rows.get(f.output_index)
      if(!row?.text)throw invalid()
      for(const frame of row.text.update(f,row))
        if(body.stream)yield {...frame,sequence_number:sequence_number++}
      if(f.delta)progress()
    }else if(type==='response.failed'||type==='response.cancelled'||type.includes('_call')||f.item)throw invalid()
    else if(f.delta)progress()
    if(body.stream)yield {...f,sequence_number:sequence_number++}
  }
  throw batch.calls?rejected():invalid()
}
