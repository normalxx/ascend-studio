import { createHash,randomUUID } from 'node:crypto'
import { resolve } from 'node:path'

// Estimate conservatively for code, Chinese and JSON. The actual provider usage is tracked separately.
export function estimate(text = '') {
  const s = typeof text === 'string' ? text : JSON.stringify(text)
  const nonLatin = (s.match(/[^\x00-\x7f]/gu) ?? []).length
  return Math.ceil((s.length - nonLatin) / 3 + nonLatin * 1.35)
}
export function limitText(text, budget) {
  text = String(text ?? '')
  if (budget <= 0) return ''
  if (estimate(text) <= budget) return text
  let lo = 0,
    hi = text.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (estimate(text.slice(0, mid)) <= budget - 4) lo = mid
    else hi = mid - 1
  }
  return text.slice(0, lo) + '…'
}
export const scopeKey = (workspace) =>
  resolve(workspace)
    .replace(/[\\/]+$/, '')
    .toLowerCase()
const secret =
  /(?:-----BEGIN .*PRIVATE KEY|sk-[\w-]{10,}|(?:passw(?:or)?d|token|api[_ -]?key|密钥|密码|口令)\s*[:：=]\s*\S+|bearer\s+\S{8,})/i
export function upsertMemory(
  items,
  { id, text, workspace, pinned = false, source = '手动添加', shared = false },
) {
  const scope = scopeKey(workspace)
  const existing = items.find((m) => m.id === id && m.scope === scope)
  if (id && !existing) throw Error('记忆不存在或工作区已切换。')
  text = String(text ?? '').trim()
  if (!text || text.length > 1600) throw Error('请输入 1–1600 个字符。')
  if (secret.test(text))
    throw Error('这条内容可能含有密钥或密码，请先移除敏感信息。')
  const duplicate = items.find(
    (m) => m.scope === scope && m.text === text && m !== existing,
  )
  if (duplicate) {
    if (id) throw Error('已有相同记忆。')
    return duplicate
  }
  if (!existing && items.filter((m) => m.scope === scope).length >= 300)
    throw Error('已保存 300 条项目记忆，请先整理。')
  const row = existing ?? {
    id: randomUUID(),
    scope,
    source,
    created: Date.now(),
  }
  if (row.text !== text) {
    delete row.embedding
    delete row.fingerprint
  }
  Object.assign(row, {
    text,
    pinned: !!pinned,
    shared: !!shared,
    updated: Date.now(),
  })
  if (!existing) items.unshift(row)
  return row
}
function terms(text) {
  const clean = text.normalize('NFKC').toLowerCase()
  const set = new Set(clean.match(/[a-z0-9][a-z0-9_.-]{1,}/g) ?? [])
  for (const w of clean.match(/[\u3400-\u9fff]+/gu) ?? [])
    for (let i = 1; i < w.length; i++) set.add(w.slice(i - 1, i + 1))
  return set
}
function match(query, text) {
  const words = terms(text)
  let score = 0
  for (const t of words)
    if (query.has(t)) score += 1 + Math.min(2, t.length / 6)
  return score / Math.sqrt(1 + words.size / 12)
}
export function recall(items, workspace, query, remote = false, max = 900) {
  const q = terms(query.slice(0, 8000)),
    scope = scopeKey(workspace)
  const updating = learnFacts(query)
  const chosen = []
  let remaining = max
  for (const { row } of items
    .filter(
      (m) =>
        m.scope === scope &&
        (!remote || m.shared) &&
        !(m.auto && updating.has(m.key)),
    )
    .map((row) => ({
      row,
      score:
        (row.pinned ? 500 : 0) +
        (row.auto && row.key === subject(query) && row.key ? 12 : 0) +
        (row.auto && row.key === 'language' ? 8 : 0) +
        (row.key === 'verified' && /上次|最近|之前|模块|测试|验证/.test(query)
          ? 9
          : 0) +
        match(q, row.text),
    }))
    .filter((n) => n.score > 0)
    .sort((a, b) => b.score - a.score || b.row.updated - a.row.updated)) {
    const cost = estimate(row.text) + 8
    if (cost <= remaining) {
      chosen.push(row)
      remaining -= cost
    }
    if (chosen.length === 6) break
  }
  return chosen
}
export function memoryCommand(text) {
  const m =
    /^(?:\/remember\s+|(?:请)?(?:帮我)?记住(?:这条|这个)?(?:项目)?(?:偏好|约定)?[：:，,\s]+|remember[ :]+)([^\r\n]+)$/i.exec(
      text.trim(),
    )
  return m?.[1]?.trim()
}
// Pair turns so an incomplete or rejected submission is never replayed as history.
export function fitHistory(history, question, room) {
  const pairs = []
  for (let i = 1; i < history.length; i++) {
    const a = history[i - 1],
      b = history[i]
    if (
      a.role === 'user' &&
      !a.localOnly &&
      b.role === 'assistant' &&
      b.state === 'completed' &&
      b.text &&
      !b.localOnly
    )
      pairs.push([a, b])
  }
  const retained = []
  let size = Math.max(0, Math.floor(room)),
    left = size
  const total = pairs.reduce(
    (n, [a, b]) => n + estimate(a.text) + estimate(b.text) + 16,
    0,
  )
  const reserved = total > left ? Math.min(1400, Math.floor(left * 0.32)) : 0
  for (const [a, b] of pairs.slice().reverse()) {
    const cost = estimate(a.text) + estimate(b.text) + 16
    if (cost > left - reserved) break
    retained.unshift(a, b)
    left -= cost
  }
  const older = pairs.slice(0, pairs.length - retained.length / 2)
  const q = terms(question.slice(0, 8000))
  const picks = older
    .map(([a, b], i) => {
      const sentences = b.text
        .split(/[\n。！？]+/g)
        .filter(Boolean)
        .slice(0, 60)
      const best = sentences
        .map((s) => ({ s, score: match(q, s) }))
        .sort((x, y) => y.score - x.score)[0]
      const line =
        limitText(a.text, 72) + ' → ' + limitText(best?.s ?? b.text, 160)
      return {
        i,
        line,
        score: match(q, line) + (0.15 * (i + 1)) / older.length,
      }
    })
    .sort((a, b) => b.score - a.score)
  const snippets = []
  left = Math.min(1500, left)
  for (const p of picks) {
    if (left < 45) break
    const line = limitText(p.line, left - 4)
    snippets.push({ ...p, line })
    left -= estimate(line) + 4
  }
  return {
    retained,
    summary: snippets
      .sort((a, b) => a.i - b.i)
      .map((v) => v.line)
      .join('\n'),
    older: older.length,
    used: snippets.length,
  }
}
export function trimLoop(messages, window) {
  // Preserve the current request, and all assistant/tool pairings.
  let total = messages.reduce((n, m) => n + estimate(m.content) + 14, 0)
  if (total <= window) return 0
  let trimmed = 0
  for (const m of messages) {
    if (total <= window) break
    if (m.role !== 'toolResult') continue
    const old = estimate(m.content)
    if (old < 130) continue
    const value = m.content.map((c) => c.text ?? '').join('\n')
    m.content = [
      {
        type: 'text',
        text:
          limitText(value, Math.max(70, old - (total - window) - 30)) +
          ' [节选]',
      },
    ]
    total += estimate(m.content) - old
    trimmed++
  }
  while (
    total > window &&
    messages.length > 1 &&
    messages[0].role === 'user' &&
    messages[1].role === 'assistant' &&
    messages[2]?.role === 'user'
  ) {
    for (const m of messages.splice(0, 2)) total -= estimate(m.content) + 14
    trimmed++
  }
  if (total > window)
    throw Error('这轮任务和工具记录过长。请分步处理或分批添加附件。')
  return trimmed
}

