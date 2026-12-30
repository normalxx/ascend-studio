import {diagnostic} from '../core/privacy.mjs'

const labels={
  list_files:['查看目录','List folder'],read_file:['读取文件','Read file'],
  write_file:['写入文件','Write file'],replace_text:['修改文件','Edit file'],
  search_text:['搜索文本','Search text'],find_mcp_tools:['查找工具','Find tools'],
  calculate:['计算','Calculate'],update_plan:['更新计划','Update plan'],
  verify_project:['验证项目','Verify project'],get_weather:['查询天气','Check weather'],
}

function argsPath(tool) {
  try {
    const path=JSON.parse(tool.args)?.path
    if(typeof path==='string' && path.length<1024)return path.replaceAll('\\','/')
  } catch {}
}

export function stepTitle(tool,english,fallback=tool.name) {
  if(!Object.hasOwn(labels,tool.name))return diagnostic(fallback)
  const title=labels[tool.name][english?1:0]
  const path=argsPath(tool)
  const file=path && path!=='.' && diagnostic(path).split('/').filter(Boolean).at(-1)
  return file ? title+' · '+file : title
}

// An explicit click opens the existing read-only file picker. Never replay a
// failed call. Resolve the directory again in the main process on each click.
export function recoveryFolder(tool) {
  if(tool.name!=='read_file' || tool.status!=='failed' || !/\bENOENT\b/.test(tool.message))return
  const path=argsPath(tool)?.replace(/^\.\//,'')
  if(!path || /[:\0-\x1f]/.test(path) || path.split('/').some(x=>!x||x==='.'||x==='..'))return
  return path.slice(0,path.lastIndexOf('/')+1)
}

// One record per step, including automatic checks and discovery. These counts
// are not a count of model calls, retries or tools in the MCP catalogue.
export function outcome(tool) {
  if (tool.status!=='completed') return tool.status
  if (tool.excerpt) return 'excerpt'
  if (tool.name==='run_tests' && tool.checks?.passed<tool.checks?.total) return 'checks'
  return 'completed'
}

export function outputHint(tool,english) {
  if(tool.listing){
    const {count,total}=tool.listing
    return english?'Showing '+count+' of '+total+' entries. Open Files to continue.':
      '本次列出 '+count+' 项，共 '+total+' 项。可在文件面板继续查看。'
  }
  const hint={
    media:['仅显示文本，未包含媒体内容。','Text only. Media was omitted.'],
    source:['工具只返回了部分内容。请缩小查询范围。','The tool returned an excerpt. Try a narrower query.'],
    directory:['仅列出前 500 项。可改查子目录。','Only the first 500 entries are shown. Try a subfolder.'],
    search:['搜索范围受限，可能遗漏匹配项。','Search limits reached. There may be more matches.'],
    budget:['内容超出本轮上下文预算。请缩小范围或分段读取。','The full output did not fit. Request a smaller range.'],
  }
  if(!tool.excerpt)return ''
  return (Object.hasOwn(hint,tool.excerpt)?hint[tool.excerpt]:hint.source)[english?1:0]
}

export function quoteState(tool,body) {
  if(tool.read || outcome(tool)!=='completed' || !body.trim())return 'skip'
  return body.length>16000?'oversize':'ready'
}

// Keep the full timeline. Only a later, passing re-read of the same sources
// and tests can supersede the earlier failed checks in a completed turn.
function checkScope(tool) {
  if(tool.name!=='run_tests' || !['before','candidate','saved'].includes(tool.stage))return
  try {
    const args=JSON.parse(tool.args)
    const paths=args.paths??[args.path],specs=args.specs??[args.spec]
    const valid=names=>Array.isArray(names)&&names.length&&names.every(n=>typeof n==='string'&&n)
    if(valid(paths)&&valid(specs))return JSON.stringify([paths,specs])
  } catch {}
}

export function describeSteps(tools,english,complete=false) {
  const kinds=tools.map(outcome)
  const retired=new Set()
  let retest
  if(complete) {
    const saved=new Map()
    for(let i=tools.length-1;i>=0;i--){
      const tool=tools[i],key=checkScope(tool)
      if(!key)continue
      if(tool.stage==='saved'){
        const {passed,total}=tool.checks??{}
        if(kinds[i]==='completed' && Number.isInteger(total) && total>=1 && total<=64 && passed===total){
          saved.set(key,total)
          retest??=i
        }else saved.delete(key)
      }else if(saved.has(key) && ((kinds[i]==='checks' && tool.checks.total===saved.get(key)) ||
        (tool.stage==='candidate' && tool.discardedCandidate && kinds[i]==='failed'))){
        retired.add(i)
        kinds[i]='completed'
      }
    }
  }
  const order=[
    ['declined','已拒绝','declined'],['running','运行中','running'],
    ['failed','失败','failed'],['interrupted','已停止','stopped'],
    ['excerpt','节选','excerpted'],['partial','部分完成','partial'],
    ['checks','检查未通过','checks with failures'],
  ]
  const labels=[english?tools.length+(tools.length===1?' tool step':' tool steps'):'工具记录 · '+tools.length+' 步']
  let selected
  for(const [kind,cn,en] of order) {
    const n=kinds.filter(value=>value===kind).length
    if(!n)continue
    selected??=kind
    labels.push(english?n+' '+en:n+' 项'+cn)
  }
  if(!selected && retest!=null) {
    const {passed,total}=tools[retest].checks
    labels.push((english?'Retest ':'复测 ')+passed+'/'+total)
  }
  const index=selected?kinds.lastIndexOf(selected):(retest??tools.length-1)
  return {text:labels.join(' · '),target:tools[index]?.id,kind:selected??'completed',retired}
}

export function revealStep(content,{turn,step}) {
  // Match stored keys exactly. Provider IDs are opaque and may contain punctuation.
  const parent=[...content.querySelectorAll('.desk-turn')].find(n=>n.dataset.key===turn)
  const row=parent && [...parent.querySelectorAll('.desk-step')].find(n=>n.dataset.key===turn+'/'+step)
  if(!row)return
  parent.open=row.open=true
  const summary=row.querySelector('summary')
  summary.focus({preventScroll:true})
  summary.scrollIntoView({block:'nearest'})
}
