// Shared between the editor's route preview and the network boundary.
export const apiRoutes = {
  chat: '/chat/completions',
  responses: '/responses',
  anthropic: '/messages',
  gemini: '/models',
  ollama: '/api/chat',
}
export function apiAddress(raw) {
  const protocol = raw.protocol
  if (!Object.hasOwn(apiRoutes,protocol)) throw Error('请选择接口协议。')
  const base = String(raw.base ?? '').trim()
  let url
  try { url = new URL(base) }
  catch { throw Error('请输入完整的 API 地址，包含 http:// 或 https://。') }
  const loopback = ['localhost','127.0.0.1','[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) ||
      url.username || url.password || /[?#]/.test(base))
    throw Error('仅本机支持 HTTP，远端请用 HTTPS。地址中不能含密钥、查询参数或片段。')
  const trim = protocol === 'ollama'
    ? /\/(?:api(?:\/(?:chat|tags|show))?|v1(?:\/(?:models|chat\/completions))?)$/i
    : /\/(?:chat\/completions|responses|messages|models)$/i
  const path = url.pathname.replace(/\/+$/,'').replace(trim,'').replace(/\/+$/,'')
  const root = path || (loopback && ['chat','responses'].includes(protocol) ? '/v1' : '')
  return {base:url.origin + root,loopback}
}

export function requestPath(raw) {
  const route = raw.protocol === 'gemini'
    ? '/models/' + (raw.model || '…') + ':streamGenerateContent'
    : apiRoutes[raw.protocol]
  try {
    const path = new URL(apiAddress(raw).base).pathname
    return (path === '/' ? '' : path) + route
  } catch { return route }
}

// A cloud model can be selected through a local daemon.
export function cloudAlias(model) {
  return /(?:^|[-:])cloud(?::latest)?$/i.test(model)
}
