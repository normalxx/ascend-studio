import {open} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {projectPath} from './project.mjs'

const maxBytes=100*1024*1024
const changed='文件已变化，请从头重新读取。'
const invalid='文件读取范围或续读位置无效，请重新读取。'

// Keep the normal edit path and its 256 KiB limit independent. A read-only
// page needs the revision and line count, but only a window of decoded text.
// 6500 tokens fit in 19500 UTF-16 units. A combined link can span 48 pages.
export async function readSource(workspace,path,range,signal) {
  signal?.throwIfAborted()
  const handle=await open(await projectPath(workspace,path),'r')
  try {
    const stamp=async()=>{
      const s=await handle.stat({bigint:true})
      if(!s.isFile()||s.size>maxBytes)throw Error('仅支持 100 MiB 内的 UTF-8 文本。')
      if(s.nlink>1n)throw Error('不允许访问链接文件。')
      return {size:Number(s.size),key:[s.size,s.mtimeNs,s.ctimeNs].join(':')}
    }
    const {size,key}=await stamp()
    const small=size<=256*1024
    const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true})
    const hash=createHash('sha256'), bytes=Buffer.allocUnsafe(65536)
    const start=range.start??1
    let total=1,length=0,from=range.from??(start===1?0:undefined),to
    let text='',offset=0,previous='',privateKey=false
    const window=Math.max(32768,range.to===undefined?0:range.to-from)
    if(!Number.isSafeInteger(window)||window>1048576)throw Error(invalid)
    for(let pos=0;pos<size;){
      signal?.throwIfAborted()
      const {bytesRead}=await handle.read(bytes,0,Math.min(bytes.length,size-pos),pos)
      if(!bytesRead)throw Error(changed)
      pos+=bytesRead
      const raw=bytes.subarray(0,bytesRead)
      if(raw.includes(0))throw Error('跳过二进制文件。')
      const chunk=decoder.decode(raw,{stream:pos<size})
      if(small){text+=chunk;continue}
      hash.update(raw)
      // A private key may have started arbitrarily far before this window.
      if(/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(previous.slice(-128)+chunk))privateKey=true
      for(let i=chunk.indexOf('\n');i>=0;i=chunk.indexOf('\n',i+1)){
        if(total===range.end)to=length+i-((i?chunk[i-1]:previous.at(-1))==='\r'?1:0)
        total++
        if(total===start && from===undefined)from=length+i+1
      }
      if(from!==undefined && from<=length+chunk.length && length<from+window+8192){
        // Retain neighboring text so redaction also sees matches crossing a page.
        if(!text){
          offset=Math.max(0,from-8192)
          if(offset<length)text=previous.slice(offset-length)
        }
        text+=chunk.slice(Math.max(0,offset-length),from+window+8192-length)
      }
      length+=chunk.length
      previous=chunk
    }
    if((await stamp()).key!==key)throw Error(changed)
    if(small)return text
    return {text,offset,version:hash.digest('hex'),length,from,to:to??length,total,privateKey}
  } finally {
    await handle.close()
  }
}
