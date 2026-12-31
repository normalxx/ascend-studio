import {crc32} from 'node:zlib'

// Images arrive only as explicit inline user content. No URL dereference,
// filenames, hidden fallbacks or image requests with tool authority.
const maxBytes=5*1024*1024
const png=Buffer.from('89504e470d0a1a0a','hex')

export function validGeometry(w,h){
  return Number.isInteger(w)&&Number.isInteger(h)&&w>=16&&h>=16&&
    w<=4096&&h<=4096&&w*h<=3*1024*1024&&Math.max(w,h)<=16*Math.min(w,h)
}

function pngSize(bytes){
  if(bytes.length<57||!bytes.subarray(0,8).equals(png))throw Error('Invalid PNG')
  const w=bytes.readUInt32BE(16),h=bytes.readUInt32BE(20)
  if(!validGeometry(w,h))throw Error('Unsupported image dimensions')
  let data=false
  for(let pos=8,chunks=0;pos+12<=bytes.length&&++chunks<=4096;){
    const len=bytes.readUInt32BE(pos)
    const end=pos+8+len
    const type=bytes.toString('latin1',pos+4,pos+8)
    if(end+4>bytes.length||crc32(bytes.subarray(pos+4,end))!==bytes.readUInt32BE(end)||
       (pos===8?(type!=='IHDR'||len!==13):type==='IHDR')||['acTL','fcTL','fdAT'].includes(type))
      throw Error('Invalid or animated PNG')
    if(type==='IDAT'&&len)data=true
    if(type==='IEND'){
      if(!len&&data&&end+4===bytes.length)return {w,h}
      break
    }
    pos=end+4
  }
  throw Error('Incomplete PNG')
}

// Require exactly one frame header with declared dimensions. The worker
// checks dimensions again with the same decoder used for pixel loading.
function jpegSize(bytes){
  if(bytes.length<16||bytes.readUInt16BE(0)!==0xffd8||
     bytes.readUInt16BE(bytes.length-2)!==0xffd9)throw Error('Invalid JPEG')
  let size
  for(let pos=2,n=0;pos+4<bytes.length&&++n<=2048;){
    if(bytes[pos++]!==0xff)break
    while(bytes[pos]===0xff)pos++
    if(pos+3>bytes.length)break
    const marker=bytes[pos++],length=bytes.readUInt16BE(pos)
    if(length<2||pos+length>bytes.length-2)break
    if(marker===0xda){
      if(size)return size
      break
    }
    if([0xc0,0xc1,0xc2].includes(marker)){
      if(size||length<8||bytes[pos+2]!==8)break
      const h=bytes.readUInt16BE(pos+3),w=bytes.readUInt16BE(pos+5)
      if(!validGeometry(w,h))throw Error('Unsupported image dimensions')
      size={w,h}
    }else if(!(marker>=0xe0&&marker<=0xef)&&![0xc4,0xdb,0xdd,0xfe].includes(marker))break
    pos+=length
  }
  throw Error('Invalid JPEG frame')
}

export function inspectImage(bytes,expected){
  if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>maxBytes)throw Error('Invalid image size')
  const kind=bytes[0]===0xff?'jpeg':'png'
  if(expected && expected!==kind)throw Error('Image media type mismatch')
  return {kind,...(kind==='png'?pngSize(bytes):jpegSize(bytes))}
}

export function imagePart(part){
  return part?.type==='image_url'||part?.type==='input_image'||part?.image_url!==undefined
}

export function inlineImage(part){
  const url=part.type==='image_url'?part.image_url?.url:part.type==='input_image'?part.image_url:null
  if(typeof url!=='string'||part.text!==undefined||part.file_id!==undefined)
    throw Error('Expected a single inline image')
  const prefix=/^data:image\/(png|jpeg);base64,/.exec(url)
  if(!prefix||url.length-prefix[0].length>4*Math.ceil(maxBytes/3))throw Error('Use an inline PNG or JPEG up to 5 MiB')
  const encoded=url.slice(prefix[0].length)
  const bytes=Buffer.from(encoded,'base64')
  if(bytes.toString('base64')!==encoded)throw Error('Invalid image encoding')
  return {...inspectImage(bytes,prefix[1]),bytes}
}

export function verifyImageTimings(t,image){
  if(image){
    if(!Number.isSafeInteger(t?.image_n)||t.image_n<1||t.image_n>1024||t.image_n>=t.prompt_n||
       t.image_width!==image.w||t.image_height!==image.h||
       t.cache_n||t.disk_n||t.memory_n||t.lookup_max||t.mtp_offered)
      throw Error('Missing or invalid image execution report')
  }else if(t?.image_n||t?.image_width||t?.image_height)throw Error('Unexpected image execution report')
}
