import {isDeepStrictEqual} from 'node:util'
import { join } from 'node:path'
import {maskSecrets} from '../core/privacy.mjs'
import {validArguments} from './arguments.mjs'
import { pathToFileURL } from 'node:url'
import { runtimeEnv } from '../agents/clients/adapters.mjs'

export const builtInMcp=row=>['browser','studio_local'].includes(row.name)
export function contactSummary(row) {
  const remote=row.transport==='streamable-http'
  const dest=remote ? new URL(row.url).origin : [row.command,...row.args??[]].map(a=>JSON.stringify(a)).join(' ')
  return maskSecrets(row.name+' · '+dest).slice(0,1200)
}
export function canUseMcp(session,method,payload={}) {
  if (session?.offline) return false
  if (session?.access!=='read') return true
  return method==='mcpInspect' ? payload.builtinOnly===true :
    method!=='mcpLogin' && payload.name==='studio_local'
}
// A prompt and its approval refer to the same live list. Retire that
// generation on a change, even if the server later restores the old schema.
export function toolRevisions(client) {
  let current=new AbortController(), closed=false
  const advance=()=>{
    if(closed)return
    const previous=current
    current=new AbortController()
    previous.abort()
  }
  if(client.getServerCapabilities()?.tools?.listChanged)
    client.setNotificationHandler('notifications/tools/list_changed',advance)
  const onclose=client.onclose
  client.onclose=()=>{
    closed=true
    current.abort()
    onclose?.call(client)
  }
  return {get signal(){return current.signal}, get closed(){return closed}, advance}
}

export async function runPanelTool(client,settings,name,args,discovered,version) {
  const {tools}=await pages(client,'listTools','tools',settings)
  const rows=tools.filter(t=>t.name===name)
  if (version?.aborted || rows.length!==1 || (discovered && !isDeepStrictEqual(discovered,rows[0])) || !validArguments({name,parameters:rows[0].inputSchema},args))
    throw Object.assign(Error('工具或参数已变化，请重新获取工具列表并核对输入。'),{code:'MCP_STALE'})
  settings?.signal?.throwIfAborted()
  return client.callTool({name,arguments:args},settings)
}

export async function connectMcp(runtime, entry, cwd) {
  const modules = join(
    runtime,
    'dsh',
    'node_modules',
    '@modelcontextprotocol',
    'client',
    'dist',
  )
  const { Client, StreamableHTTPClientTransport } = await import(
    pathToFileURL(join(modules, 'index.mjs'))
  )
  const client = new Client(
    { name: 'ascend-studio', version: '0.13.0-fly.3' },
    { versionNegotiation: { mode: 'auto' } },
  )
  let transport
  if (entry.transport === 'stdio') {
    const { StdioClientTransport } = await import(
      pathToFileURL(join(modules, 'stdio.mjs'))
    )
    const env = runtimeEnv(runtime)
    const inherited = Object.fromEntries(
      Object.entries(env).filter(([key]) =>
        /^(path|systemroot|windir|comspec|temp|tmp|userprofile|appdata|localappdata|pathext|programfiles(\(x86\))?)$/i.test(
          key,
        ),
      ),
    )
    transport = new StdioClientTransport({
      command: entry.command,
      args: entry.args,
      cwd,
      env: { ...inherited, ...entry.env },
      stderr: 'pipe',
    })
    transport.stderr?.resume()
  } else {
    const bearer = entry.bearerEnv && process.env[entry.bearerEnv]
    transport = new StreamableHTTPClientTransport(new URL(entry.url), {
      requestInit: {
        headers: bearer ? { Authorization: `Bearer ${bearer}` } : {},
      },
    })
  }
  try {
    await client.connect(transport, { timeout: 18000 })
    return { client, revisions:toolRevisions(client), options: { timeout: (entry.timeout ?? 60) * 1000 } }
  } catch (e) {
    await client.close()
    throw e
  }
}
export async function withMcp(runtime, entry, cwd, action) {
  const { client, options, revisions } = await connectMcp(runtime, entry, cwd)
  try {
    return await action(client, options, revisions)
  } finally {
    await client.close()
  }
}

