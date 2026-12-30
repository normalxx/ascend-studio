import {createRequire} from 'node:module'
import {join} from 'node:path'
import {forbidsWrites,textOnlyRequest} from './intent.mjs'

const require=createRequire(import.meta.url)

// A very narrow exception for a *reviewable* function-body diff. A read-only
// session, an independent prohibition, a text example, or an ambiguous target
// must never turn into an edit. Do not grant shell, MCP, create or full access.
export function functionReview(q) {
  if(typeof q!=='string' || !forbidsWrites(q) || textOnlyRequest(q))return
  const rest=q.replace(/(?:不要|禁止|别)(?:修改|改动|更改|编辑)(?:该|本)?(?:文件的?)?(?:其[他它]|其余)(?:部分|代码|函数|文件)(?=[，,。.!！\s]|$)|\b(?:do not|don't|never)\s+(?:modify|change|edit)\s+(?:anything else|other (?:functions|files|code))(?=[,.!\s]|$)/gi,'')
  if(rest===q || forbidsWrites(rest) || /只读|禁止|不要|无需|不准|不许|不允许|别改|不要动|\b(?:never|no|without|do not|don't|read.only)\b/i.test(rest))return
  if(!/(?:只|仅)(?:修改|改动|更改|编辑)(?:这[个一]?|该|此)?函数|\b(?:only (?:edit|fix|modify|change) (?:the )?(?:named )?function|(?:edit|fix|modify|change) only (?:the )?function)\b/i.test(rest))return
  const names=[...rest.matchAll(/(?:函数|\bfunction\b)\s*[\x60"']?([a-zA-Z_$][\w$]{0,127})(?![\w$])/gi)].map(m=>m[1])
  if(names.length===1 && !['it','body','only'].includes(names[0]))return names[0]
}

function body(text,path,symbol,runtime) {
  const {parseJavaScript}=require(join(runtime,'studio-tools/tools.cjs'))
  const ast=parseJavaScript(text,{ecmaVersion:'latest',sourceType:/\.cjs$/i.test(path)?'script':'module'})
  const found=ast.body.map(node=>node.declaration||node)
    .filter(node=>node.type==='FunctionDeclaration' && node.id?.name===symbol)
  if(found.length!==1)throw Error('需要唯一的顶层函数声明。')
  return found[0].body
}

export async function checkFunctionChange({navigation,runtime,symbol,path,previous,updated,signal}) {
  if(!/\.[cm]?js$/i.test(path) || Buffer.byteLength(updated)>256*1024)
    throw Error('仅支持工作区内的 JavaScript 函数。')
  const found=await navigation.query({query:symbol,kind:'symbol',limit:2},signal)
  if(found.limited || found.nextStart || found.matches.length!==1 || found.matches[0].path!==path)
    throw Error('没有定位到唯一的函数定义，未修改。')
  const a=body(previous,path,symbol,runtime)
  const b=body(updated,path,symbol,runtime)
  if(previous.slice(0,a.start+1)!==updated.slice(0,b.start+1) ||
      previous.slice(a.end-1)!==updated.slice(b.end-1))
    throw Error('改动超出指定函数体，未修改。')
}
