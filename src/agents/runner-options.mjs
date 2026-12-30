import {parseArgs} from 'node:util'

export const help = [
  'Ascend Studio · local agent',
  '  node scripts/agent.mjs --workspace DIR --gguf FILE [--backend NAME --device ID] --prompt TEXT',
  '  node scripts/agent.mjs --workspace DIR --api URL --model ID [--protocol chat] --prompt -',
  '  node scripts/agent.mjs --workspace DIR --allow-checks --access ask --stdio',
  '  node scripts/agent.mjs --workspace DIR --undo CHECKPOINT',
  '',
  'Input     --prompt TEXT or - for UTF-8 stdin, or --stdio for JSONL sessions',
  'Output    --json emits events and a final result for a single task',
  'Access    --access read (default), ask (review each diff), workspace (direct local writes)',
  'Routing   --mode auto (default), chat, plan, research, build',
  'Limits    --context 8192 --max-output N --steps 12 --timeout 600 (seconds per task)',
  'API       --key-env NAME reads an environment variable. No literal key option.',
  'Network   --allow-remote enables HTTPS model requests only after approval.',
  'Checks    --allow-checks requires project-check support, --access ask and a trusted project.',
  '          Only accepts explicit checks or GGUF repairs. Project code can write and use the network.',
  'Sessions  --session NAME keeps local turns and memories beyond this process (opt-in).',
  '          --disk-cache adds encrypted GGUF prefix snapshots to a named session.',
  '          --forget-session NAME erases that session for this workspace.',
  'State     Checkpoints live under ASCEND_AGENT_STATE or ~/.ascend-studio/agent.',
].join('\n')

const names=['workspace','gguf','backend','device','api','model','protocol','key-env',
  'context','max-output','steps','timeout','mode','access','prompt','undo','session','forget-session']
const flags=['help','allow-remote','json','stdio','disk-cache','allow-checks']
function integer(value,min,max,name) {
  if(!/^[1-9]\d*$/.test(value) || Number(value)<min || Number(value)>max)
    throw Error('Invalid --'+name)
  return Number(value)
}

export function optionsFor(args) {
  let parsed
  try{
    parsed=parseArgs({args,tokens:true,options:Object.fromEntries([
      ...names.map(k=>[k,{type:'string'}]),...flags.map(k=>[k,{type:'boolean'}]),
    ])})
  }catch{throw Error('Invalid arguments. Run with --help.')}
  const v=parsed.values
  if(parsed.tokens.length!==Object.keys(v).length)throw Error('Duplicate arguments.')
  if(v.help)return {help:true}
  if(!v.workspace?.trim())throw Error('--workspace is required.')
  if(v['key-env']?.toUpperCase()==='ASCEND_AGENT_SESSION_KEY')throw Error('Reserved storage key.')
  if(v['disk-cache']&&(!v.gguf||!v.session))throw Error('--disk-cache requires --gguf and --session.')
  if(v.session!=null || v['forget-session']!=null){
    const name=v.session??v['forget-session']
    if(!/^[a-z0-9][a-z0-9_-]{0,47}$/.test(name))
      throw Error('Use 1 to 48 lowercase letters, digits, underscores or hyphens for the session.')
    if(v['forget-session']!=null){
      if(Object.keys(v).some(k=>!['workspace','forget-session','json'].includes(k)))
        throw Error('Use --forget-session only with --workspace and optionally --json.')
      return {workspace:v.workspace,forget:name,json:!!v.json}
    }
    if(v['allow-remote'])throw Error('--session is for local inference only.')
  }
  if(v.undo!=null){
    if(Object.keys(v).some(k=>!['workspace','undo','json'].includes(k)) || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(v.undo))
      throw Error('Use --undo only with --workspace and optionally --json.')
    return v
  }
  const checks=!!v['allow-checks']
  if(checks){
    if(v.access!=='ask'||!['auto','build'].includes(v.mode??'auto'))
      throw Error('--allow-checks requires --access ask and --mode auto or build.')
    if(['session','api','key-env','model','protocol','allow-remote','disk-cache'].some(k=>v[k]!=null))
      throw Error('Project checks cannot use APIs, remote models, credentials or saved sessions.')
    if(v.gguf!=null&&!v.gguf.trim()||!v.gguf&&['backend','device','context','max-output','steps'].some(k=>v[k]!=null))
      throw Error('Only a --gguf repair can use model options.')
  }else if(!!v.gguf===!!v.api || v.gguf!=null && v.api!=null)throw Error('Choose --gguf or --api.')
  if(v.gguf && ['model','protocol','key-env','allow-remote'].some(k=>v[k]!=null) ||
    v.api && ['backend','device'].some(k=>v[k]!=null))throw Error('Incompatible model options.')
  if(v.backend!=null && !/^[a-z][a-z0-9_-]{0,31}$/.test(v.backend))throw Error('Invalid --backend.')
  if(v.device!=null && !/^[a-zA-Z][a-zA-Z0-9_.:-]{0,80}$/.test(v.device))throw Error('Invalid --device.')
  if(v.device!=null&&(!v.backend||v.backend==='auto'||!v.device.trim()))throw Error('--device requires a specific --backend.')
  if(v.api && (!v.model?.trim() || v['key-env']!==undefined&&!/^[A-Za-z_]\w{0,119}$/.test(v['key-env'])))
    throw Error('Check --model and --key-env.')
  if(!!v.stdio===(v.prompt!=null)||v.stdio&&v.json)throw Error('Choose --prompt or --stdio.')
  const mode=v.mode??'auto',access=v.access??'read'
  if(!['auto','chat','plan','research','build'].includes(mode)||!['read','ask','workspace'].includes(access))
    throw Error('Invalid mode or access.')
  const context=integer(v.context??'8192',2048,v.gguf?131072:4000000,'context')
  return {...v,access,mode,context,checks,keyEnv:v['key-env'],remote:!!v['allow-remote'],
    budget:integer(v.steps??'12',1,48,'steps'),timeout:integer(v.timeout??'600',1,86400,'timeout'),
    max:v['max-output']==null?undefined:integer(v['max-output'],32,context-1,'max-output')}
}
