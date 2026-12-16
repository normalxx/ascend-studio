import { exclusiveTarget } from '../core/exclusive.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { ownedProcess } from '../core/process.mjs'
import { readModelProfile } from './gguf.mjs'
import { platform } from '../platform/index.mjs'

export async function inspectMtp(path) {
  const profile = await readModelProfile(path)
  if (!profile.draft || profile.shards !== 1)
    throw Error('请选择 Qwen4-35B-A3B 独立 MTP GGUF。')
  return profile
}

async function inspectCache(dir) {
  const files = ['dense.txt','dense.bin','experts.txt','experts.ascend','experts.bin']
  const info = await Promise.all(files.map(name => lstat(join(dir,name), {bigint:true})))
  if (!info.every(s=>s.isFile() && s.size > 0n) || info[3].size !== 452988928n ||
      info[3].ino !== info[4].ino || info[3].dev !== info[4].dev)
    throw Error('MTP cache is incomplete')
  return JSON.stringify(info.map(s=>[s.size,s.mtimeNs,s.ino].map(String)))
}

// Validate all files before publishing the directory. Never reuse another
// model's draft or keys from older pack layouts.
export async function prepareMtp({runtime, state, path, signal, launch = ownedProcess, converter = platform.mtpConverter}) {
  const profile = await inspectMtp(path)
  const hash = createHash('sha256').update('ascend-qwen4-mtp-v1')
  for await (const chunk of createReadStream(profile.path,{signal, highWaterMark:2**20})) hash.update(chunk)
  const root = join(state,'cache','qwen4-mtp')
  const directory = join(root,hash.digest('hex'))
  await mkdir(root,{recursive:true})
  return exclusiveTarget(directory,()=>prepareCache({runtime,profile,root,directory,signal,launch,converter}))
}

async function prepareCache({runtime,profile,root,directory,signal,launch,converter}) {
  signal.throwIfAborted()
  const existing = await lstat(directory).catch(e=>{ if(e.code!=='ENOENT') throw e })
  if (existing) {
    if (!existing.isDirectory()) throw Error('MTP cache verification failed')
    try {
      if (await readFile(join(directory,'ready'),'utf8') === await inspectCache(directory))
        return directory
    } catch (error) {
      if (error.code && error.code !== 'ENOENT') throw error
    }
  }
  const helper = converter?.(runtime)
  if (!helper || !(await stat(helper).catch(()=>null))?.isFile())
    throw Error('缺少 Ascend MTP 转换组件，请关闭 MTP 或安装配套运行时。')
  const temp = join(root,randomUUID()+'.part')
  try {
    signal.throwIfAborted()
    const job = launch(helper,[profile.path,temp],{cwd:dirname(helper)})
    job.child.stdout.resume()
    job.child.stderr.resume()
    const abort = () => job.child.kill()
    signal.addEventListener('abort',abort,{once:true})
    const timeout = setTimeout(abort, 300000)
    const result = await job.finished.finally(()=>{
      clearTimeout(timeout)
      signal.removeEventListener('abort',abort)
    })
    signal.throwIfAborted()
    if (result.code !== 0) throw Error('MTP 转换失败，请检查文件、磁盘空间和 NTFS 支持。')
    await writeFile(join(temp,'ready'), await inspectCache(temp), {flag:'wx'})
    signal.throwIfAborted()
    // Only replace a corrupt cache after the replacement is complete.
    const backup = join(root,randomUUID()+'.invalid')
    if (existing) await rename(directory,backup)
    try { await rename(temp,directory) }
    catch (error) {
      if (existing) await rename(backup,directory)
      throw error
    }
    if (existing) await rm(backup,{recursive:true,force:true,maxRetries:4}).catch(()=>{})
    return directory
  } catch (error) {
    await rm(temp,{recursive:true,force:true,maxRetries:6,retryDelay:100})
    throw error
  }
}
