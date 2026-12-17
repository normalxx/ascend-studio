import { exclusiveTarget } from '../core/exclusive.mjs'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { link, lstat, mkdir, rename, statfs, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'

const reserve = 512 * 2 ** 20
const segment = 512 * 2 ** 20
const fail = message => { throw Error(message) }

async function entry(path, directory = false) {
  const info = await lstat(path).catch(e => {
    if (e.code !== 'ENOENT') throw e
  })
  if (info && (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1))
    fail('conflict')
  return info?.size
}

export async function inventory(folder, parts) {
  const size = parts.reduce((sum,p) => sum + p.size, 0)
  let saved = 0, complete = true
  try {
    await entry(folder, true)
    for (const part of parts) {
      const path = join(folder, part.name)
      const final = await entry(path)
      const partial = await entry(path + '.part')
      if ((final != null && final !== part.size) || partial > part.size) fail('conflict')
      saved += final ?? partial ?? 0
      complete &&= final != null
    }
    return {size, saved, complete, required: size === saved ? 0 : size - saved + reserve}
  } catch {
    return {size, saved: 0, required: 0, conflict: true}
  }
}

function trusted(url, origin) {
  const {protocol, hostname, port, username, password} = url
  const cdn = ['cas-bridge.xethub.hf.co','cdn-lfs.hf.co','cdn-lfs.huggingface.co',
    'cdn-lfs-us-1.hf.co','cdn-lfs-eu-1.hf.co']
  if (protocol !== 'https:' || port || username || password ||
      !['huggingface.co','hf-mirror.com'].includes(origin) ||
      (hostname !== origin && !cdn.includes(hostname))) fail('source')
}

async function request(part, start, end, signal, fetcher) {
  let url = new URL(part.url)
  const origin = url.hostname
  for (let redirect = 0; redirect < 6; redirect++) {
    trusted(url, origin)
    const response = await fetcher(url, {
      redirect: 'manual', signal, credentials: 'omit',
      headers: { Range: `bytes=${start}-${end}`, 'Accept-Encoding': 'identity' },
    })
    const range = response.headers.get('content-range')
    if (response.status === 206 && range === `bytes ${start}-${end}/${part.size}` ||
        response.status === 200 && !start && end === part.size - 1) return response
    await response.body?.cancel()
    if (response.status >= 300 && response.status < 400 && response.headers.has('location')) {
      url = new URL(response.headers.get('location'), url)
      continue
    }
    if (response.status === 429 || response.status >= 500) fail('network')
    fail('source')
  }
  fail('source')
}

async function receive(part, path, offset, signal, fetcher, progress) {
  let retries = 0
  while (offset < part.size) {
    signal.throwIfAborted()
    const end = Math.min(offset + segment, part.size) - 1
    const timeout = new AbortController()
    const combined = AbortSignal.any([signal, timeout.signal])
    const timer = setTimeout(() => timeout.abort(), 60000)
    try {
      const response = await request(part, offset, end, combined, fetcher)
      await pipeline(response.body, async function* (stream) {
        for await (const bytes of stream) {
          timer.refresh()
          if (offset + bytes.length > end + 1) fail('source')
          offset += bytes.length
          progress(offset)
          yield bytes
        }
      }, createWriteStream(path, {flags: 'a'}), {signal: combined})
      if (offset !== end + 1) fail('network')
      retries = 0
    } catch (error) {
      signal.throwIfAborted()
      if (error.message === 'source') throw error
      if (error.code === 'ENOSPC') fail('disk')
      // Resume only at an offset confirmed on disk.
      if (++retries > 2 || (await entry(path) ?? 0) !== offset) fail('network')
      await delay(1000 * retries, undefined, {signal})
    } finally {
      clearTimeout(timer)
    }
  }
}

async function publish(temp, destination) {
  // Hard links atomically refuse collisions on NTFS. Removable exFAT volumes
  // may lack links, so check for a concurrent destination before renaming.
  try {
    await link(temp, destination)
  } catch (e) {
    if (!['EPERM','ENOTSUP','ENOSYS','EINVAL'].includes(e.code) ||
        await entry(destination) != null) fail('conflict')
    return rename(temp, destination)
  }
  await unlink(temp)
}

export async function downloadModel(model, directory, {
  signal = new AbortController().signal, fetcher = fetch, progress = () => {},
} = {}) {
  const folder = join(directory, model.id)
  await mkdir(folder, {recursive:true})
  if (await entry(folder,true) == null) fail('conflict')
  return exclusiveTarget(join(folder,'.download'), async () => {
    signal.throwIfAborted()
    const state = await inventory(folder, model.parts)
    if (state.conflict) fail('conflict')
    const disk = await statfs(folder)
    if (disk.bavail * disk.bsize < state.required) fail('disk')
    return downloadParts(model,folder,signal,fetcher,progress,state)
  })
}

async function downloadParts(model,folder,signal,fetcher,progress,state) {
  const paths = []
  let done = 0
  for (const part of model.parts) {
    signal.throwIfAborted()
    const path = join(folder, part.name)
    const temp = path + '.part'
    const exists = await entry(path) != null
    const digest = createHash('sha256')
    const report = (phase, bytes) => progress({phase, part: paths.length + 1,
      bytes: done + bytes, total: state.size})
    if (!exists) {
      const offset = await entry(temp) ?? 0
      report('receiving',offset)
      await receive(part,temp,offset,signal,fetcher,n=>report('receiving',n))
    }
    // Verify the actual closed file, including the resumed prefix, before any
    // final name is visible. A valid network stream cannot certify disk bytes.
    const file = exists ? path : temp
    let checked = 0
    report('checking',0)
    if (await entry(file) !== part.size) fail('conflict')
    for await (const bytes of createReadStream(file,{signal,highWaterMark:2**20})) {
      digest.update(bytes)
      checked += bytes.length
      report('checking',checked)
    }
    signal.throwIfAborted()
    if (checked !== part.size || await entry(file) !== part.size) fail('conflict')
    if (digest.digest('hex') !== part.sha256) {
      if (exists) fail('conflict')
      await unlink(temp)
      fail('checksum')
    }
    if (!exists) await publish(temp, path)
    paths.push(path)
    done += part.size
  }
  return paths
}
