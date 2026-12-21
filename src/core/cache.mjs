const count=n=>Number.isSafeInteger(n) && n>=0

// Capture authoritative provider counters, before the client library replaces
// missing fields with zero. Multiple SSE chunks can repeat the same totals.
export function providerCache(protocol,report) {
  let sample, done=false
  return {
    observe(frame) {
      const u=frame?.response?.usage ?? frame?.message?.usage ?? frame?.usage ?? frame?.usageMetadata
      if (!u) return
      let hits=u.prompt_tokens_details?.cached_tokens ?? u.input_tokens_details?.cached_tokens ??
        u.prompt_cache_hit_tokens ?? u.cached_tokens ?? u.cachedContentTokenCount
      let prompt=u.prompt_tokens ?? u.input_tokens ?? u.promptTokenCount
      if (protocol==='anthropic') {
        hits=u.cache_read_input_tokens
        if (count(prompt) && count(hits)) prompt+=hits+(u.cache_creation_input_tokens ?? 0)
      }
      if (!count(hits)) return
      if (!count(prompt) && count(u.prompt_cache_miss_tokens)) prompt=hits+u.prompt_cache_miss_tokens
      if (count(prompt) && prompt<hits) return
      sample={status:hits?'hit':'miss',matched_tokens:hits,
        ...(count(prompt)?{prompt_tokens:prompt}:{})}
    },
    finish() {
      if (done) return
      done=true
      report({type:'agent:cache',protocol,...(sample ?? {status:'unknown'})})
    },
  }
}

// Per-turn counters only. A committed write is never a read. Counts from
// process memory, disk and upstream providers are deliberately not summed.
export function recordCache(message,event) {
  const source=({'agent:cache':'provider','kv:read':'ssd','kv:write':'save','kv:memory':'memory'})[event.type]
  if (!source) return
  const data=(message.cache ??= {})
  const row=(data[source] ??= {requests:0,matched:0,uncached:0,unknown:0})
  const known=count(event.matched_tokens) && ['hit','miss','invalid','mismatch'].includes(event.status)
  row.status=event.status
  if (source==='save') {
    if (event.status==='committed') row.requests++
    return data
  }
  row.requests++
  if (known) row.matched+=event.matched_tokens
  if (known && count(event.prompt_tokens) && event.prompt_tokens>=event.matched_tokens)
    row.uncached+=event.prompt_tokens-event.matched_tokens
  else row.unknown++
  return data
}

export function cacheLines(cache,t) {
  const labels={provider:t('API 缓存','API cache'),memory:t('进程内 KV','In-memory KV'),
    ssd:'SSD KV',save:t('SSD 快照','SSD snapshot')}
  const states={unknown:t('无数据','Not reported'),unsupported:t('不支持','Unsupported'),
    unavailable:t('不可用','Unavailable'),miss:t('未命中','Miss'),hit:t('已命中','Hit'),
    mismatch:t('前缀已变化','Prefix changed'),invalid:t('校验失败，已重算','Invalid, recomputed'),
    free_space_reserve:t('磁盘空间不足','Low disk space'),failed:t('写入失败','Write failed'),
    committed:t('已保存','Saved'),timeout:t('写入超时','Write timed out'),queued:t('正在写入','Saving'),
    fallback:t('已重新计算','Recomputed'),size_limit:t('超出快照上限','Snapshot too large')}
  const lines=[]
  for (const [src,label] of Object.entries(labels)) {
    const row=cache?.[src]
    if (!row) continue
    const status=states[row.status]
    if (src==='save') {
      if (status) lines.push(label+' · '+status)
      continue
    }
    if (row.unknown===row.requests && !row.matched) {
      lines.push(label+' · '+(status ?? states.unknown))
      continue
    }
    lines.push([label,t('命中 ','Hit ')+row.matched,
      row.unknown<row.requests && t('未命中 ','Miss ')+row.uncached,
      row.unknown>0 && t('部分数据不可用','Partial data'),
      !['hit','miss'].includes(row.status) && status].filter(Boolean).join(' · '))
  }
  return lines
}
