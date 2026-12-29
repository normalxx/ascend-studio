import {createRequire} from 'node:module'
import {posix,join} from 'node:path'
import {forbidsWrites,textOnlyRequest} from './intent.mjs'

const require=createRequire(import.meta.url)
const testFile=/\.(?:test|spec)\.m?js$/i
const bad=()=>{throw Error('Unsupported fixture. Use named ESM imports and direct strict assertions with JSON literals.')}

// Use only explicit user-supplied workspace paths. A file or a reply
// from a model cannot opt into evaluation or change the selected tests.
function fileRequest(question) {
  if(typeof question!=='string'||question.length>1600||textOnlyRequest(question)||forbidsWrites(question))return
  if(!/修复|修正|更正|纠正|改正|修改|\b(?:fix|repair|correct|patch)\b/i.test(question) ||
    !/运行|执行|跑(?:通|一遍|一下)?|验证|复测|通过|\b(?:run|verify|pass|execute|retest)\b/i.test(question))return
  if(/[\r\n\\<>]|:\/\/|\.{2}\/|(?:^|[\s"'(])(?:[a-z]:|\/)|(?:不要|不用|无需|别|禁止|不准|不允许|避免|仅解释|演示|举例|示例|如何|怎么|帮我写提示词)|\b(?:without|not|no|example|explain|show|how|npm|shell|pnpm|yarn|bun|deno|terminal|vitest|jest)\b|命令|浏览器|联网|提交|安装|新建|重构|创建|测试框架/i.test(question))return
  const files=[...question.matchAll(/(?:^|[\s\p{Script=Han}"'\x60(,，、:：])((?:\.\/)?[\w-]+(?:[./][\w-]+)*\.[a-z]\w{0,11})(?=[\s\p{Script=Han}"'\x60),，、。.!！?？:：;；]|$)/giu)]
    .map(m=>m[1].replace(/^\.\//,''))
  if(files.length<2||files.length>8||!files.every(p=>p.length<=256 && /\.m?js$/i.test(p)))return
  return files
}

export function testRequest(question) {
  const files=fileRequest(question)
  if(files?.length!==2)return
  const path=files.find(p=>!testFile.test(p)),spec=files.find(p=>testFile.test(p))
  if(path && spec)return {path,spec}
}

// Multiple sources need an explicit list following the edit verb. Do not
// turn a reference file ("using lib.mjs") into a writable target.
export function projectRequest(question) {
  const files=fileRequest(question)
  if(!files||files.length<3||new Set(files.map(p=>p.toLowerCase())).size!==files.length)return
  const paths=files.filter(p=>!testFile.test(p))
  const specs=files.filter(p=>testFile.test(p))
  if(!paths.length||!specs.length||paths.length>5||specs.length>3||
    paths.some(p=>/(?:^|\/)(?:__tests__|tests?|specs?|node_modules|vendor|dist|build|coverage)(?:\/|$)/i.test(p)))return
  const split=question.split(/修复|修正|更正|纠正|改正|修改|\b(?:fix|repair|correct|patch)\b/i)
  if(split.length!==2)return
  let rest=split[1]
  for(const [i,path] of paths.entries()){
    const found=rest.indexOf(path)
    if(found<0)return
    const joiner=rest.slice(0,found).replace(/["'\x60]|\.\//g,'').trim()
    if(i===0?!!joiner:!/^(?:(?:,|，|、)\s*)?(?:and|和|与|以及|及)?$/i.test(joiner))return
    rest=rest.slice(found+path.length)
  }
  if(/\bonly\s+(?:the\s+)?(?:first|second|one)\b|只改|只修改|仅修改|保持.{0,16}不变/i.test(question))return
  return {paths,specs}
}

export function relativeSource(from,specifier,allowed) {
  if(typeof specifier!=='string'||specifier.length>512||
    !/^(?:\.\/|(?:\.\.\/)+)[\w-]+(?:[./][\w-]+)*\.m?js$/.test(specifier))bad()
  const target=posix.join(posix.dirname(from),specifier)
  if(!allowed.has(target))bad()
  return target
}

// Parse the test as data. Never execute a test file, npm hook, import
// resolver or library from the workspace. Fail the entire suite on any
// unsupported assertion, including code after the last valid case.
function literal(n,depth=0) {
  if(!n||depth>16)bad()
  if(n.type==='Literal'&&(n.value===null||typeof n.value==='string'||
    typeof n.value==='boolean'||Number.isFinite(n.value)))return n.value
  if(n.type==='UnaryExpression'&&n.operator==='-'&&n.argument.type==='Literal'&&
     Number.isFinite(n.argument.value)&&n.argument.value!==0)return -n.argument.value
  if(n.type==='ArrayExpression')return n.elements.map(x=>literal(x,depth+1))
  if(n.type!=='ObjectExpression')bad()
  const out={}
  for(const p of n.properties){
    if(p.type!=='Property'||p.kind!=='init'||p.method||p.computed||p.shorthand)bad()
    const key=p.key.type==='Identifier'?p.key.name:p.key.value
    if(typeof key!=='string'||key==='__proto__'||Object.hasOwn(out,key))bad()
    out[key]=literal(p.value,depth+1)
  }
  return out
}

export function parseCases(runtime,{path,paths,spec},text) {
  if(Buffer.byteLength(text)>65536)bad()
  const {parseJavaScript}=require(join(runtime,'studio-tools/tools.cjs'))
  let nodes
  try {nodes=parseJavaScript(text,{sourceType:'module',ecmaVersion:'latest',locations:true}).body}
  catch{bad()}
  const imports=new Map(),cases=[]
  let check,test
  function assertion(node){
    const expr=node.type==='ExpressionStatement'&&node.expression
    if(!expr||expr.type!=='CallExpression'||expr.optional)bad()
    const fn=expr.callee
    if(fn.type!=='MemberExpression'||fn.optional||fn.computed||fn.object.type!=='Identifier'||
      !check||fn.object.name!==check||!['equal','strictEqual','deepEqual','deepStrictEqual'].includes(fn.property.name))bad()
    const [value,want,message]=expr.arguments
    if(expr.arguments.length<2||expr.arguments.length>3||(message&&typeof literal(message)!=='string')||
      value.type!=='CallExpression'||value.optional||value.callee.type!=='Identifier')bad()
    const {name,origin} = imports.get(value.callee.name)??{}
    const expected=literal(want)
    if(!name||(!/^deep/.test(fn.property.name)&&expected!==null&&typeof expected==='object'))bad()
    if(cases.length>=64||value.arguments.length>32)bad()
    cases.push({name,...(paths?{origin,spec}:{}),args:value.arguments.map(item=>literal(item)),expected,line:node.loc.start.line})
  }
  for(const node of nodes){
    if(node.type==='ImportDeclaration'){
      if(cases.length||!node.specifiers.length||node.attributes?.length)bad()
      const id=node.source.value,first=node.specifiers[0]
      if(id==='node:assert/strict'){
        if(check||node.specifiers.length!==1||first.type!=='ImportDefaultSpecifier')bad()
        check=first.local.name
      }else if(id==='node:test'){
        if(test||node.specifiers.length!==1||!(first.type==='ImportDefaultSpecifier'||first.imported?.name==='test'))bad()
        test=first.local.name
      }else{
        const origin=relativeSource(spec,id,new Set(paths??[path]))
        for(const specifier of node.specifiers){
          if(specifier.type!=='ImportSpecifier'||!/^[a-zA-Z_$][\w$]{0,120}$/.test(specifier.imported.name??''))bad()
          imports.set(specifier.local.name,{name:specifier.imported.name,origin})
        }
      }
      continue
    }
    const expr=node.expression
    if(test && expr?.type==='CallExpression'&&expr.callee.type==='Identifier'&&expr.callee.name===test){
      const [title,callback]=expr.arguments
      if(expr.optional||expr.arguments.length!==2||typeof literal(title)!=='string'||
        callback.type!=='ArrowFunctionExpression'||callback.async||callback.params.length||
        callback.body.type!=='BlockStatement'||!callback.body.body.length)bad()
      for(const row of callback.body.body)assertion(row)
    }else assertion(node)
  }
  if(!cases.length)bad()
  return cases
}
