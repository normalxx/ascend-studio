import {createRequire} from 'node:module'
import {join} from 'node:path'
import {relativeSource} from './test-cases.mjs'

const require=createRequire(import.meta.url)
const unsupported=()=>{throw Error('Unsupported dependency graph.')}

// Prepare the entire graph before a candidate runs. Only literal ESM
// references can link two named workspace modules. Give the guest numeric
// identifiers, never resolve program-controlled paths on behalf of the VM.
export function moduleInput(runtime,sources,cases) {
  if(!sources.size||sources.size>5||!cases.length||cases.length>64)unsupported()
  const {parseJavaScript}=require(join(runtime,'studio-tools/tools.cjs'))
  const names=new Map([...sources.keys()].map((p,i)=>[p,i]))
  const modules=[]
  const visited=new Set()
  function compile(path){
    if(!names.has(path))unsupported()
    const index=names.get(path)
    if(visited.has(path))return index
    visited.add(path)
    let source=sources.get(path)
    if(typeof source!=='string'||Buffer.byteLength(source)>65536)unsupported()
    const tree=parseJavaScript(source,{sourceType:'module',ecmaVersion:'latest'})
    const stack=[tree]
    while(stack.length){
      const item=stack.pop()
      if(['ImportExpression','AwaitExpression','MetaProperty'].includes(item.type))unsupported()
      for(const value of Object.values(item))if(value&&typeof value==='object')stack.push(value)
    }
    for(const node of tree.body.reverse()){
      if(!node.source)continue
      if(node.attributes?.length||!['ImportDeclaration','ExportNamedDeclaration','ExportAllDeclaration'].includes(node.type))
        unsupported()
      const id=relativeSource(path,node.source.value,names)
      const ref=JSON.stringify('part'+compile(id))
      source=source.slice(0,node.source.start)+ref+source.slice(node.source.end)
    }
    modules[index]=source
    return index
  }
  const bindings=new Map()
  const entries=cases.map(({origin,name,args,expected})=>{
    if(!/^[a-zA-Z_$][\w$]{0,120}$/.test(name))unsupported()
    const key='part'+compile(origin)
    const binding=name+'@'+key
    if(!bindings.has(binding)){
      const alias='fn'+bindings.size
      bindings.set(binding,{alias,line:'export { '+name+' as '+alias+' } from "'+key+'";'})
    }
    return {name:bindings.get(binding).alias,args,expected}
  })
  if(visited.size!==names.size)unsupported()
  return {source:[...bindings.values()].map(x=>x.line).join('\n'),modules,cases:entries}
}
