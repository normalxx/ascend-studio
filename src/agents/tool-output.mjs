import {estimate,limitText} from '../core/context.mjs'

// Keep provider data separate from the harness metadata stored with a step.
// In particular, do not treat a JSON property inside ordinary tool text as a flag.
class ToolText {
  constructor(text,reason) {this.text=text;this.reason=reason}
}

export function extensionOutput(result) {
  const blocks=result.content??[]
  const text=blocks.map(block=>block.type==='text' ? block.text : '['+block.type+']').join('\n')
  const body=text||JSON.stringify(result.structuredContent??{})
  if(result.isError)throw Error(body)
  const cut=value=>value?._meta?.['ascend.studio/truncated']===true
  const reason=cut(result)||blocks.some(cut)?'source':
    blocks.some(block=>block.type!=='text')?'media':undefined
  return new ToolText(body,reason)
}

export function directoryOutput(entries) {
  return entries.length>500?new ToolText(JSON.stringify(entries.slice(0,500)),'directory'):entries
}

const hints={
  media:'Non-text blocks omitted. Only use the text shown.',
  source:'Partial tool result. Narrow the request before drawing a complete conclusion.',
  budget:'Partial tool result. The rest did not fit. Narrow the request.',
  directory:'Partial directory. Only the first 500 entries were listed.',
  search:'Partial search. Some matches or files may be missing.',
}

export function toolOutput(value,budget,step) {
  const wrapped=value instanceof ToolText
  const raw=wrapped?value.text:typeof value==='string'?value:JSON.stringify(value)
  let reason=wrapped?value.reason:undefined
  if(step.name==='search_text' && value?.limited===true)reason='search'
  if(!reason && estimate(raw)<=budget)return raw
  reason??='budget'
  step.excerpt=reason
  // Give the model the same warning as the UI, within the existing turn budget.
  const prefix='['+hints[reason]+']\n'
  const text=limitText(raw,budget-estimate(prefix)).replace(/[\uD800-\uDBFF](?=…$)/u,'')
  step.message=text
  return prefix+text
}
