import { createHash } from 'node:crypto'
import { estimate } from './context.mjs'
import { displayText } from './privacy.mjs'
import { validReadRange } from '../tools/arguments.mjs'
import { readSource } from './read-source.mjs'

const revision=source=>typeof source==='string'?createHash('sha256').update(source).digest('hex'):source.version
const cost=text=>estimate(JSON.stringify(text))

// Prefer complete lines. A single line can itself be larger than the window.
// Offsets are in the original UTF-16 string and never cross a CRLF or surrogate pair.
function prefix(text,room) {
  if(text.length<=room*3 && cost(text)<=room)return text
  let lo=0,hi=Math.min(text.length,room*3)
  while(lo<hi) {
    const mid=Math.ceil((lo+hi)/2)
    if(cost(text.slice(0,mid))<=room)lo=mid
    else hi=mid-1
  }
  const boundary=text.lastIndexOf('\n',lo-1)
  if(boundary>=0)return text.slice(0,boundary+1)
  if(/[\uD800-\uDBFF]/.test(text[lo-1])||text[lo-1]==='\r'&&text[lo]==='\n')lo--
  return text.slice(0,lo)
}

// Only the current run can continue a read. Store coordinates, never another
// copy of the file, and recheck the source on every page.
export function fileReads() {
  const pages=new Map()
  function accepts(args) {
    if(!validReadRange(args))return false
    if(args.cursor===undefined)return true
    // Some models repeat the original bounds. Accept those only when they
    // match the reviewed request. Never let them change the stored range.
    const page=pages.get(args.cursor)
    return !!page && page.path===args.path &&
      (args.start===undefined||args.start===page.first) &&
      (args.end===undefined||args.end===page.end)
  }
  async function load(workspace,args,signal) {
    if(!accepts(args))throw Error('文件读取范围或续读位置无效，请重新读取。')
    const page=pages.get(args.cursor)
    return readSource(workspace,args.path,page?{from:page.from}:{start:args.start,end:args.end},signal)
  }
  function read(args,source,budget) {
    if(!accepts(args))throw Error('文件读取范围或续读位置无效，请重新读取。')
    const {path,cursor}=args,prev=pages.get(cursor)
    const version=revision(source)
    if(prev&&prev.version!==version)throw Error('文件已变化，请从头重新读取。')
    const small=typeof source==='string'
    const total=prev?.total??(small?source.split('\n').length:source.total)
    const start=prev?.start??args.start??1
    if(start>total)throw Error('起始行超出文件范围。')
    let from=prev?.from??source.from??0,to=prev?.to??source.to??source.length
    if(!prev&&small){
      for(let i=1;i<start;i++)from=source.indexOf('\n',from)+1
      if(args.end<total){
        to=from-1
        for(let i=start;i<=args.end;i++)to=source.indexOf('\n',to+1)
        if(source[to-1]==='\r')to--
      }
    }
    if(!Number.isFinite(budget)||budget<96)throw Error('文件片段超出可用上下文。')
    const text=small?source.slice(from,to):source.text.slice(from-source.offset,to-source.offset)
    const end=prev?.end??args.end
    const more=end<total
    let hint=more?'[Requested range ends at line '+end+' of '+total+'. For later lines set start='+(end+1)+' without cursor.]\n':
      prev?'[Final page. End of file at line '+total+'.]\n':''
    let chunk=prefix(text,budget-cost(hint)-1)
    const partial=from+chunk.length<to
    if(partial){
      const next=pages.size+1
      hint='[Partial. Continue read_file with the same path and cursor='+next+' only. Omit start and end.]\n'
      chunk=prefix(text,budget-cost(hint)-1)
      if(!chunk)throw Error('文件片段超出可用上下文。')
      const continued={path,version,total,from:from+chunk.length,to,
        first:prev?.first??start,end:prev?.end??args.end,
        start:start+chunk.split('\n').length-1}
      const prior=[...pages].find(([,p])=>p.path===path&&p.version===version&&
        p.from===continued.from&&p.to===to&&p.first===continued.first&&p.end===continued.end)
      if(prior)hint=hint.replace('cursor='+next,'cursor='+prior[0])
      else pages.set(next,continued)
    }
    const last=start+chunk.replace(/\n$/,'').split('\n').length-1
    return {text:hint+chunk,chunk,reference:{path,version,start,last,total,from,to:from+chunk.length,
      partial,continued:!!prev}}
  }
  return {load,read,accepts,get paged(){return pages.size>0}}
}

export async function inspectProjectRead(workspace,path,ref){
  const {from,to}=ref
  if(path!==ref.path||!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from<0||to<from)
    throw Error('文件读取范围或续读位置无效，请重新读取。')
  return inspectRead(await readSource(workspace,path,{from,to}),ref)
}

export function inspectRead(source,ref) {
  let {from,to,version}=ref
  if(version!==revision(source))return {changed:true}
  if(!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from<0||to<from||to>source.length)
    throw Error('文件读取范围或续读位置无效，请重新读取。')
  const large=typeof source!=='string'
  if(large){
    // Never start a display mask in the middle of an unbounded token (e.g.
    // a long password that began before our lookbehind window).
    if(source.privateKey || (source.offset && !/\s/.test(source.text.slice(0,from-source.offset))))
      return {redacted:true}
    from-=source.offset
    to-=source.offset
    if(from<0||to>source.text.length)throw Error('文件读取范围或续读位置无效，请重新读取。')
    source=source.text
  }
  const text=displayText(source)
  // A redaction spanning the selection boundary can shift both offsets.
  // Only return a highlight when the independently masked slices agree.
  const before=displayText(source.slice(0,from)),excerpt=displayText(source.slice(from,to))
  if(before+excerpt+displayText(source.slice(to))!==text)return {redacted:true}
  if(large)return {text:excerpt,from:0,to:excerpt.length}
  return {text,from:before.length,to:before.length+excerpt.length}
}
