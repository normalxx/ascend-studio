// Isolated, local object detection for one selected Windows client area.
// Only fixed-size BGR frames arrive over stdin. No network or image files.
import ort from 'onnxruntime-node'
import {readFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {once} from 'node:events'

const weights=await readFile(new URL('./model/yolox.onnx',import.meta.url))
if(createHash('sha256').update(weights).digest('hex')!=='c5c2d13e59ae883e6af3b45daea64af4833a4951c92d116ec270d9ddbe998063')
  throw Error('Unexpected detector model')
const detector=await ort.InferenceSession.create(weights,{intraOpNumThreads:4,interOpNumThreads:1})
const labels=('person,bicycle,car,motorcycle,airplane,bus,train,truck,boat,traffic light,fire hydrant,stop sign,parking meter,bench,'+
  'bird,cat,dog,horse,sheep,cow,elephant,bear,zebra,giraffe,backpack,umbrella,handbag,tie,suitcase,frisbee,skis,snowboard,'+
  'sports ball,kite,baseball bat,baseball glove,skateboard,surfboard,tennis racket,bottle,wine glass,cup,fork,knife,spoon,bowl,'+
  'banana,apple,sandwich,orange,broccoli,carrot,hot dog,pizza,donut,cake,chair,couch,potted plant,bed,dining table,toilet,tv,'+
  'laptop,mouse,remote,keyboard,cell phone,microwave,oven,toaster,sink,refrigerator,book,clock,vase,scissors,teddy bear,hair drier,toothbrush').split(',')
const side=640, pixels=side*side
function duplicate(a,b) {
  const w=Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x)
  const h=Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y)
  return w>0 && h>0 && w*h>0.48*(a.w*a.h+b.w*b.h-w*h)
}
async function detect(frame) {
  const input=new Float32Array(3*pixels)
  for(let i=0;i<pixels;i++){
    input[i]=frame[3*i+2]
    input[i+pixels]=frame[3*i+1]
    input[i+2*pixels]=frame[3*i]
  }
  const {output}=await detector.run({images:new ort.Tensor('float32',input,[1,3,side,side])})
  const raw=output.data,candidates=[]
  let offset=0
  for(const stride of [8,16,32]) {
    const width=side/stride
    for(let i=0;i<width*width;i++,offset+=85) {
      const object=raw[offset+4]
      if(object<0.5)continue
      let cls=-1,score=0.5
      for(let c=0;c<80;c++){
        const prob=object*raw[offset+5+c]
        if(prob>score){cls=c;score=prob}
      }
      if(cls<0)continue
      const cx=(i%width+raw[offset])*stride,cy=(Math.floor(i/width)+raw[offset+1])*stride
      const rx=Math.exp(raw[offset+2])*stride/2,ry=Math.exp(raw[offset+3])*stride/2
      const x=Math.max(0,Math.round(cx-rx)),y=Math.max(0,Math.round(cy-ry))
      const w=Math.min(side,Math.round(cx+rx))-x,h=Math.min(side,Math.round(cy+ry))-y
      if(w>=10 && h>=10)candidates.push({name:labels[cls],score,x,y,w,h})
    }
  }
  const keep=[]
  for(const item of candidates.sort((a,b)=>b.score-a.score)){
    if(!keep.some(n=>duplicate(n,item))) keep.push(item)
    if(keep.length>64)throw Error('Too many targets')
  }
  return keep
}
// A second view can reveal that the small, highest-ranked target was
// misclassified. Limit to one extra inference per frame, never invent a
// click target from the zoom alone. Discard conflicting overlapping labels.
async function verifySmall(frame,items) {
  // Apply the stricter acquisition threshold in the bridge. Keep plausible
  // duplicates here so the tracker can reject ambiguous matches.
  const small=o=>Math.max(o.w,o.h)<260
  const reliable=items.filter(o=>o.score>=0.65)
  const focus=reliable.find(small)
  if(!focus)return reliable
  const scale=2,span=side/scale
  const origin=n=>Math.max(0,Math.min(side-span,Math.round(n-span/2)))
  const left=origin(focus.x+focus.w/2),top=origin(focus.y+focus.h/2)
  const zoom=Buffer.alloc(frame.length)
  for(let y=0;y<side;y++) for(let x=0;x<side;x++) {
    const from=3*((top+(y>>1))*side+left+(x>>1)),to=3*(y*side+x)
    zoom[to]=frame[from]
    zoom[to+1]=frame[from+1]
    zoom[to+2]=frame[from+2]
  }
  const closer=(await detect(zoom)).map(o=>({name:o.name,x:left+o.x/scale,
    y:top+o.y/scale,w:o.w/scale,h:o.h/scale}))
  return reliable.filter(o=>!closer.some(other=>other.name!==o.name&&duplicate(o,other)))
}
const frame=Buffer.alloc(pixels*3)
let received=0
for await(const chunk of process.stdin) {
  if(chunk.length>frame.length-received) throw Error('Invalid window frame')
  received+=chunk.copy(frame,received)
  if(received!==frame.length)continue
  const result=await verifySmall(frame,await detect(frame))
  received=0
  frame.fill(0)
  if(!process.stdout.write(JSON.stringify(result)+'\n'))await once(process.stdout,'drain')
}
await detector.release()