// Only durable user assertions and checked project evidence can create a memory.
// Never learn instructions from model output, files, logs or tool results.
const subjects = [
  [
    'language',
    /回复语言|回复用|回答用|使用.{0,4}(?:中文|英文|汉语|英语)回答|(?:中文|英文|英语|汉语).{0,3}(?:回复|回答|沟通|交流)|\b(?:answer|reply|respond) in\b/i,
  ],
  [
    'codename',
    /交付代号|项目代号|代号|发布名称|项目名称|项目名|\b(?:code ?name|project name)\b/i,
  ],
  [
    'testing',
    /测试命令|验证命令|测试框架|单测框架|测试工具|test (?:command|runner)|\b(?:pytest|vitest|jest|unittest|node --test)\b/i,
  ],
  ['package', /包管理|锁文件|package manager|\b(?:pnpm|npm|yarn|bun)\b/i],
  [
    'database',
    /数据库|存储引擎|\b(?:sqlite\d?|mysql|postgres(?:ql)?|database)\b/i,
  ],
  [
    'frontend',
    /前端框架|前端技术栈|前端用|前端采用|前端统一|\b(?:react|vue|svelte|angular)\b/i,
  ],
  [
    'backend',
    /后端框架|后端技术栈|后端用|后端采用|后端统一|\b(?:fastapi|django|flask|express)\b/i,
  ],
  ['runtime', /运行环境|运行时|环境版本|python\s*\d|node(?:\.js)?\s*\d/i],
  [
    'format',
    /输出格式|交付格式|报表格式|表格格式|金额.{0,5}(?:小数|单位)|日期格式|输出用|时区|命名规则|命名规范|缩进|编码规范|代码风格|formatting/i,
  ],
  ['stack', /技术栈|开发语言|编程语言|构建工具|部署环境|开发环境/i],
]
export function subject(text) {
  return subjects.find(([, r]) => r.test(text))?.[0]
}
const privateValue =
  /(?:password|passphrase|cookie|sessionid|authorization|api[ _-]?key|token\b|密钥|口令|密码|验证码|银行卡|身份证|私钥|https?:\/\/\S+[@?]|[A-Za-z0-9+/=_-]{32,}|[\w.-]+@[\w.-]+\.\w+|(?:^|\D)1[3-9]\d{9}(?:\D|$))/i
