import {closeSync, fstatSync, lstatSync, mkdtempSync, openSync, readSync, readdirSync,
  realpathSync, renameSync, unlinkSync} from 'node:fs'
import {basename, dirname, join} from 'node:path'

// The Windows expert runtime writes beside its executable and changes its
// working directory internally. A helper and a primary can share these paths.
const groups=new Map()
const ignore=()=>{}
function localFile(file) {
  const stat=lstatSync(file,{bigint:true})
  if (stat.isFile() && stat.nlink===1n && realpathSync.native(file)===file) return stat
}
function reserve(folder) {
  const owned=[]
  if (realpathSync.native(folder)!==folder) return owned
  for (const name of ['infflow-adapter.private.log','infflow-native.private.log','infflow-route-policy.log']) {
    const path=join(folder,name)
    try {
      // Never adopt a previous installation's file or a user's existing log.
      const fd=openSync(path,'wx',0o600)
      try { owned.push({path,stat:fstatSync(fd,{bigint:true})}) } finally {closeSync(fd)}
    } catch {}
  }
  return owned
}
function summary(file) {
  if (!localFile(file)) return false
  const fd=openSync(file,'r')
  try {
    const buffer=Buffer.alloc(2048)
    const n=readSync(fd,buffer,0,buffer.length,0)
    const row=JSON.parse(buffer.toString('utf8',0,n).split('\n',1)[0])
    return row.engine==='infflow' && typeof row.event==='string' && Number.isInteger(row.time_unix_s)
  } finally {closeSync(fd)}
}
export function trackNativeLogs(host,logDir) {
  let root
  try {root=realpathSync.native(dirname(host))} catch {return ignore}
  if (basename(host)!=='ascend-server.exe') return ignore
  const logs=join(root,'logs')
  let group=groups.get(root)
  if (!group) {
    let existing
    try {existing=new Set(readdirSync(logs).map(s=>s.toLowerCase()))}
    catch (error) {if (error.code==='ENOENT') existing=new Set()}
    let files=[]
    try {files=reserve(join(root,'engines','infflow'))} catch {}
    group={existing,files,count:0}
    groups.set(root,group)
  }
  group.count++
  let finished=false
  return pid=>{
    if (finished) return
    finished=true
    // Only the sanitized, per-process event stream belongs in user diagnostics.
    if (Number.isSafeInteger(pid) && pid>0) {
      const name='infflow-'+pid+'.log'
      const file=join(logs,name)
      try {
        if (group.existing && !group.existing.has(name) && summary(file)) {
          const destination=mkdtempSync(join(realpathSync.native(logDir),'native-'))
          renameSync(file,join(destination,name))
        }
      } catch {} // Never fail a model request on a locked file or a read-only volume.
    }
    if (--group.count) return
    groups.delete(root)
    for (const {path,stat} of group.files) {
      try {
        const file=localFile(path)
        if (file && file.ino===stat.ino && file.dev===stat.dev && file.birthtimeNs===stat.birthtimeNs)
          unlinkSync(path)
      } catch {}
    }
  }
}
