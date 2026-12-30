const count=n=>Number.isSafeInteger(n)&&n>=0

// Keep provider usage separate from the local worker and from SSD restores.
// Events are intentionally numeric. Never forward test inputs, tool arguments,
// partial secrets, or the body of a model response as progress data.
export function runnerProgress(emit,cacheSource) {
  let last=-Infinity,assertions
  const cache={matched:0,input:0,reports:0}
  const usage={input:0,output:0,reports:0}
  function observe(event,atMs) {
    if(event.type==='agent:delta'&&event.delta&&atMs-last>=1000){
      last=atMs
      emit({type:'progress',phase:'writing',atMs})
    }
    if(event.type==='agent:plan'&&Array.isArray(event.steps)&&event.steps.length<=128){
      const completed=event.steps.filter(s=>s?.status==='completed').length
      emit({type:'progress',phase:'plan',completed,total:event.steps.length,atMs})
    }
    if(event.type==='agent:usage'&&count(event.input)&&count(event.output)&&
        (event.input||event.output)&&count(usage.input+event.input)&&count(usage.output+event.output)){
      usage.input+=event.input
      usage.output+=event.output
      usage.reports++
      emit({type:'usage',input:event.input,output:event.output,atMs})
    }
    if(event.type==='kv:memory'||event.type==='agent:cache'){
      const source=event.type==='kv:memory'?'worker':'provider'
      if(source!==cacheSource)return
      const {matched_tokens:matched,prompt_tokens:input}=event
      if(!count(input)||input===0||!count(matched)||matched>input||
        !count(cache.input+input)||!count(cache.matched+matched))return
      cache.input+=input
      cache.matched+=matched
      cache.reports++
      emit({type:'cache',source,input,matched,atMs})
    }
    if(event.type!=='agent:tool'||event.name!=='run_tests'||
      !['before','candidate','saved'].includes(event.stage))return
    const {stage}=event
    const {passed,total}=event.checks??{}
    const valid=count(passed)&&count(total)&&total>0&&passed<=total
    if(event.status==='failed'){
      if(stage==='candidate'||!valid)return {stage,discarded:event.discardedCandidate===true}
      // The failed saved version will be rolled back. It is not durable.
      if(stage==='before')assertions={stage,passed,total}
      return {stage,checks:{passed,total}}
    }
    if(event.status!=='completed'||!valid)return {stage}
    const checks={passed,total}
    if(stage!=='candidate')assertions={stage,...checks}
    return {stage,checks}
  }
  return {observe,summary:()=>({
    ...(cache.reports?{promptTokens:cache.input,matchedTokens:cache.matched,cacheReports:cache.reports}:{}),
    ...(usage.reports?{usage:{...usage}}:{}),...(assertions?{assertions}:{})
  })}
}
