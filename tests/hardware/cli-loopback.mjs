// Opt in on a dedicated Windows desktop. Requires a compatible Codex exe.
// Clocks start after loading Qwen4. Delta measures the worker, not the UI.
import {clientProgram} from '../../src/agents/clients/cloud-worker.mjs'
import {spawn} from 'node:child_process'
import {tmpdir} from 'node:os'
import {resolve,join} from 'node:path'
import {mkdtemp,rm} from 'node:fs/promises'
import assert from 'node:assert/strict'
import {AscendCore} from '../../src/models/engine.mjs'
import {readModelProfile} from '../../src/models/gguf.mjs'
const runtime=resolve(process.env.ASCEND_RUNTIME_ROOT||'runtime')
const program=clientProgram(runtime,'account-cloud')
assert(program?.length===1,'Requires native Codex CLI')
const [cmd]=program
const directory=await mkdtemp(join(tmpdir(),'ascend-codex-'))
const core=new AscendCore(runtime,directory,()=>{})
try{
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(systemroot|path|pathext|windir|temp|tmp|comspec)$/i.test(k)))
 for(const k of ['CODEX_HOME','USERPROFILE','HOME','LOCALAPPDATA','APPDATA','TEMP','TMP'])env[k]=directory
 Object.assign(env,{NO_UPDATE_NOTIFIER:'1',DISABLE_TELEMETRY:'1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',NO_PROXY:'localhost,127.0.0.1'})
 const {endpoint}=await core.start(await readModelProfile(process.env.ASCEND_TEST_NVFP4),'cuda',8192)
 assert.match(endpoint,/^http:\/\/127\.0\.0\.1:\d+$/)
 // Never load the user's provider or account. Override the Responses endpoint in this process only.
 const args=['exec','--ephemeral','--ignore-user-config','--skip-git-repo-check','--sandbox','read-only','--json','--color','never','-m','ascend-local']
 for(const setting of ['model_provider="local_test"','model_providers.local_test.name="Local"','model_providers.local_test.base_url="'+endpoint+'/v1"','model_providers.local_test.wire_api="responses"','model_providers.local_test.requires_openai_auth=false','model_providers.local_test.request_max_retries=0','model_providers.local_test.stream_max_retries=0','analytics.enabled=false','feedback.enabled=false','model_reasoning_effort="low"','web_search="disabled"','project_doc_max_bytes=0'])args.push('-c',setting)
 for(const f of ['apps','shell_tool','unified_exec','plugins','memories','multi_agent'])args.push('--disable',f)
 args.push('-')
 let current={}
 const old=core.packed.generate.bind(core.packed)
 core.packed.generate=async(r,opt)=>{
   current.request=Date.now()-current.start
   const result=await old(r,{...opt,onText:s=>{if(s)current.delta??=Date.now()-current.start;opt.onText(s)}})
   current.in=result.timings.prompt_n; current.out=result.timings.predicted_n
   current.finish=Date.now()-current.start
   return result
 }
 const input='Text generation only. No tools, external access, or file operations. What is 31+48? Reply with only the number.'
 for(let i=0;i<3;i++){
  current={start:Date.now()}
  const res=await fetch(endpoint+'/v1/chat/completions',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({model:'ascend-local',messages:[{role:'user',content:input}],temperature:0,max_tokens:96,chat_template_kwargs:{enable_thinking:false}})})
  const answerText=(await res.json()).choices[0].message.content
  assert(/\b79\b/.test(answerText))
  current.total=Date.now()-current.start
  delete current.start
  console.log('DIRECT',current)

  current={start:Date.now()}
  const child=spawn(cmd,args,{cwd:directory,env,windowsHide:true,timeout:45000,stdio:'pipe'})
  let text=''
  child.stdout.on('data',chunk=>{current.first??=Date.now()-current.start;text+=chunk})
  child.stderr.resume()
  child.stdin.on('error',()=>{})
  child.stdin.end(input)
  const status=await new Promise(resolve=>child.once('close',resolve))
  current.total=Date.now()-current.start
  const events=text.split('\n').filter(Boolean).map(s=>{try{return JSON.parse(s)}catch{return {}}})
  const answer=events.find(e=>e.type==='item.completed'&&e.item?.type==='agent_message')?.item.text
  const ok=status===0&&events.some(e=>e.type==='turn.completed')&&/\b79\b/.test(answer)
  delete current.start
  console.log('CODEX local only',status,ok,current,events.map(e=>e.type).slice(-8))
  assert(ok && current.request!=null && current.delta!=null,'Check local CLI compatibility')
 }
}finally{await core.close();await rm(directory,{recursive:true,force:true,maxRetries:5})}
