import {createRequire} from 'node:module'
import {open,opendir,lstat,realpath} from 'node:fs/promises'
import {relative,join,sep} from 'node:path'
import {projectPath,excludedEntry} from './project.mjs'
import {maskSecrets} from './privacy.mjs'

const source = /\.(?:[cm]?[jt]sx?|pyi?|go|cs|css|scss|java|rs|c(?:c|pp|xx)?|h(?:h|pp|xx)?|mdx?|txt|jsonc?|yaml|toml|yml|html?|vue|svelte|swift|kt|sql|sh|ps1|rb|xml|zig|php|dart|lua|proto|cu|cuh|gradle|scala|ipynb|r|m|mm)$/i
const generated = /^(?:build|dist|out|coverage|target|vendor|\.cache|\.next|\.nuxt|__pycache__|\.gradle|\.turbo)$/i
const maxFile = 256 * 1024, maxTotal = 64 * 1024 * 1024, maxCache = 24 * 1024 * 1024
const require = createRequire(import.meta.url)

// Fast declaration hints, not a compiler. Match a bounded line and treat
// comments, generated code and file contents as untrusted input.
const declaration = /^\s*(?:(?:export|default|declare|abstract|static|public|private|internal|protected|override|final|async|pub(?:\([^)]{0,64}\))?|open|data|unsafe|sealed|inline|extern|virtual)\s+)*(?:(?:class|record|interface|enum|struct|trait|namespace|type|protocol|object|module|impl|function\s*\*?|func(?:\s+\([^)]{1,100}\))?|fun|def|fn|let|var|const|sub|macro_rules!)\s+)([\p{L}_$][\p{L}\p{N}_$]*)/u
const typed = /^\s*(?:(?:public|protected|private|internal|static|final|virtual|inline|async|const|extern|abstract)\s+){0,6}[\w:.<>?[\],&*]{1,96}\s+([a-zA-Z_]\w*)\s*\([^;]{0,200}\)\s*(?:const\s*)?(?:\{|=>|throws\b|$)/
const method = /^\s*(?:(?:async|static|get|set|private|public|protected)\s+){0,4}([a-zA-Z_$][\w$]*)\s*\([^;]{0,180}\)\s*(?::\s*[^{};]{1,90})?\s*\{/
function symbols(lines) {
  const items=[]
  for(let n=0;n<lines.length;n++) {
    const s=lines[n].slice(0,512)
    const name=(s.match(declaration) || s.match(method) || s.match(typed))?.[1]
    if(name && !/^(?:if|while|for|switch|catch|return|with|match|else)$/.test(name) &&
        !/^\s*(?:return|new|throw|await)\s/.test(s)) items.push([name,n])
  }
  return items
}

const stamp = s => [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs,s.birthtimeNs].join(':')
const decoder = new TextDecoder('utf8',{fatal:true})
const skipped = reason => ({reason})
async function readChecked(root,path,before,signal,limit=maxFile) {
  // Open only after the usual workspace gate. Compare the opened descriptor
  // with the inspected file, then read at most one more byte than the limit.
  const file=await open(await projectPath(root,path),'r')
  try {
    const info=await file.stat({bigint:true})
    if(!info.isFile() || info.nlink!==1n || info.size>limit || stamp(info)!==stamp(before))return skipped('changed')
    const buf=Buffer.allocUnsafe(Number(info.size)+1)
    let pos=0
    while(pos<buf.length) {
      signal?.throwIfAborted()
      const {bytesRead}=await file.read(buf,pos,buf.length-pos,pos)
      if(!bytesRead)break
      pos+=bytesRead
    }
    if(pos!==Number(info.size) || stamp(await file.stat({bigint:true}))!==stamp(info))return skipped('changed')
    const raw=buf.subarray(0,pos)
    if(raw.includes(0))return skipped('binary')
    try{return {text:decoder.decode(raw)}}catch{return skipped('binary')}
  } finally {await file.close()}
}

function ignored(rules,path,directory) {
  let excluded=false
  for(const {prefix,pattern} of rules) {
    const result=pattern.test(path.slice(prefix.length)+(directory?'/':''))
    if(result.ignored)excluded=true
    if(result.unignored)excluded=false
  }
  return excluded
}
function hit(path,line,safe,term='') {
  // Redact before cropping. Do not start a snippet halfway through a value.
  const at=term ? safe.toLowerCase().indexOf(term) : -1
  return {path,line,text:(at>160?'…'+safe.slice(at-60):safe).trim().slice(0,260)}
}
export function compactMatches(result) {
  return {...result,matches:result.matches.map(m=>m.line ? m.path+':'+m.line+' '+m.text : m.path)}
}

// A workspace-scoped, memory-only index. Recheck the tree, ignore rules and
// metadata on every request. The cache cannot grant access to a file.
export class ProjectIndex {
  #cache = new Map()
  #bytes = 0
  constructor(workspace,runtime) {
    this.workspace=workspace
    this.runtime=runtime
  }
  clear() {this.#cache.clear();this.#bytes=0}

  #remember(path,value) {
    this.#bytes-=this.#cache.get(path)?.cost ?? 0
    this.#cache.delete(path)
    this.#cache.set(path,value)
    this.#bytes+=value.cost
    while(this.#bytes>maxCache || this.#cache.size>12000) {
      const key=this.#cache.keys().next().value
      this.#bytes-=this.#cache.get(key).cost
      this.#cache.delete(key)
    }
  }

  async #rules(base,prefix,parent,signal) {
    const path=prefix+'.gitignore'
    let info
    try{info=await lstat(join(base,path),{bigint:true})}
    catch(e){if(e.code==='ENOENT')return parent;throw e}
    if(!info.isFile() || info.nlink!==1n || info.size>65536n)return null
    const {text}=await readChecked(base,path,info,signal,65536)
    if(text==null)return null
    const rules=text.split(/\r?\n/)
    if(rules.length>2048 || rules.some(line=>line.length>1024))return null
    const {ignore}=require(join(this.runtime,'studio-tools/tools.cjs'))
    return [...parent,{prefix,pattern:ignore({ignorecase:process.platform==='win32'}).add(rules)}]
  }

  async query({query,kind='text',path='.',start=1,limit=40},signal) {
    if(typeof query!=='string' || !query.trim() || query.length>512 ||
       !['text','file','symbol'].includes(kind) ||
       !Number.isSafeInteger(start) || start<1 || start>1000000 ||
       !Number.isSafeInteger(limit) || limit<1 || limit>100)throw Error('搜索参数无效。')
    signal?.throwIfAborted()
    const base=await realpath(this.workspace)
    const scope=await projectPath(base,path)
    const folder=relative(base,scope).split(sep).join('/')
    if(!(await lstat(scope)).isDirectory())throw Error('请选择工作区内的目录。')
    const term=query.trim().toLowerCase()
    const matches=[],excluded={}
    const omit=reason=>{excluded[reason]=(excluded[reason]??0)+1}
    let scanned=0, filesChecked=0, parsed=0, reused=0, bytes=0, count=0
    let limited=false, more=false
    const summary=()=>{
      const next=start+matches.length
      return {kind,filesChecked,parsed,reused,limited:limited || (more && next>1000000),excluded,matches,
        ...(more && next<=1000000?{nextStart:next}:{})}
    }
    const record=m=>{
      if(++count<start)return
      if(matches.length>=limit)more=true
      else matches.push(m)
    }
    const getRules=async(prefix,previous)=>{
      try{return await this.#rules(base,prefix,previous,signal)}
      catch{signal?.throwIfAborted();return null}
    }
    let rootRules=[], prefix=''
    for(const part of folder?folder.split('/'):[]) {
      rootRules=await getRules(prefix,rootRules)
      if(generated.test(part)){omit('generated');return summary()}
      if(!rootRules || ignored(rootRules,prefix+part,true)){
        omit(rootRules?'ignored':'rules');return summary()
      }
      prefix+=part+'/'
    }

    function* matchesIn(path,value) {
      if(kind==='symbol') {
        for(const [name,i] of value.names) if(name.toLowerCase().includes(term))
          yield hit(path,i+1,value.lines[i])
      } else {
        for(let i=0;i<value.lines.length;i++) {
          const line=value.lines[i]
          const at=line.toLowerCase().indexOf(term)
          if(at>=0)yield hit(path,i+1,line,term)
        }
      }
    }
    const visit=async path=>{
      signal?.throwIfAborted()
      try{
        const info=await lstat(join(base,path),{bigint:true})
        if(!info.isFile() || info.nlink!==1n)return skipped('links')
        if(kind==='file'){
          if(!path.toLowerCase().includes(term) && term!=='*')return {items:[]}
          await projectPath(base,path)
          return {items:[hit(path,null,'')]}
        }
        if(info.size>maxFile)return skipped('large')
        if(bytes+Number(info.size)>maxTotal){limited=true;return skipped('budget')}
        bytes+=Number(info.size)
        const key=stamp(info)
        let value=this.#cache.get(path)
        if(value?.key===key){
          await projectPath(base,path)
          reused++
        }else{
          const result=await readChecked(base,path,info,signal)
          if(result.reason)return result
          // Keep line offsets, but never cache a private key block or raw credentials.
          const clean=result.text.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
            key=>'[redacted]'+ '\n'.repeat(key.split('\n').length-1))
          const lines=clean.split(/\r?\n/).map(line=>maskSecrets(line))
          const names=symbols(lines)
          value={lines,names,key,cost:512+result.text.length*2+lines.length*48+names.length*112}
          parsed++
        }
        signal?.throwIfAborted()
        this.#remember(path,value)
        return {items:matchesIn(path,value)}
      }catch{signal?.throwIfAborted();return skipped('unavailable')}
    }
    const dirs=[{prefix,parent:rootRules}]
    for(let d=0;d<dirs.length && !more;d++) {
      signal?.throwIfAborted()
      if(scanned>=24000 || d>=4096 || filesChecked>=12000 || bytes>=maxTotal){limited=true;break}
      const {prefix,parent}=dirs[d]
      let entries=[],rules
      try{
        const absolute=await projectPath(base,prefix||'.')
        rules=await getRules(prefix,parent)
        if(!rules){omit('rules');continue}
        for await (const item of await opendir(absolute)) {
          signal?.throwIfAborted()
          if(++scanned>24000){limited=true;break}
          if(excludedEntry(item.name) || item.name==='.gitignore'){omit('protected');continue}
          if(!item.isDirectory() && !item.isFile()){omit('links');continue}
          if(item.isDirectory() && generated.test(item.name)){omit('generated');continue}
          if(ignored(rules,prefix+item.name,item.isDirectory())){omit('ignored');continue}
          if(item.isFile() && kind!=='file' && !source.test(item.name)){omit('nonSource');continue}
          entries.push(item)
        }
      }catch{signal?.throwIfAborted();omit('unavailable');continue}
      entries.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)
      const files=[]
      for(const item of entries) {
        const p=prefix+item.name
        if(item.isDirectory()){
          if(dirs.length>=4096 || p.split('/').length>=64)limited=true
          else dirs.push({prefix:p+'/',parent:rules})
        }else if(filesChecked+files.length<12000)files.push(p)
        else limited=true
      }
      for(let i=0;i<files.length && !more;i+=12){
        signal?.throwIfAborted()
        const results=await Promise.all(files.slice(i,i+12).map(visit))
        signal?.throwIfAborted()
        filesChecked+=results.length
        for(const result of results) {
          if(result.reason)omit(result.reason)
          else for(const m of result.items){record(m);if(more)break}
          if(more)break
        }
      }
    }
    return summary()
  }
}