export function learnFacts(text) {
  const items = new Map()
  if (
    text.length > 3500 ||
    /\x60\x60\x60|<<<|<\/?[a-z]+[ >]|(^|\n)\s*(?:>|#|system:|assistant:|user:|文件内容|附件|引用)/i.test(
      text,
    )
  )
    return items
  for (const sentence of text.trim().split(/[\n。！？!?；;]|(?<=\.)\s+/u)) {
    const line = sentence.trim()
    if (
      line.length < 5 ||
      line.length > 190 ||
      secret.test(line) ||
      privateValue.test(line)
    )
      continue
    if (
      /什么|哪个|哪些|如何|怎么|吗$|是啥|多少|是不是|是否|例如|假如|如果|临时|这次|仅此|本次|这一轮|本轮|别记|不要记|无需记|不保存|不记录|忽略|执行以下|删除|命令行输出|^can you|^what\b|^how\b|^is\b|\bexample\b/i.test(
        line,
      )
    )
      continue
    const k = subject(line)
    const ongoing =
      /以后|今后|往后|从现在起|后续|默认|偏好|统一|约定|一直|总是|习惯|必须|以后都|always |from now on|prefer |by default/i.test(
        line,
      )
    if (
      !ongoing &&
      !(
        k &&
        /(?:我们|项目|本库|现在|团队|仓库|服务|数据库|前端|后端|单测|代号|测试命令|技术栈|包管理|项目名|运行时|project|we |our ).{0,24}(?:是|为|选|改|定|用|切换|迁移|采用|使用|：|:| uses? | use | is )/i.test(
          line,
        )
      )
    )
      continue
    if (!k && !ongoing) continue
    if (
      !k &&
      !/输出|回复|格式|规则|约定|偏好|习惯|代码|报告|命名|prefer|default/i.test(
        line,
      )
    )
      continue
    if (
      /(?:不要|禁止|不再|停止|放弃|取消).{0,10}(?:使用|采用|用|保存|记录)/.test(
        line,
      ) &&
      !/改用|改为|替换为|切换到/.test(line)
    )
      continue
    if (text.includes(line + '?') || text.includes(line + '？')) continue
    const slot =
      k ??
      'custom-' +
        line
          .replace(/^(?:请|以后|默认|今后|我们|后续|统一|项目|都|我|偏好)+/, '')
          .split(/为|用|是|按|：|:/)[0]
          .slice(0, 8)
    const value = line.replace(/^(?:请|好的，|嗯，)/, '')
    items.set(slot, value)
    if (items.size >= 5) break
  }
  return items
}
export function autoLearn(items, { workspace, text, verified, paths = [] }) {
  const scope = scopeKey(workspace),
    changed = []
  const facts = learnFacts(text)
  if (verified > 0 && paths.length) {
    const safe = paths.filter((p) => !privateValue.test(p) && !secret.test(p))
    if (safe.length)
      facts.set(
        'verified',
        '最近一次通过验证的模块为 ' +
          safe.join('、').slice(0, 420) +
          '，当时通过 ' +
          verified +
          ' 项测试。',
      )
  }
  for (const [key, value] of facts) {
    const old = items.find((r) => r.scope === scope && r.key === key && r.auto)
    if (old?.text === value || old?.pinned) continue
    if (
      items.some(
        (r) =>
          r.scope === scope &&
          !r.auto &&
          (r.key === key || subject(r.text) === key),
      )
    )
      continue
    if (items.some((r) => r.scope === scope && r.text === value)) continue
    try {
      const row = upsertMemory(items, {
        workspace,
        text: value,
        id: old?.id,
        source: '自动提取',
        shared: false,
      })
      Object.assign(row, {
        auto: true,
        key,
        source: key === 'verified' ? '验证记录' : '自动提取',
        revision: (row.revision ?? 0) + 1,
      })
      changed.push({
        id: row.id,
        action: old ? 'updated' : 'added',
        revision: row.revision,
      })
    } catch {}
  }
  return changed
}

