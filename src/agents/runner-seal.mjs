import {execFile} from 'node:child_process'
import {randomBytes,hkdfSync,createCipheriv,createDecipheriv} from 'node:crypto'
import {join} from 'node:path'

const tag=Buffer.from('ASCS01')
const unavailable=()=>Error('Local session key unavailable. Check the user profile or ASCEND_AGENT_SESSION_KEY.')
const invalid=()=>Error('Invalid local session or session key. Use another name or --forget-session.')
function decode(value){
  const data=Buffer.from(value,'base64')
  if(data.length!==32||data.toString('base64')!==value)throw unavailable()
  return data
}

async function windowsKey(runtime,wrapped){
  if(process.platform!=='win32'||!runtime)throw unavailable()
  // No shell, key in argv, inherited provider credentials or project DLL path.
  const cwd=join(runtime,'ascend')
  const env=Object.fromEntries(Object.entries(process.env)
    .filter(([k])=>/^(systemroot|windir|temp|tmp|userprofile|appdata|localappdata)$/i.test(k)))
  const raw=await new Promise((resolve,reject)=>{
    const child=execFile(join(cwd,'ascend-desktop.exe'),['--session-key'],
      {cwd,env,windowsHide:true,maxBuffer:8192,timeout:10000,encoding:'utf8'},
      (error,output)=>error?reject(unavailable()):resolve(output))
    child.stdin.on('error',()=>{})
    child.stdin.end(wrapped.toString('base64')+'\n')
  })
  const [sealed,key,...rest]=raw.trim().split(/\r?\n/)
  if(rest.length||!key||!sealed||sealed.length>4096)throw unavailable()
  const box=Buffer.from(sealed,'base64')
  if(!box.length||box.toString('base64')!==sealed||(wrapped.length&&!wrapped.equals(box)))throw invalid()
  return {master:decode(key),box}
}

// Use the platform's current user protection or an explicitly configured
// 32-byte local key. No plaintext fallback. Bind the ciphertext to this
// session and separate the transcript and graph-cache encryption keys.
export async function openEnvelope({runtime,secret,scope,bytes}){
  let length=0
  if(bytes){
    if(bytes.length<37||!bytes.subarray(0,6).equals(tag))throw invalid()
    length=bytes.readUInt16LE(6)
    if(length>3072||bytes.length<37+length)throw invalid()
  }
  const wrapped=bytes?.subarray(8,8+length)??Buffer.alloc(0)
  const external=bytes?length===0:secret!=null
  if(external&&!secret)throw unavailable()
  const {box,master}=external?{box:wrapped,master:decode(secret)}:await windowsKey(runtime,wrapped)
  const derive=purpose=>Buffer.from(hkdfSync('sha256',master,Buffer.from(scope),purpose,32))
  const key=derive('ascend-session-v1'),graph=derive('ascend-graph-v1')
  master.fill(0)
  const header=Buffer.alloc(8+box.length)
  tag.copy(header)
  header.writeUInt16LE(box.length,6)
  box.copy(header,8)
  const aad=Buffer.concat([header,Buffer.from(scope)])
  function open(){
    try{
      const body=bytes.subarray(header.length)
      const cipher=createDecipheriv('aes-256-gcm',key,body.subarray(0,12))
      cipher.setAAD(aad)
      cipher.setAuthTag(body.subarray(12,28))
      return Buffer.concat([cipher.update(body.subarray(28)),cipher.final()])
    }catch{throw invalid()}
  }
  function seal(value){
    const iv=randomBytes(12)
    const cipher=createCipheriv('aes-256-gcm',key,iv)
    cipher.setAAD(aad)
    const data=Buffer.concat([cipher.update(value),cipher.final()])
    return Buffer.concat([header,iv,cipher.getAuthTag(),data])
  }
  return {open,seal,graph,close(){key.fill(0);graph.fill(0)}}
}
