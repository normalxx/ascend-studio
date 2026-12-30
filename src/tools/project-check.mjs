import {randomUUID} from 'node:crypto'
import {exclusiveEdits} from '../core/project.mjs'
import {projectCheck} from '../core/intent.mjs'
import {checkCommand,repairCommand} from '../core/check-command.mjs'
import {inspectCheck} from './check-review.mjs'
import {runCheck} from './check-process.mjs'

export {scriptEnvironment} from './check-process.mjs'

// Feature detection for the headless runner. Keep command recognition
// identical between the desktop, CLI and the execution boundary.
export function checkKind(text){
  if(projectCheck(text))return 'direct'
  if(repairCommand(text))return 'repair'
}

function quoteLog(text){
  const ticks=String.fromCharCode(96).repeat(3)
  return text?'\n\n'+ticks+'text\n'+text.slice(-4000).replace(/\x60/g,'ˋ')+'\n'+ticks:''
}

export function projectCheckRun({question,workspace,runtime,ask,notify,policy,access,offline,english=false,
    timeout=300000,signal:outer}){
  const controller=new AbortController()
  const signal=outer?AbortSignal.any([outer,controller.signal]):controller.signal
  const t=(cn,en)=>english?en:cn
  const flow={kind:'project',phase:'direct',permissions:'build',models:[],tasks:[],warnings:[],privateContext:true}
  const publish=()=>notify({type:'agent:flow',flow:structuredClone(flow)})
  const end=(text,status='partial')=>{
    signal.throwIfAborted()
    notify({type:'agent:delta',delta:text})
    flow.phase=status
    publish()
    return {status,...(flow.command?{command:flow.command}:{})}
  }
  let pending
  async function execute(){
    signal.throwIfAborted()
    publish()
    const plan=projectCheck(question)&&checkCommand(question)
    if(!plan||offline||access==='read'||!['build','auto'].includes(policy))
      return end(t('当前任务权限不允许运行项目脚本。','Project checks are disabled for this task.'))
    const {tool,command}=plan
    const inspect=()=>inspectCheck({workspace,runtime,plan,signal})
    let before
    try{before=await inspect()}catch(e){
      signal.throwIfAborted()
      if(e.message==='scope')return end(t('请缩小工作区后再运行检查。','Choose a smaller workspace before running the check.'))
      if(e.message==='script')return end(t('找不到可完整审批的项目脚本。','The requested script is unavailable or cannot be displayed in full.'))
      return end(t('无法核对运行程序、项目配置或测试文件，请检查路径与运行环境。','Could not verify the runtime, manifest or test target. Check the installation and selected workspace.'))
    }
    if(access!=='full'){
      const approval=await ask({projectCheck:true,title:t('运行项目检查 · ','Run project check · ')+command,invalidate:signal,
        detail:[before.cwd,before.program.app.path,before.hooks,
          t('将以当前用户身份执行项目代码，可能写入、联网或启动子进程。仅在信任项目和依赖时允许。脚本的外部操作无法撤销。',
            'Project code runs as you. It can write files, access the network and start processes. Allow only trusted projects and dependencies. Script effects cannot be undone.')].filter(Boolean).join('\n')})
      signal.throwIfAborted()
      if(approval!==true)return end(t('已拒绝，未运行项目脚本。','Declined. No project code ran.'))
    }
    signal.throwIfAborted()
    return exclusiveEdits(before.cwd,async()=>{
      const current=await inspect().catch(()=>null)
      signal.throwIfAborted()
      if(current?.fingerprint!==before.fingerprint)
        return end(t('项目脚本、源码或运行环境在审批后发生变化，未运行。','The scripts, sources or runtime changed after approval. Nothing ran.'))
      const event={type:'agent:tool',id:randomUUID(),name:tool,args:command}
      notify({...event,status:'running'})
      let result
      try{
        result=await runCheck({program:current.program,cwd:current.cwd,plan,signal,timeout,
          onProgress:({bytes,ms})=>{
            if(!signal.aborted)notify({...event,status:'running',message:Math.round(ms/1000)+' s · '+bytes+' B'})
          }})
      }catch(error){
        notify({...event,status:'failed',message:t('无法启动或已中止。','Launch failed or interrupted.')})
        throw error
      }
      const {exit,expired,ms,output,bytes,cancelled,truncated}=result
      const zero=!expired&&!cancelled&&exit===0
      const empty=!expired&&!cancelled&&(
        (tool==='python'&&/\bRan 0 tests?\b/.test(output))||
        (tool==='node'&&/^(?:ℹ |# )tests 0\s*$/m.test(output))||
        (tool==='ctest'&&/^No tests were found!?\s*$/mi.test(output))||
        (tool==='go'&&/\[no test files\]/.test(output)&&!/^ok\s/m.test(output))||
        (tool==='cargo'&&plan.args[0]==='test'&&/^running 0 tests$/m.test(output)&&
          !/^running [1-9]\d* tests?$/m.test(output)))
      const ok=zero&&!empty
      const status=cancelled?t('已取消','Cancelled'):expired?t('已超时','Timed out'):
        exit==null?t('无法启动或已中止','Launch failed or interrupted'):
        empty?t('没有发现测试','No tests discovered'):t('退出码 ','Exit ')+exit
      flow.command={command,exit,ms,bytes,expired,cancelled,truncated,empty}
      notify({...event,status:ok?'completed':'failed',message:[status,output].filter(Boolean).join('\n')})
      return end('**'+command+'** · '+status+' · '+(ms/1000).toFixed(1)+' s'+
        (truncated||output.length>4000?t(' · 仅显示部分输出',' · Excerpt'):'')+quoteLog(output),
        ok?'completed':'partial')
    })
  }
  function run(){
    pending??=execute()
    return pending
  }
  async function close(){
    controller.abort()
    await pending?.catch(()=>{})
  }
  return {run,cancel:close,close}
}
