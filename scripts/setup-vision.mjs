// Run only on the build machine, never at app launch. An offline copy
// must match the same published model as the pinned download.
import {createHash,randomUUID} from 'node:crypto'
import {mkdir,readFile,writeFile,link,unlink} from 'node:fs/promises'
import {join,resolve} from 'node:path'

const url='https://media.githubusercontent.com/media/opencv/opencv_zoo/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/object_detection_yolox/object_detection_yolox_2022nov.onnx'
const dir=resolve(import.meta.dirname,'../runtime/semantic/model')
const target=join(dir,'yolox.onnx')
const hash='c5c2d13e59ae883e6af3b45daea64af4833a4951c92d116ec270d9ddbe998063'
function verify(bytes) {
  if(bytes.length!==35858002 || createHash('sha256').update(bytes).digest('hex')!==hash)
    throw Error('Invalid YOLOX-S model. Check runtime/semantic/model/yolox.onnx before retrying.')
}
async function download() {
  const response=await fetch(url,{signal:AbortSignal.timeout(120000)})
  if(!response.ok)throw Error('YOLOX-S download failed: '+response.status)
  return Buffer.from(await response.arrayBuffer())
}
await mkdir(dir,{recursive:true})
try {verify(await readFile(target))}
catch(error) {
  if(error.code!=='ENOENT')throw error
  const file=process.argv[2] || process.env.ASCEND_YOLOX_FILE
  const bytes=file?await readFile(file):await download()
  verify(bytes)
  const part=join(dir,randomUUID()+'.part')
  try {
    await writeFile(part,bytes,{flag:'wx'})
    verify(await readFile(part))
    try {await link(part,target)}
    catch(e) {if(e.code!=='EEXIST')throw e}
  } finally {await unlink(part).catch(()=>{})}
  verify(await readFile(target))
}
console.log('Verified local YOLOX-S model')