export async function pages(client, method, key, options) {
  const results = [],
    seen = new Set()
  let cursor
  do {
    options?.signal?.throwIfAborted()
    const page = await client[method](cursor ? { cursor } : undefined, options)
    results.push(...(page[key] ?? []))
    cursor = page.nextCursor
    if (cursor && seen.has(cursor)) throw Error('MCP 服务返回了重复游标。')
    if (cursor && seen.size >= 99) throw Error('MCP 能力列表超过 100 页。')
    seen.add(cursor)
  } while (cursor)
  return { [key]: results }
}
export async function inspectMcp(runtime, entry, cwd) {
  try {
    return await withMcp(runtime, entry, cwd, async (client, options) => {
      const caps = client.getServerCapabilities() ?? {}
      const values = await Promise.allSettled([
        caps.tools ? pages(client, 'listTools', 'tools', options) : {},
        caps.resources
          ? pages(client, 'listResources', 'resources', options)
          : {},
        caps.resources
          ? pages(client, 'listResourceTemplates', 'resourceTemplates', options)
          : {},
        caps.prompts ? pages(client, 'listPrompts', 'prompts', options) : {},
      ])
      const [tools, resources, resourceTemplates, prompts] = values.map(
        (result) => result.value ?? {},
      )
      return {
        name: entry.name,
        serverInfo: client.getServerVersion(),
        tools: Object.fromEntries(
          (tools.tools ?? []).map((tool) => [tool.name, tool]),
        ),
        resources: resources.resources ?? [],
        resourceTemplates: resourceTemplates.resourceTemplates ?? [],
        prompts: prompts.prompts ?? [],
        issues: values
          .filter((result) => result.status === 'rejected')
          .map((result) => result.reason.message),
      }
    })
  } catch (error) {
    return { name: entry.name, issues: [error.message] }
  }
}

// The Registry provides metadata only. No URL or package from it runs on discovery.
export async function searchRegistry({ query = '', cursor = '' }) {
  if (
    typeof query !== 'string' ||
    query.length > 100 ||
    typeof cursor !== 'string' ||
    cursor.length > 1600
  )
    throw Error('搜索词或页码过长。')
  const url = new URL('https://registry.modelcontextprotocol.io/v0.1/servers')
  url.search = new URLSearchParams({
    version: 'latest',
    limit: 20,
    ...(query.trim() ? { search: query.trim() } : {}),
    ...(cursor ? { cursor } : {}),
  })
  const response = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(14000),
  })
  if (!response.ok) throw Error('MCP 目录暂时不可用，HTTP ' + response.status)
  const result = await response.json()
  const items = []
  for (const item of result.servers ?? []) {
    const status =
      item._meta?.['io.modelcontextprotocol.registry/official']?.status
    if (status && status !== 'active') continue
    const s = item.server
    if (!s?.name) continue
    const links = []
    for (const r of s.remotes ?? []) {
      if (
        r.type !== 'streamable-http' ||
        !URL.canParse(r.url) ||
        /[{}]/.test(r.url)
      )
        continue
      const url = new URL(r.url)
      if (
        url.protocol !== 'https:' ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
      )
        continue
      links.push({ transport: 'streamable-http', url: url.href })
    }
    for (const p of s.packages ?? []) {
      if (
        p.registryType !== 'npm' ||
        p.transport?.type !== 'stdio' ||
        (p.registryBaseUrl &&
          !/^https:\/\/registry\.npmjs\.org\/?$/i.test(p.registryBaseUrl)) ||
        !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i.test(
          p.identifier,
        ) ||
        !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(p.version)
      )
        continue
      links.push({
        transport: 'stdio',
        command: 'npx',
        args: ['-y', p.identifier + '@' + p.version],
      })
    }
    items.push({
      name: String(s.name).slice(0, 180),
      description: String(s.description ?? '').slice(0, 230),
      version: String(s.version ?? '').slice(0, 48),
      links: links.slice(0, 4),
    })
  }
  return { items, cursor: result.metadata?.nextCursor ?? '' }
}
