import { protocol, session } from 'electron'
import { randomUUID } from 'node:crypto'
import { readProject } from '../core/project.mjs'
import {component,compileComponent} from '../core/react-compiler.mjs'
const scheme = 'ascend-preview'
protocol.registerSchemesAsPrivileged([
  { scheme, privileges: { standard: true, secure: true } },
])
const policy = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  'media-src data: blob:',
  "object-src 'none'",
  "connect-src 'none'",
  "worker-src 'none'",
  "frame-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  'sandbox allow-scripts',
].join('; ')
const bootstrap =
  '<!doctype html><meta charset="utf-8"><script>(' +
  function () {
    const send = (action, href) =>
      window.parent.postMessage({ preview: action, href }, '*')
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape' && e.isTrusted) {
          e.preventDefault()
          send('close')
        }
      },
      true,
    )
    window.addEventListener(
      'click',
      (e) => {
        const a = e.target.closest?.('a[href]')
        if (!a) return
        e.preventDefault()
        if (e.isTrusted && /^https?:\/\//i.test(a.getAttribute('href')))
          send('link', a.href)
      },
      true,
    )
    window.addEventListener('error', (e) => {
      if (e.message) send('error')
    })
    // A sandbox has no persistent origin. Scores stay within this one page.
    for (const name of ['localStorage', 'sessionStorage']) {
      try {
        if (window[name]) continue
      } catch {}
      const map = new Map()
      try {
        Object.defineProperty(window, name, {
          value: {
            getItem: (k) => map.get(String(k)) ?? null,
            setItem: (k, v) => map.set(String(k), String(v)),
            removeItem: (k) => map.delete(String(k)),
            clear: () => map.clear(),
            get length() {
              return map.size
            },
            key: (i) => [...map.keys()][i] ?? null,
          },
        })
      } catch {}
    }
  }.toString() +
  ')();</script>'
let pending
export function setupPreview(window) {
  const web = window.webContents
  protocol.handle(scheme, (req) => {
    if (
      req.method !== 'GET' ||
      !pending ||
      req.url !== pending.url ||
      Date.now() > pending.expires
    )
      return new Response('Expired', { status: 404 })
    const page = pending
    pending = undefined
    return previewResponse(page.source)
  })
  web.on('will-frame-navigate', (e, details) => {
    const url = details?.url ?? e.url
    if (typeof url !== 'string' || url !== pending?.url) e.preventDefault()
  })
  const ses = session.defaultSession
  ses.setPermissionRequestHandler((_w, _p, reply) => reply(false))
  ses.setPermissionCheckHandler(() => false)
  ses.webRequest.onBeforeRequest((details, reply) => {
    const { url, resourceType } = details
    if (resourceType === 'subFrame')
      return reply({ cancel: url !== pending?.url })
    if (url.startsWith(scheme + ':')) return reply({ cancel: true })
    if (details.frame?.parent && !/^(data|blob):/i.test(url))
      return reply({ cancel: true })
    reply({ cancel: false })
  })
}
export async function preparePreview(
  { id, changeId, messageId, code },
  getSession,runtime,
) {
  let source,compiled=false
  {
    const s = getSession(id)
    const item = s.messages.find(
      (m) => m.id === messageId && m.role === 'assistant',
    )
    if (!item) throw Error('原会话中没有这条消息。')
    if (changeId) {
      const c = item.changes?.find((c) => c.id === changeId && !c.undone)
      const react=item.flow?.kind==='react' && item.flow.pages?.some(p=>p.kind==='react'&&p.saved)
      if(react && c && [component,'index.html'].includes(c.path)){
        const app=item.changes.find(row=>row.path===component&&!row.undone)
        if(!app || !runtime)throw Error('React component unavailable.')
        const text=await readProject(s.workspace,component)
        source=(await compileComponent(runtime,text)).html
        compiled=true
      }else{
        if (!c || !/\.(?:html?|xhtml)$/i.test(c.path))
          throw Error('此网页已撤销或不可用。')
        try {
          source = await readProject(s.workspace, c.path)
        } catch {
          throw Error('无法读取工作区中的网页，请检查文件是否存在。')
        }
      }
    } else {
      if (
        typeof code !== 'string' ||
        !code.trim() ||
        !item.text
          .replace(/\r\n/g, '\n')
          .includes(code.trim().replace(/\r\n/g, '\n'))
      )
        throw Error('未找到完整的 HTML 代码块。')
      source = code
    }
  }
  if (Buffer.byteLength(source) > (compiled?524288:262144))
    throw Error('单个预览文件最多支持 256 KiB。')
  const url = scheme + '://offline/' + randomUUID() + '/index.html'
  pending = { url, source, expires: Date.now() + 30000 }
  return url
}

export function previewResponse(source) {
  return new Response(
    bootstrap + source.replace(/^\uFEFF?\s*<!doctype[^>]*>/i, ''),
    {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': policy,
        'X-DNS-Prefetch-Control': 'off',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'Permissions-Policy':
          'camera=(), microphone=(), geolocation=(), fullscreen=(), payment=(), usb=(), clipboard-read=(), clipboard-write=()',
      },
    },
  )
}
