import {parseArgs} from 'node:util'

export const help = [
  'Ascend Studio · local agent',
  '  node scripts/agent.mjs --workspace DIR --gguf FILE [--backend NAME --device ID] --prompt TEXT',
  '  node scripts/agent.mjs --workspace DIR --api URL --model ID [--protocol chat] --prompt -',
  '  node scripts/agent.mjs --workspace DIR --undo CHECKPOINT',
  '',
  'Input     --prompt TEXT or - for UTF-8 stdin, or --stdio for JSONL sessions',
  'Output    --json emits events and a final result for a single task',
  'Access    --access read (default), ask (review each diff), workspace (direct local writes)',
  'Routing   --mode auto (default), chat, plan, research, build',
  'Limits    --context 8192 --max-output N --steps 12 --timeout 600 (seconds per task)',
  'API       --key-env NAME reads an environment variable. No literal key option.',
  'Network   --allow-remote enables HTTPS model requests only after approval.',
  'State     Checkpoints live under ASCEND_AGENT_STATE or ~/.ascend-studio/agent.',
].join('\n')

const names=['workspace','gguf','backend','device','api','model','protocol','key-env',
  'context','max-output','steps','timeout','mode','access','prompt','undo']
const flags=['help','allow-remote','json','stdio']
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
  if(v.undo!=null){
    if(Object.keys(v).some(k=>!['workspace','undo','json'].includes(k)) || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(v.undo))
      throw Error('Use --undo only with --workspace and optionally --json.')
    return v
  }
  if(!!v.gguf===!!v.api || v.gguf!=null && v.api!=null)throw Error('Choose --gguf or --api.')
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
  return {...v,access,mode,context,keyEnv:v['key-env'],remote:!!v['allow-remote'],
    budget:integer(v.steps??'12',1,48,'steps'),timeout:integer(v.timeout??'600',1,86400,'timeout'),
    max:v['max-output']==null?undefined:integer(v['max-output'],32,context-1,'max-output')}
}
