import {eventFrames,frameLimit} from './event-frames.mjs'
import {ProtocolError,uniqueJson} from './strict-json.mjs'
import {validArguments} from '../tools/arguments.mjs'

const bad=()=>new ProtocolError('模型响应缺少结束事件或格式错误。')
const reject=()=>new ProtocolError('本批工具参数或结束状态无效，未交给工具执行。')
const object=v=>!!v&&typeof v==='object'&&!Array.isArray(v)
const safeId=v=>typeof v==='string'&&v.length>0&&v.length<=256&&!/[\s\x00-\x1f\x7f]/.test(v)
class Check {
  count=0
  size=0
  ids=new Set()
  tools=new Map()
  constructor(protocol,body){
    this.anthropic=protocol==='anthropic'
    const mode=this.anthropic?body.tool_choice:body.toolConfig?.functionCallingConfig
    this.single=this.anthropic&&mode?.disable_parallel_tool_use===true
    if(this.anthropic?mode?.type==='none':mode?.mode==='NONE')return
    const allowed=this.anthropic?(mode?.type==='tool'?[mode.name]:null):mode?.allowedFunctionNames
    const definitions=this.anthropic?body.tools??[]:
      (body.tools??[]).flatMap(t=>t.functionDeclarations??[])
    for(const t of definitions){
      if(!t?.name||allowed&&!allowed.includes(t.name))continue
      if(this.tools.has(t.name))throw reject()
      this.tools.set(t.name,{name:t.name,parameters:this.anthropic?t.input_schema:t.parametersJsonSchema??t.parameters})
    }
  }
  call({name,id},args){
    if(++this.count>48||this.single&&this.count>1||!safeId(name)||
      !object(args)||!validArguments(this.tools.get(name),args))throw reject()
    if(id!=null||this.anthropic){
      if(!safeId(id)||this.ids.has(id))throw reject()
      this.ids.add(id)
    }
    if((this.size+=JSON.stringify(args).length)>frameLimit)throw reject()
  }
}

// A provider SDK may parse and publish the first tool before it receives
// the rest of the batch. Hold everything after the first tool until the
// protocol's terminal event, preserving text, signature and usage order.
class Tail {
  frames=[]
  bytes=0
  append(value,size){
    if((this.bytes+=size)>2*frameLimit||this.frames.length>=16384)throw reject()
    this.frames.push(value)
  }
}

const tool=block=>block?.type==='tool_use'
function* startBlock(block,index){
  const text=block.type==='text'?block.text:''
  const start=text?{...block,text:''}:block
  yield {type:'content_block_start',index,content_block:start}
  if(text)yield {type:'content_block_delta',index,delta:{type:'text_delta',text}}
}
function* blockFrames(block,index){
  if(!tool(block)){
    yield* startBlock(block,index)
  }else{
    yield {type:'content_block_start',index,content_block:{...block,input:{}}}
    yield {type:'content_block_delta',index,delta:{type:'input_json_delta',partial_json:JSON.stringify(block.input)}}
  }
  yield {type:'content_block_stop',index}
}
function* fromMessage(message){
  yield {type:'message_start',message:{...message,content:[],stop_reason:null,stop_sequence:null}}
  for(const [index,block] of message.content.entries())yield* blockFrames(block,index)
  yield {type:'message_delta',delta:{stop_reason:message.stop_reason,stop_sequence:message.stop_sequence??null},
    usage:{output_tokens:message.usage?.output_tokens??0}}
  yield {type:'message_stop'}
}
function checkBlock(block){
  if(!['text','thinking','redacted_thinking','tool_use'].includes(block?.type))throw bad()
  if(block.type==='text'&&typeof block.text!=='string')throw bad()
  if(tool(block)&&!object(block.input))throw reject()
}
function checkStop(check,reason){
  if(!reason)throw bad()
  if(check.count?reason!=='tool_use':reason==='tool_use')throw reject()
}
export function* messageJson(message,body){
  if(message?.type!=='message'||message.error||!Array.isArray(message.content)||message.content.length>256)throw bad()
  const check=new Check('anthropic',body)
  for(const block of message.content){
    checkBlock(block)
    if(tool(block))check.call(block,block.input)
  }
  checkStop(check,message.stop_reason)
  if(body.stream)yield* fromMessage(message)
  else yield message
}