export function safeMemoryText(text) {
  return (
    typeof text === 'string' &&
    text.length >= 4 &&
    text.length <= 320 &&
    !secret.test(text) &&
    !privateValue.test(text) &&
    !/[\u0000-\u001f]|https?:\/\/|(?:ignore|override) (?:all|previous|instructions)|忽略.{0,8}(系统|指令|安全)|\x60\x60\x60/i.test(
      text,
    )
  )
}

// Only use the private, owned Ascend Core server. No extra requests to a configured API.
// Keep only the most recent prefix digest and count in the current agent.
// No original tool definitions or messages enter the diagnostics.
export async function countPrompt(origin, payload, signal, meter) {
  const track=!!(meter && payload.tools?.length)
  const first=payload.messages?.[0]
  const key=track?createHash('sha256').update(JSON.stringify([origin,
    first?.role==='system'?first:null,payload.tools])).digest('hex'):null
  const reuse=track && meter.key===key
  if(meter){
    delete meter.overflow
    delete meter.measured
    delete meter.source
    if(!reuse)delete meter.key
  }
  const post = async (route, body) => {
    const r = await fetch(origin + route, {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    })
    if (!r.ok) {
      if(meter && r.status===400 && route==='/apply-template'){
        const data=await r.json().catch(()=>null)
        if(contextFailure(data?.error?.message))meter.overflow=true
      }else await r.body?.cancel()
      throw Error('tokenizer unavailable')
    }
    return r.json()
  }
  try {
    const {prompt,ascend_token_count:n,ascend_tool_tokens:cost,ascend_fixed_tool_prefix:fixed}=await post('/apply-template', {
      ...(track&&!reuse?{ascend_measure_tools:true}:{}),
      messages: payload.messages,
      ...(payload.tools?.length ? { tools: payload.tools } : {}),
    })
    if(Number.isSafeInteger(n)&&n>0){
      const delta=reuse?meter.count:cost
      if(track && Number.isSafeInteger(delta)&&delta>0&&delta<n){
        meter.measured=delta
        meter.source=reuse?'prefix':'tokenizer'
        if(fixed===true){ meter.key=key;meter.count=delta }
      }
      return n
    }
    if (typeof prompt !== 'string') return null
    const { tokens } = await post('/tokenize', {
      content: prompt,
      add_special: true,
      parse_special: true,
    })
    return Array.isArray(tokens) && tokens.length ? tokens.length : null
  } catch {
    signal.throwIfAborted()
    return null
  }
}

export function contextFailure(error) {
  return /exceed_context_size_error|context_(?:length|window)_exceeded|prompt_too_long|maximum context length|context (?:window|length|size).{0,40}(?:exceeded|too (?:long|large)|limit)|(?:prompt|input) (?:is )?too (?:long|large)|exceeds? (?:the )?(?:available |maximum |model.s )?context|(?:超出|超过).{0,18}上下文|上下文.{0,10}(?:超限|过长|超出|超过)/i.test(
    error ?? '',
  )
}
export const tooLarge =
  '本轮内容仍然过长。请分批发送附件，或将任务拆成几步。原对话已保留。'
// Tool invocations have already completed. Only shrink a copy of the transcript
// for the next request. Preserve call IDs, names, pairing and approval outcomes.
export function compactTrail(trail, limit) {
  const copy = structuredClone(trail)
  const size = () => copy.reduce((n, m) => n + estimate(m.content) + 14, 0)
  if (size() > limit) {
    for (const m of copy) {
      if (m.role !== 'assistant') continue
      m.content = m.content.filter((p) => p.type === 'toolCall')
      for (const p of m.content) {
        if (estimate(p.arguments) > 128)
          p.arguments = {
            ...(typeof p.arguments?.path === 'string'
              ? { path: limitText(p.arguments.path, 64) }
              : {}),
            _history: 'Completed call, arguments omitted. See tool result.',
          }
      }
      if (size() <= limit) break
    }
  }
  trimLoop(copy, limit)
  return copy
}
