import { Script } from 'node:vm'
import { createHash, randomUUID } from 'node:crypto'
import {
  readFile,
  realpath,
  stat,
  lstat,
  readdir,
  writeFile,
  mkdir,
  rename,
  unlink,
} from 'node:fs/promises'
import { resolve, relative, join, dirname, sep, isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'
const hash = (text) => createHash('sha256').update(text).digest('hex')
const omitted =
  /^(?:\.git|\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.env(?:\..*)?|\.npmrc|\.netrc|node_modules|[a-z0-9_-]+-data|\.venv|.*\.(?:pfx|pem|key|p12)|id_rsa|id_ed25519)$/i
const max = 256 * 1024
export async function projectPath(workspace, path, create = false) {
  const base = await realpath(workspace)
  if (
    typeof path !== 'string' ||
    !path ||
    isAbsolute(path) ||
    path.includes(':') ||
    /[\0-\x1F]/.test(path)
  )
    throw Error('请使用工作区相对路径。')
  let abs = base
  for (const part of path.split(/[\\/]/)) {
    if (!part || part === '.') continue
    if (
      part === '..' ||
      omitted.test(part) ||
      /[. ]$/.test(part) ||
      /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part)
    )
      throw Error('路径不在可用范围内。')
    abs = join(abs, part)
    const info = await lstat(abs).catch((e) => {
      if (create && e.code === 'ENOENT') return null
      throw e
    })
    if (
      info &&
      (info.isSymbolicLink() || (!info.isDirectory() && info.nlink > 1))
    )
      throw Error('不允许访问链接文件。')
    if (info) {
      const rel = relative(base, await realpath(abs))
      if (
        isAbsolute(rel) ||
        rel === '..' ||
        rel.startsWith('..' + sep) ||
        rel.split(sep).some((p) => omitted.test(p))
      )
        throw Error('路径超出工作区。')
    }
  }
  return abs
}
async function textAt(file) {
  const s = await stat(file)
  if (!s.isFile() || s.size > max)
    throw Error('仅支持 256 KiB 内的 UTF-8 文本。')
  const raw = await readFile(file)
  if (raw.includes(0)) throw Error('跳过二进制文件。')
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw)
}
export async function readProject(root, path) {
  return textAt(await projectPath(root, path))
}
export async function directoryNames(root, path = '.') {
  const entries = await readdir(await projectPath(root, path), {
    withFileTypes: true,
  })
  return entries
    .filter((e) => (e.isFile() || e.isDirectory()) && !omitted.test(e.name) &&
      !/[\x00-\x1f:\\/]|[. ]$/.test(e.name))
    .map((e) => e.name + (e.isDirectory() ? '/' : ''))
}

