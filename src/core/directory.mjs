import { createHash } from 'node:crypto'
import { directoryNames } from './project.mjs'
import { estimate } from './context.mjs'

// Filter before taking a page. The chat, file panel and @ picker share one
// listing policy. Never return unbounded arrays across IPC or to a model.
export async function directoryPage(root,{path='.',query='',start=1,limit=500,revision,suggest=false}={}) {
  if(typeof query!=='string'||Array.from(query).length>160 ||
    !Number.isSafeInteger(start)||start<1 || !Number.isInteger(limit)||limit<1||limit>500)
    throw Error('Invalid directory page.')
  const needle=query.toLowerCase()
  // Prefer prefixes, and folders within each group. In the @ picker keep
  // only the best few matches per group. It never needs a revision or total.
  const groups=[[],[],[],[]]
  for(const name of await directoryNames(root,path)){
    const key=name.toLowerCase()
    if(!key.includes(needle))continue
    const names=groups[(key.startsWith(needle)?0:2)+(name.endsWith('/')?0:1)]
    if(!suggest)names.push(name)
    else if(names.length<limit || name<names.at(-1)){
      const i=names.findIndex(other=>name<other)
      names.splice(i<0?names.length:i,0,name)
      if(names.length>limit)names.pop()
    }
  }
  if(suggest)return {entries:groups.flat().slice(0,limit)}
  const sorted=groups.flatMap(names=>names.sort())
  const version=createHash('sha256').update(JSON.stringify([needle,sorted])).digest('hex')
  const changed=revision!=null && revision!==version
  if(changed)start=1
  const total=sorted.length
  const entries=sorted.slice(start-1,start-1+limit)
  const next=start+entries.length
  return {entries,start,total,limit,next:next<=total?next:null,revision:version,changed}
}

// A reader belongs to one agent run. Views never silently stitch two different
// directory listings together, even when a file changes the sort order.
export function directoryReader(root) {
  const revisions=new Map()
  return async function list(args,budget,step) {
    const {path='.',query='',start=1,limit}=args
    const key=JSON.stringify([path,query.toLowerCase()])
    const page=await directoryPage(root,{path,query,start,limit,
      revision:start>1?revisions.get(key):undefined})
    if(page.changed)throw Error('Folder contents changed. Start again at 1.')
    const {entries,total}=page
    const all=JSON.stringify(entries)
    if(start===1 && !page.next && estimate(all)<=budget){
      revisions.set(key,page.revision)
      return all
    }
    // A name split at the context limit would be unusable. Choose a whole
    // prefix and return the next 1-based position inside the same result.
    const encode=n=>JSON.stringify({start,total,next_start:start+n<=total?start+n:null,
      entries:entries.slice(0,n)})
    let low=0,high=entries.length
    while(low<high){
      const mid=Math.ceil((low+high)/2)
      if(estimate(encode(mid))<=budget)low=mid
      else high=mid-1
    }
    if(!low && entries.length)throw Error('A file name exceeds this result budget. Narrow the query.')
    const result=encode(low)
    revisions.set(key,page.revision)
    step.listing={path,query,start,total,count:low,revision:page.revision}
    step.excerpt='directory'
    return result
  }
}
