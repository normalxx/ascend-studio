import {deflateSync,crc32} from 'node:zlib'

const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32BE(n);return b}
const chunk=(kind,data=Buffer.alloc(0))=>{
  const bytes=Buffer.concat([Buffer.from(kind),data])
  return Buffer.concat([u32(data.length),bytes,u32(crc32(bytes))])
}
const png=(width=64,height=32,extra=[])=>Buffer.concat([
  Buffer.from('89504e470d0a1a0a','hex'),
  chunk('IHDR',Buffer.concat([u32(width),u32(height),Buffer.from([8,2,0,0,0])])),
  ...extra,chunk('IDAT',deflateSync(Buffer.alloc((64*3+1)*32))),chunk('IEND')])

export {png,chunk}
