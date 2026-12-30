import {apiRoutes,fetchUpstream,redact} from './connections.mjs'
import {inspectImage} from './image-input.mjs'

// A one-shot multimodal request. Use the connection's existing authorization
// and no-redirect transport. Never retry as text or forward error bodies.
export async function analyzePhoto(row,key,image,question,system,signal){
  const mime='image/'+inspectImage(image).kind
  const data=image.toString('base64'),url='data:'+mime+';base64,'+data
  const {model,protocol}=row
  let route=protocol==='ollama'?'/api/chat':apiRoutes[protocol],body,extract
  if(protocol==='chat'){
    body={model,stream:false,messages:[{role:'system',content:system},{role:'user',content:[
      {type:'image_url',image_url:{url}},{type:'text',text:question},
    ]}]}
    extract=r=>!r.choices?.[0]?.message?.tool_calls?.length&&r.choices?.[0]?.message?.content
  }else if(protocol==='responses'){
    body={model,store:false,stream:false,instructions:system,input:[{role:'user',content:[
      {type:'input_image',image_url:url},{type:'input_text',text:question},
    ]}]}
    extract=r=>r.output?.filter(o=>o.type==='message').flatMap(o=>o.content||[])
      .filter(p=>p.type==='output_text').map(p=>p.text).join('\n')
  }else if(protocol==='anthropic'){
    body={model,system,max_tokens:row.max||2048,messages:[{role:'user',content:[
      {type:'image',source:{type:'base64',media_type:mime,data}},{type:'text',text:question},
    ]}]}
    extract=r=>r.content?.filter(p=>p.type==='text').map(p=>p.text).join('\n')
  }else if(protocol==='gemini'){
    route='/models/'+encodeURIComponent(model)+':generateContent'
    body={systemInstruction:{parts:[{text:system}]},contents:[{role:'user',parts:[
      {inlineData:{mimeType:mime,data}},{text:question},
    ]}]}
    extract=r=>r.candidates?.[0]?.content?.parts?.filter(p=>!p.thought).map(p=>p.text).join('\n')
  }else if(protocol==='ollama'){
    body={model,stream:false,messages:[{role:'system',content:system},{role:'user',content:question,images:[data]}]}
    extract=r=>r.message?.content
  }else throw Error('该接口不支持图片。')
  try{
    const response=await fetchUpstream(row,key,route,body,AbortSignal.any([signal,AbortSignal.timeout(180000)]))
    const chunks=[]
    let size=0
    for await(const part of response.body){
      size+=part.length
      if(size>4*1024*1024)throw Error('Response too large')
      chunks.push(part)
    }
    const result=JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const answer=extract(result)
    if(typeof answer==='string'&&answer.trim())return redact(answer.trim(),key)
  }catch(error){
    signal.throwIfAborted()
    const code=/^HTTP (\d{3})/.exec(error.message)?.[1]
    if(code==='401'||code==='403')throw Error('图片请求未获授权，请检查模型连接。')
    if(code==='429')throw Error('图片请求已限流，请检查模型额度。')
    if(code==='413')throw Error('服务端拒绝了图片大小，请改用本机识别或其他视觉模型。')
    if(!code)throw Error('图片请求失败，请检查服务连接和接口协议。')
  }
  throw Error('服务未返回可用的图片分析结果，请确认该模型支持图片输入。')
}