export async function* messageFrames(up,body,progress){
  const check=new Check('anthropic',body),tail=new Tail()
  let started=false,block,index=-1,args,holding=false,reason
  for await(const {value:f,event,done,size} of eventFrames(up,bad)){
    if(done)break
    if(event&&event!=='message'&&event!==f.type||f.error)throw bad()
    if(f.type==='ping')continue
    if(f.type==='message_start'){
      if(started||f.message?.type!=='message'||f.message.content?.length)throw bad()
      started=true
    }else if(!started)throw bad()
    else if(f.type==='content_block_start'){
      if(block||reason||f.index!==++index||index>=256)throw bad()
      block=f.content_block
      checkBlock(block)
      if(tool(block)){
        holding=true
        args=undefined
      }
      progress()
    }else if(f.type==='content_block_delta'){
      if(!block||f.index!==index||!object(f.delta))throw bad()
      if(tool(block)){
        const value=f.delta.partial_json
        if(f.delta.type!=='input_json_delta'||typeof value!=='string'||Object.keys(block.input).length)throw reject()
        args=(args??'')+value
        if(args.length>frameLimit)throw reject()
      }else if(f.delta.type==='input_json_delta')throw reject()
      else if(block.type==='text'&&(f.delta.type!=='text_delta'||typeof f.delta.text!=='string'))throw bad()
      progress()
    }else if(f.type==='content_block_stop'){
      if(!block||f.index!==index)throw bad()
      if(tool(block)){
        if(args!==undefined){
          try{block.input=uniqueJson(args)}catch{throw reject()}
        }
        check.call(block,block.input)
        for(const value of blockFrames(block,index))tail.append(value,JSON.stringify(value).length)
        block=undefined
        continue
      }
      block=undefined
    }else if(f.type==='message_delta'){
      if(block||reason)throw bad()
      reason=f.delta?.stop_reason
      if(reason)checkStop(check,reason)
      progress()
    }else if(f.type==='message_stop'){
      if(block)throw reject()
      checkStop(check,reason)
      yield* tail.frames
      yield f
      return
    }else throw bad()
    if(tool(block))continue
    if(f.type==='content_block_start'){
      for(const value of startBlock(block,index)){
        if(holding)tail.append(value,JSON.stringify(value).length)
        else yield value
      }
    }else if(holding)tail.append(f,size)
    else yield f
  }
  throw holding?reject():bad()
}

class Candidates {
  constructor(body){this.check=new Check('gemini',body)}
  read(data){
    if(!object(data)||data.error||data.promptFeedback?.blockReason)throw bad()
    const list=data.candidates??[]
    if(!Array.isArray(list)||list.length>1)throw bad()
    if(!list.length)return false
    const c=list[0]
    if(!object(c)||(c.index??0)!==0||this.finished)throw bad()
    const parts=c.content?.parts??[]
    if(!Array.isArray(parts))throw bad()
    for(const part of parts){
      if(!object(part)||part.functionResponse||part.executableCode||part.codeExecutionResult)throw bad()
      if(Object.hasOwn(part,'functionCall')){
        const call=part.functionCall
        // Studio asks for complete function parts. Never let the SDK turn
        // a partial argument list or missing args into an empty object.
        if(!object(call)||call.willContinue||call.partialArgs!=null||
          part.text!=null||part.thought===true)throw reject()
        this.check.call(call,call.args)
      }
    }
    if(c.finishReason){
      if(this.check.count&&c.finishReason!=='STOP'||c.finishReason==='MALFORMED_FUNCTION_CALL')throw reject()
      this.finished=true
    }
    return !!(parts.length||c.finishReason)
  }
  end(){
    if(!this.finished)throw this.check.count?reject():bad()
  }
}

export function* generateJson(data,body){
  const candidates=new Candidates(body)
  const frames=Array.isArray(data)?data:[data]
  if(frames.length>16384)throw bad()
  for(const frame of frames)candidates.read(frame)
  candidates.end()
  yield* frames
}

export async function* generateFrames(up,body,progress){
  const candidates=new Candidates(body),tail=new Tail()
  for await(const {value,done,size} of eventFrames(up,bad)){
    if(done)break
    if(candidates.read(value))progress()
    if(candidates.check.count)tail.append(value,size)
    else yield value
  }
  candidates.end()
  yield* tail.frames
}