export async function browse(root, path = '.') {
  return (await directoryNames(root,path)).sort().slice(0,500)
}
export async function search(root, query, signal) {
  if (typeof query !== 'string' || !query) throw Error('请指定搜索文本。')
  const todo = ['.'],
    found = []
  let n = 0
  while (todo.length && n < 800 && found.length < 80) {
    const dir = todo.shift()
    for (const file of await browse(root, dir).catch(() => [])) {
      signal?.throwIfAborted()
      const path = dir === '.' ? file : dir + file
      if (file.endsWith('/')) {
        if (todo.length < 400) todo.push(path)
        continue
      }
      if (++n > 800 || found.length >= 80) break
      if (
        !/\.(?:[cm]?[jt]sx?|py|go|cs|css|java|rs|cpp|c|h|md|txt|json|yaml|toml|yml|html|vue|swift|kt|sql|sh|ps1|tsx|rb|xml)$/i.test(
          file,
        )
      )
        continue
      const text = await readProject(root, path).catch(() => null)
      if (!text) continue
      for (const [i, line] of text.split('\n').entries())
        if (line.toLowerCase().includes(query.toLowerCase())) {
          found.push(path + ':' + (i + 1) + ' ' + line.trim().slice(0, 260))
          if (found.length === 80) break
        }
    }
  }
  return {
    filesChecked: Math.min(800, n),
    limited: n >= 800 || found.length >= 80 || !!todo.length,
    matches: found,
  }
}
async function previous(file) {
  return textAt(file).catch((e) => {
    if (e.code === 'ENOENT') return null
    throw e
  })
}
async function atomic(file, before, after) {
  const tmp = file + '.' + randomUUID() + '.studio-tmp'
  if (before === null) {
    await writeFile(file, after, { flag: 'wx' })
    return
  }
  await writeFile(tmp, after, { flag: 'wx' })
  try {
    if ((await previous(file)) !== before)
      throw Error('文件已有后续修改，已取消操作。')
    await rename(tmp, file)
  } finally {
    await unlink(tmp).catch(() => {})
  }
}
// Compile classic inline scripts without evaluating model-generated code.
export function checkHtml(content) {
  let part = 0
  for (const m of content.matchAll(
    /<!--[\s\S]*?-->|<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi,
  )) {
    if (!m[2]?.trim() || /\bsrc\s*=/i.test(m[1])) continue
    const type = m[1].match(/\btype\s*=\s*['"]?([^'"\s>]+)/i)?.[1]
    if (type && !/^(?:application|text)\/(?:java|ecma)script$/i.test(type))
      continue
    const name = 'inline-' + ++part + '.js'
    try {
      new Script(m[2], { filename: name })
    } catch (e) {
      const line = String(e.stack).split('\n')[0].split(':').at(-1)
      throw Error(
        'HTML script syntax error in block ' +
          part +
          ', line ' +
          line +
          ': ' +
          e.message +
          ' near ' +
          (m[2].split('\n')[Number(line) - 1] ?? '').slice(0, 220) +
          '. Not saved. Fix the JavaScript and retry write_file with the complete corrected file.',
      )
    }
  }
}
export async function applyChange(
  { workspace, runtime, directory, ask, signal, expected, restricted, access },
  path,
  content,
) {
  if (
    typeof content !== 'string' ||
    Buffer.byteLength(content) > max ||
    content.includes('\0')
  )
    throw Error('仅支持 256 KiB 内的文本。')
  if (restricted || access==='read') throw Error('当前工作区为只读。')
  const file = await projectPath(workspace, path, true),
    before = await previous(file)
  if (expected !== undefined && before !== expected)
    throw Error('出现并发写入，停止覆盖 ' + path)
  if (before === content) return { unchanged: true }
  if (/\.(?:html?|xhtml)$/i.test(path)) checkHtml(content)
  const diff = await import(
    pathToFileURL(join(runtime, 'dsh/node_modules/diff/libesm/index.js'))
  )
  const patch = diff.createPatch(
    path,
    before ?? '',
    content,
    '原内容',
    '拟修改',
    { context: 3, timeout: 2000 },
  )
  if (!patch || patch.length > 48000) throw Error('差异过大，请拆分变更。')
  if (
    access!=='full' && !(await ask({
      title: (before === null ? '创建 ' : '修改 ') + path,
      detail: patch,
    }))
  )
    throw Error('用户拒绝写入。')
  signal.throwIfAborted()
  await mkdir(dirname(file), { recursive: true })
  if (file !== (await projectPath(workspace, path, true)))
    throw Error('目录发生变化。')
  const id = randomUUID(),
    checkpoint = {
      id,
      path,
      workspace,
      before,
      afterHash: hash(content),
      patch,
    }
  await mkdir(join(directory, 'checkpoints'), { recursive: true })
  await writeFile(
    join(directory, 'checkpoints', id + '.json'),
    JSON.stringify(checkpoint),
    { flag: 'wx' },
  )
  await atomic(file, before, content)
  return { id, path, patch, created: before === null }
}
export async function rollback(directory, workspace, id) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw Error('无效检查点。')
  const checkpoint = JSON.parse(
    await readFile(join(directory, 'checkpoints', id + '.json'), 'utf8'),
  )
  if (workspace !== checkpoint.workspace) throw Error('工作区不匹配。')
  const file = await projectPath(workspace, checkpoint.path),
    current = await textAt(file)
  if (hash(current) !== checkpoint.afterHash)
    throw Error('检测到后续修改，已保留当前文件。')
  if (checkpoint.before === null) await unlink(file)
  else await atomic(file, current, checkpoint.before)
}
