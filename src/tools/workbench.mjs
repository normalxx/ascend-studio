import { platform } from '../platform/index.mjs'
// Local read-only MCP server. All file names go through the same project gate as the editor.
import { createRequire } from 'node:module'
import { dirname, join, resolve, relative, isAbsolute, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import { readFile, stat, realpath, lstat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { projectPath, readProject, browse } from '../core/project.mjs'
import { ProjectIndex, compactMatches } from '../core/navigation.mjs'
import {ledgerPage} from '../core/ledger.mjs'
import { maskSecrets } from '../core/privacy.mjs'
const here = dirname(fileURLToPath(import.meta.url))
const rt = resolve(process.argv[2])
const require = createRequire(import.meta.url)
const {
  Server,
  StdioServerTransport,
  ListToolsRequestSchema,
  CallToolRequestSchema,
  git,
  getDocumentProxy,
} = require(join(rt, 'studio-tools/tools.cjs'))
const root = await realpath('.')
const navigation = new ProjectIndex(root,rt)
const tools = new Map()
function add(name, description, fields, fn) {
  const properties = {},
    required = []
  for (const key of fields.split(' ').filter(Boolean)) {
    const k = key.replace('?', '')
    if (k === key) required.push(k)
    properties[k] = ['start', 'limit', 'sheet'].includes(k)
      ? { type: 'integer', minimum: 1, maximum: k === 'start' ? 1000000 : 100 }
      : {
          type: 'string',
          minLength: 1,
          maxLength: k === 'text' ? 24000 : k === 'expression' ? 300 :
            k==='query' && ['find_files','text_search','find_symbols'].includes(name) ? 512 : 4000,
        }
    if (['path', 'other'].includes(k))
      properties[k].description = 'Workspace relative path'
  }
  tools.set(name, {
    fn,
    def: {
      name,
      description,
      inputSchema: {
        type: 'object',
        properties,
        required,
        additionalProperties: false,
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
  })
}
const lines = ' start? limit?'
const take = (a, arr) =>
  arr.slice((a.start ?? 1) - 1, (a.start ?? 1) - 1 + (a.limit ?? 30))
const txt = (a) => readProject(root, a.path)
async function file(a, limit = 32 * 1024 * 1024) {
  const p = await projectPath(root, a.path)
  const st = await stat(p)
  if (!st.isFile() || st.size > limit)
    throw Error('文件不是普通文件或超出大小限制。')
  return p
}
function run(exe, args, data) {
  return new Promise((ok, fail) => {
    const job = spawn(exe, args, {
      cwd: here,
      windowsHide: true,
      timeout: 12000,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const out = [],
      err = []
    job.stdout.on('data', (b) => out.push(b))
    job.stderr.on('data', (b) => err.push(b))
    job.on('error', fail)
    job.stdin.on('error', () => {})
    job.on('close', (code) =>
      code === 0
        ? ok(Buffer.concat(out).toString().trim() || 'OK')
        : fail(
            Error(Buffer.concat(err).toString().slice(0, 450) || '解析超时'),
          ),
    )
    job.stdin.end(data)
  })
}
async function walk(a) {
  const todo = [a.path || '.'],
    files = []
  let dirs = 0
  while (todo.length && files.length < 2000 && dirs++ < 320) {
    const dir = todo.shift()
    for (const f of await browse(root, dir).catch(() => [])) {
      const path = dir === '.' ? f : dir + '/' + f
      if (f.endsWith('/')) {
        if (todo.length < 320) todo.push(path.slice(0, -1))
      } else files.push(path)
      if (files.length === 2000) break
    }
  }
  return files
}
add('file_tree', '工作区文件树，最多扫描 2000 件', 'path?' + lines, async (a) =>
  take(a, await walk(a)),
)
add('find_files', '按名称或扩展名查找文件', 'query path?' + lines, async (a,signal) =>
  (await navigation.query({limit:30,...a,kind:'file'},signal)).matches.map(m=>m.path))
add('file_info', '文件大小与修改时间', 'path', async (a) => {
  const s = await stat(await projectPath(root, a.path))
  return { bytes: s.size, modified: s.mtime, directory: s.isDirectory() }
})
add('file_sha256', '文件 SHA256 校验，最大 2 GiB', 'path', async (a) => {
  const h = createHash('sha256')
  for await (const b of fs.createReadStream(await file(a, 2 ** 31))) h.update(b)
  return h.digest('hex')
})
add('file_types', '按扩展名统计工作区文件数量', 'path?', async (a) => {
  const m = new Map()
  for (const p of await walk(a)) {
    const k = p.match(/\.[^./]+$/)?.[0] || '-'
    m.set(k, (m.get(k) || 0) + 1)
  }
  return Object.fromEntries(m)
})
add('read_lines', '按行分页读取文本', 'path' + lines, async (a) =>
  take(a, (await txt(a)).split(/\r?\n/)),
)
add('tail', '读取日志或文本末尾', 'path limit?', async (a) =>
  (await txt(a)).split(/\r?\n/).slice(-(a.limit || 30)),
)
add('text_search', '全文搜索工作区代码', 'query path?' + lines, async (a,signal) =>
  compactMatches(await navigation.query(a,signal)))
add('find_symbols', '按名称查找代码中的定义位置', 'query path?' + lines, async (a,signal) =>
  compactMatches(await navigation.query({...a,kind:'symbol'},signal)))
add('text_stats', '文本字符、行数、单词和字节统计', 'path', async (a) => {
  const t = await txt(a)
  return {
    lines: t.split(/\r?\n/).length,
    characters: Array.from(t).length,
    words: t.match(/\S+/g)?.length ?? 0,
    bytes: Buffer.byteLength(t),
  }
})
add('diff_files', '对比两个文本文件，返回统一差异', 'path other', async (a) => {
  const { createTwoFilesPatch } = require(join(rt, 'dsh/node_modules/diff'))
  return (
    createTwoFilesPatch(
      a.path,
      a.other,
      await txt(a),
      await readProject(root, a.other),
      undefined,
      undefined,
      { context: 3, timeout: 2500 },
    ) ?? '对比超时'
  )
})
add('code_outline', '提取代码类、函数和导出定义的行号', 'path', async (a) =>
  (await txt(a))
    .split(/\r?\n/)
    .flatMap((s, i) =>
      /^\s*(export\s+)?(default\s+)?(async\s+)?(class|function|def|fn|interface|enum|struct|type|func|const|public|private|let)\s/.test(
        s,
      )
        ? [[i + 1, s.trim().slice(0, 180)]]
        : [],
    )
    .slice(0, 200),
)
add('js_check', '检查 JavaScript 语法，不执行脚本', 'path', async (a) =>
  run(
    process.execPath,
    [
      '--input-type=' + (a.path.endsWith('.cjs') ? 'commonjs' : 'module'),
      '--check',
    ],
    await txt(a),
  ),
)
add('npm_manifest', '读取包依赖和项目脚本清单', 'path?', async (a) => {
  const { name, version, scripts, dependencies, devDependencies } = JSON.parse(
    await readProject(root, a.path || 'package.json'),
  )
  return { name, version, scripts, dependencies, devDependencies }
})
add(
  'json_read',
  '读取 JSON 文件，可按点分隔键路径取值',
  'path key?',
  async (a) => {
    let value = JSON.parse(await txt(a))
    if (a.key)
      for (const k of a.key.split('.')) {
        if (value == null || !Object.hasOwn(value, k)) throw Error('键不存在')
        value = value[k]
      }
    return value
  },
)
add('json_validate', '验证 JSON 文件语法', 'path', async (a) => {
  JSON.parse(await txt(a))
  return 'JSON OK'
})
add('yaml_read', '解析 YAML 文件为 JSON', 'path', async (a) =>
  require(join(rt, 'dsh/node_modules/yaml')).parse(await txt(a), {
    maxAliasCount: 10,
  }),
)
add('markdown_outline', '提取 Markdown 章节目录', 'path', async (a) =>
  (await txt(a)).split('\n').filter((l) => /^#{1,6} /.test(l)),
)
add('image_info', '查看图片尺寸、色彩空间与格式', 'path', async (a) => {
  const { width, height, format, space, hasAlpha, pages } = await require(
    join(rt, 'dsh/node_modules/sharp'),
  )(await file(a)).metadata()
  return { width, height, format, space, hasAlpha, pages }
})
async function pdf(a, metadata) {
  const doc = await getDocumentProxy(
    new Uint8Array(await readFile(await file(a, 16777216))),
  )
  try {
    if (metadata)
      return { totalPages: doc.numPages, info: (await doc.getMetadata()).info }
    const output = []
    for (
      let i = a.start || 1;
      i <= doc.numPages && output.length < (a.limit || 30);
      i++
    ) {
      const page = await doc.getPage(i)
      const data = await page.getTextContent()
      output.push(data.items.map((item) => item.str).join(' '))
      page.cleanup()
      if (output.join('').length > 64000) break
    }
    return output
  } finally {
    await doc.loadingTask.destroy()
  }
}
add('pdf_read', '按页提取 PDF 文本，不含 OCR', 'path' + lines, (a) =>
  pdf(a, false),
)
add('pdf_info', '查看 PDF 页数和文档元数据', 'path', (a) => pdf(a, true))
add('clock', '当前日期时间，支持 IANA 时区', 'zone?', (a) =>
  new Date().toLocaleString('zh-CN', {
    timeZone: a.zone,
    timeZoneName: 'short',
  }),
)
add('convert_time', '转换带时区的 ISO 时间到目标时区', 'time zone', (a) =>
  new Date(a.time).toLocaleString('zh-CN', {
    timeZone: a.zone,
    timeZoneName: 'short',
  }),
)
add('text_sha256', '计算指定文本的 SHA256', 'text', (a) =>
  createHash('sha256').update(a.text).digest('hex'),
)
add('url_parse', '解析 URL 的域名、路径与查询参数，不联网', 'url', (a) => {
  const u = new URL(a.url)
  return { origin: u.origin, path: u.pathname, parameters: [...u.searchParams] }
})
add('csv_reconcile',
  '对账两份单一币种的 CSV / TSV。Reconcile ledgers by exact ID and amount. Other columns default to key and amount. Returns totals and exception rows with source lines.',
  'path other key amount otherKey? otherAmount? start? limit?',(a,signal)=>ledgerPage(root,a,signal))
for (const [name, label, args] of [
  ['calculate', '数学表达式计算', 'expression'],
  ['csv_columns', '读取 CSV 或 TSV 表头', 'path'],
  ['csv_read', '分页预览 CSV 或 TSV 数据', 'path' + lines],
  [
    'csv_filter',
    '根据列值包含的文本筛选 CSV 或 TSV',
    'path column value' + lines,
  ],
  ['csv_stats', 'CSV 或 TSV 数值列求和、均值与极值', 'path column'],
  ['sqlite_tables', '列出 SQLite 数据库表和视图', 'path'],
  ['sqlite_schema', 'SQLite 表结构与索引', 'path table'],
  [
    'sqlite_query',
    'SQLite 只读 SELECT 查询，使用落盘快照',
    'path query limit?',
  ],
  ['zip_list', '查看 ZIP 压缩包目录与文件大小', 'path' + lines],
  ['zip_read', '预览 ZIP 中的 UTF-8 文本条目', 'path entry'],
  ['xlsx_sheets', '列出 Excel 工作表', 'path'],
  [
    'xlsx_read',
    '读取 Excel 单元格，工作表和行号从 1 开始',
    'path sheet?' + lines,
  ],
  ['docx_read', '按段落读取 Word 文档', 'path' + lines],
  ['pptx_read', '读取 PowerPoint 幻灯片文本', 'path' + lines],
  ['html_links', '提取本地 HTML 超链接', 'path' + lines],
  ['html_text', '提取本地网页中的可见文本', 'path' + lines],
  ['toml_read', '读取 TOML 项目配置', 'path'],
  ['python_check', '检查 Python 语法，不执行脚本', 'path'],
  ['python_symbols', 'Python 类与函数定义位置', 'path'],
])
  add(name, label, args, async (a) =>
    run(
      platform.pythonPath(rt),
      ['-I', '-B', join(here, 'tool-data.py')],
      JSON.stringify({
        name,
        args: {
          ...a,
          ...(a.path
            ? {
                path: await file(
                  a,
                  name.startsWith('sqlite_')
                    ? 512 * 1024 * 1024
                    : 32 * 1024 * 1024,
                ),
              }
            : {}),
        },
      }),
    ),
  )

// Pure JS Git reads without hooks or host Git. Block linked metadata and working-tree escapes.
const gitdir = join(root, '.git')
async function gitPath(p) {
  const full = resolve(p),
    rel = relative(root, full)
  if (isAbsolute(rel) || rel.split(sep).includes('..'))
    throw Error('Git 路径越界')
  if (rel.split(sep)[0] !== '.git') return projectPath(root, rel || '.')
  let cursor = root
  for (const piece of rel.split(sep)) {
    cursor = join(cursor, piece)
    const s = await lstat(cursor)
    if (s.isSymbolicLink() || (s.isFile() && s.nlink > 1))
      throw Error('不支持链接形式的 Git 对象')
  }
  return full
}
const io = {}
for (const op of ['readFile', 'stat', 'lstat', 'readdir'])
  io[op] = async (p, ...args) => fs.promises[op](await gitPath(p), ...args)
for (const op of [
  'writeFile',
  'mkdir',
  'rmdir',
  'unlink',
  'readlink',
  'symlink',
  'rm',
  'cp',
])
  io[op] = async () => {
    throw Error('Git 仅允许只读操作')
  }
const repo = { dir: root, gitdir, fs: { promises: io } }
for (const [name, desc, args, fn] of [
  ['git_branch', '查看当前 Git 分支', '', () => git.currentBranch(repo)],
  ['git_branches', '列出 Git 本地分支', '', () => git.listBranches(repo)],
  ['git_tags', '列出 Git 标签', '', () => git.listTags(repo)],
  [
    'git_log',
    'Git 提交历史',
    'limit?',
    async (a) =>
      (await git.log({ ...repo, depth: a.limit || 15 })).map(
        ({ oid, commit: c }) => ({
          oid,
          subject: c.message.split('\n')[0],
          time: c.author.timestamp,
        }),
      ),
  ],
  [
    'git_files',
    '列出 Git 跟踪文件',
    lines,
    async (a) =>
      take(
        a,
        (await git.listFiles(repo)).filter(
          (p) => !p.split('/').some((n) => n.startsWith('.')),
        ),
      ),
  ],
  [
    'git_status',
    '查看 Git 指定文件的修改状态',
    'path',
    async (a) => {
      await projectPath(root, a.path, true)
      return git.status({ ...repo, filepath: a.path.replaceAll('\\', '/') })
    },
  ],
  [
    'git_diff',
    '对比当前文件与 Git HEAD',
    'path',
    async (a) => {
      const text = await txt(a)
      const { blob } = await git.readBlob({
        ...repo,
        oid: await git.resolveRef({ ...repo, ref: 'HEAD' }),
        filepath: a.path.replaceAll('\\', '/'),
      })
      if (blob.byteLength > 262144) throw Error('历史文件过大')
      return (
        require(join(rt, 'dsh/node_modules/diff')).createTwoFilesPatch(
          'HEAD',
          a.path,
          new TextDecoder('utf8', { fatal: true }).decode(blob),
          text,
          undefined,
          undefined,
          { timeout: 2000 },
        ) ?? '对比超时'
      )
    },
  ],
])
  add(name, desc, args.trim(), async (a) => {
    if (!(await stat(await gitPath(gitdir))).isDirectory())
      throw Error('请选择 Git 工作区根目录')
    return fn(a)
  })
const server = new Server(
  { name: 'Ascend Workspace', version: '0.11.0' },
  { capabilities: { tools: {} } },
)
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [...tools.values()].map((t) => t.def),
}))
function textBlock(text) {
  const safe=maskSecrets(text)
  const block={type:'text',text:safe.slice(0,64000)}
  if(safe.length>block.text.length)block._meta={'ascend.studio/truncated':true}
  return block
}
const content = (text) => [
  textBlock(text),
]
server.setRequestHandler(CallToolRequestSchema, async ({ params }, {signal}) => {
  try {
    const tool = tools.get(params.name)
    if (!tool) throw Error('未知工具')
    const a = params.arguments || {},
      { properties, required } = tool.def.inputSchema
    if (required.some((k) => !Object.hasOwn(a, k)))
      throw Error('缺少参数 ' + required.join(', '))
    for (const [k, v] of Object.entries(a)) {
      const field = properties[k]
      if (
        !Object.hasOwn(properties, k) ||
        (field.type === 'integer'
          ? !Number.isSafeInteger(v) || v < 1 || v > field.maximum
          : typeof v !== 'string' || !v.length || v.length > field.maxLength)
      )
        throw Error('参数不合规 ' + k)
    }
    const value = await tool.fn(a,signal)
    return {
      content: content(
        typeof value === 'string' ? value : JSON.stringify(value ?? null),
      ),
    }
  } catch (e) {
    return {
      isError: true,
      content: content(String(e.message).replaceAll(root, '.').slice(0, 500)),
    }
  }
})
await server.connect(new StdioServerTransport())
