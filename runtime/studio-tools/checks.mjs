// Runs only in an isolated child. Never evaluate project strings in Node.
// No filesystem loader, host functions, WASI or workspace path enter the guest.
// A multi-module check can resolve preloaded strings only.
import {newQuickJSWASMModuleFromVariant} from 'quickjs-emscripten-core'
import variant from '@jitl/quickjs-singlefile-cjs-release-sync'
import {isDeepStrictEqual} from 'node:util'

// Install before evaluating the module. Return only JSON data. Reject
// getters, sparse arrays and objects with custom prototypes or toJSON.
const bridge=`(()=>{
  const {getPrototypeOf:proto,getOwnPropertyDescriptor:property}=Object
  const {ownKeys:keys}=Reflect
  const list=Array.isArray, plain=Object.prototype, finite=Number.isFinite
  const stringify=JSON.stringify, parse=JSON.parse, apply=Reflect.apply
  let count
  function encode(x,depth) {
    if(++count>6000 || depth>24) throw 0
    if(x===null||typeof x==='string'||typeof x==='boolean')return stringify(x)
    if(typeof x==='number'&&finite(x))return x===0&&1/x<0?'-0':stringify(x)
    if(typeof x!=='object')throw 0
    const array=list(x)
    if(!array && proto(x)!==plain)throw 0
    const names=keys(x)
    if(array && (names.length!==x.length+1 || names[names.length-1]!=='length'))throw 0
    let text=array?'[':'{'
    for(let i=0;i<names.length-(array?1:0);i++){
      const k=names[i],d=property(x,k)
      if(typeof k!=='string'||(array && k!==''+i)||!d.enumerable||d.get||d.set)throw 0
      if(i)text+=','
      if(!array)text+=stringify(k)+':'
      text+=encode(d.value,depth+1)
      if(text.length>32000)throw 0
    }
    return text+(array?']':'}')
  }
  return (fn,args)=>{
    count=0
    const text=encode(apply(fn,undefined,parse(args)),0)
    if(text.length>32000)throw 0
    return text
  }
})()`

async function verify({source,cases,modules}) {
  const engine=await newQuickJSWASMModuleFromVariant(variant.default||variant)
  const ctx=engine.newContext()
  const end=performance.now()+900
  ctx.runtime.setMemoryLimit(16*1024*1024)
  ctx.runtime.setMaxStackSize(384*1024)
  ctx.runtime.setInterruptHandler(()=>performance.now()>=end)
  const results=[]
  let call,mod
  try{
    call=ctx.evalCode(bridge)
    if(modules){
      if(!Array.isArray(modules)||modules.length>5)throw Error()
      const files=new Map(modules.map((v,i)=>['part'+i,v]))
      ctx.runtime.setModuleLoader(id=>{
        if(!files.has(id))throw Error('Unavailable module')
        return files.get(id)
      })
    }
    mod=ctx.evalCode(source,'subject.mjs',{type:'module'})
    if(modules)ctx.runtime.removeModuleLoader()
    if(call.error||mod.error)return {error:'module'}
    for(const item of cases){
      if(performance.now()>=end)return {error:'limit'}
      const fn=ctx.getProp(mod.value,item.name)
      const args=ctx.newString(JSON.stringify(item.args))
      try{
        if(ctx.typeof(fn)!=='function')return {error:'export'}
        const out=ctx.callFunction(call.value,ctx.undefined,fn,args)
        try{
          if(out.error||ctx.typeof(out.value)!=='string')return {error:'execution'}
          const actual=JSON.parse(ctx.getString(out.value))
          const pass=isDeepStrictEqual(actual,item.expected)
          results.push(pass?{pass}:{pass,actual:JSON.stringify(actual).slice(0,200)})
        }finally{out.dispose()}
      }finally{args.dispose();fn.dispose()}
    }
    return {results}
  }finally{
    mod?.dispose()
    call?.dispose()
    ctx.dispose()
  }
}

async function main(){
  let input=''
  process.stdin.setEncoding('utf8')
  for await (const part of process.stdin){
    input+=part
    if(input.length>512*1024)throw Error()
  }
  return verify(JSON.parse(input))
}
main().then(value=>process.stdout.write(JSON.stringify(value)))
  .catch(()=>{process.exitCode=1})
