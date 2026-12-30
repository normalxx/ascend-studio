import { randomUUID } from 'node:crypto'
import { open } from 'node:fs/promises'
import { basename } from 'node:path'
import { maxAttachmentBytes } from '../core/file-references.mjs'
import { projectPath } from '../core/project.mjs'
import { displayText } from '../core/privacy.mjs'

const pageBytes = 8192
const changed = '原文件已更改或引用已失效，请重新添加。'
const invalid = '请选择 UTF-8 文本文件。'

// Bound reads before allocating. Include any UTF-8 sequence that starts on this
// page, then skip its continuation bytes at the start of the next page.
async function readText(handle, size, start, length) {
  const bytes = Buffer.alloc(Math.min(size - start, length + 3))
  for (let pos = 0; pos < bytes.length;) {
    const {bytesRead} = await handle.read(bytes, pos, bytes.length - pos, start + pos)
    if (!bytesRead) throw Error(changed)
    pos += bytesRead
  }
  let left = 0, right = Math.min(length, bytes.length)
  const continuation = i => (bytes[i] & 0xc0) === 0x80
  if (start) while (left < 3 && continuation(left)) left++
  while (right < bytes.length && continuation(right)) right++
  const slice = bytes.subarray(left, right)
  if (slice.includes(0)) throw Error(invalid)
  try {
    return new TextDecoder('utf-8', {fatal:true, ignoreBOM:start !== 0}).decode(slice)
  } catch { throw Error(invalid) }
}

// The renderer only gets an opaque, session-bound handle and the chosen text.
// Paging is opt-in. Queued messages and history never read the original again.
export class TextAttachments {
  #sources = new Map()

  async pick(session, path) {
    return this.#read(session, {path, name:basename(path)})
  }

  async workspace(session, name, preview) {
    const path = await projectPath(session.workspace, name)
    return this.#read(session, {path, name, project:true}, 1, preview)
  }

  async page(session, token, page) {
    const source = this.#sources.get(token)
    if (!source || session.id !== source.id || session.workspace !== source.workspace ||
        !Number.isSafeInteger(page) || page < 1 || page > source.pages) throw Error(changed)
    if (source.project && await projectPath(session.workspace, source.name) !== source.path) throw Error(changed)
    return this.#read(session, source, page)
  }

  async #read(session, source, page = 1, preview = false) {
    const {path, name, project} = source
    const handle = await open(path, 'r').catch(() => { throw Error(changed) })
    try {
      const stamp = async () => {
        const stat = await handle.stat({bigint:true})
        if (!stat.isFile() || (project && stat.nlink !== 1n)) throw Error(changed)
        if (stat.size > maxAttachmentBytes) throw Error('单个附件不能超过 100 MB。')
        return {size:Number(stat.size), key:[stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':')}
      }
      const {size,key} = await stamp()
      if (source.key && source.key !== key) throw Error(changed)
      const large = size > 100000
      const read = async (start, length) => {
        const text = await readText(handle, size, start, length)
        return project ? displayText(text) : text
      }
      const text = large ? await read((page - 1) * pageBytes, pageBytes) : await read(0,size)
      // Keep the full indexed preview for search hits and manual selections.
      const full = preview && large && size <= 256 * 1024 ? await read(0,size) : text
      if ((await stamp()).key !== key) throw Error(changed)
      const file = {name,text,size}
      if (large) {
        const pages = Math.ceil(size / pageBytes)
        const token = source.token ?? randomUUID()
        if (!source.token) {
          if (this.#sources.size >= 256) this.#sources.delete(this.#sources.keys().next().value)
          this.#sources.set(token, {...source,id:session.id,workspace:session.workspace,key,pages,token})
        }
        Object.assign(file, {token,page,pages})
      }
      return preview ? {text:full,reference:file} : file
    } finally {
      await handle.close()
    }
  }
}
