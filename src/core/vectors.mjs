import { platform } from '../platform/index.mjs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { createInterface } from 'node:readline'
import { ownedProcess } from './process.mjs'
export const encoderId = 'multilingual-e5-small-q8-f80102d3-v1'
export const digest = (text) =>
  createHash('sha256')
    .update(encoderId + '\0' + text)
    .digest('hex')
    .slice(0, 24)
function decode(b) {
  const buf = Buffer.from(b, 'base64')
  if (buf.length !== 384 * 4) throw Error('语义向量格式错误')
  return new Float32Array(buf.buffer, buf.byteOffset, 384)
}
export function cosine(a, b) {
  const x = decode(a),
    y = decode(b)
  let dot = 0
  for (let i = 0; i < 384; i++) dot += x[i] * y[i]
  return dot
}
export function createEncoder(runtime) {
  let job,
    timer,
    queue = Promise.resolve()
  function close() {
    clearTimeout(timer)
    const old = job
    job = null
    if (old) {
      old.child.stdin.end()
      old.child.kill()
    }
  }
  function execute(texts, signal) {
    signal.throwIfAborted()
    clearTimeout(timer)
    if (!job) {
      const env = Object.fromEntries(
        Object.entries(process.env).filter(([k]) =>
          /^(windir|systemroot|temp|tmp|number_of_processors|systemdrive|localappdata)$/i.test(
            k,
          ),
        ),
      )
      const cwd = join(runtime, 'semantic')
      const j = ownedProcess(
        platform.nodePath(runtime),
        [join(cwd, 'encode.mjs')],
        { cwd, stdio: ['pipe', 'pipe', 'pipe'], env },
      )
      j.child.stdin.on('error', () => {})
      j.child.stderr.resume()
      j.lines = createInterface({ input: j.child.stdout })
      j.finished.then(() => {
        if (job === j) job = null
      })
      job = j
    }
    const j = job
    return new Promise((resolve, reject) => {
      let done = false
      const abort = () => end(null)
      const onLine = (line) => {
        try {
          const rows = JSON.parse(line)
          if (
            rows?.length === texts.length &&
            rows.every((x) => typeof x === 'string' && x.length === 2048)
          )
            return end(rows)
        } catch {}
        abort()
      }
      function end(rows) {
        if (done) return
        done = true
        clearTimeout(timer)
        j.lines.off('line', onLine)
        j.lines.off('close', abort)
        signal.removeEventListener('abort', abort)
        if (!rows) {
          if (job === j) close()
          reject(Error('本地向量模型未能完成编码'))
          return
        }
        timer = setTimeout(close, 90000).unref()
        resolve(rows)
      }
      timer = setTimeout(abort, Math.min(90000, 12000 + texts.length * 350))
      j.lines.once('line', onLine)
      j.lines.once('close', abort)
      signal.addEventListener('abort', abort, { once: true })
      j.child.stdin.write(JSON.stringify(texts) + '\n')
    })
  }
  function encode(texts, signal = new AbortController().signal) {
    if (!texts.length) return Promise.resolve([])
    const next = queue.then(() => execute(texts, signal))
    queue = next.catch(() => {})
    return next
  }
  return { encode, close }
}
