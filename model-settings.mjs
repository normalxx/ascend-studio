// Shared validation and defaults for the main process and the settings dialog.
export const maxWindow = (local, limit) =>
  local ? Math.min(limit || 131072, 131072) : 4000000

export function defaultTokens(local, context) {
  return local ? Math.min(2048, Math.floor(context / 3)) : Math.min(4096, Math.floor(context / 2))
}

export function modelLimits({context, max, autoContinue, effort}, local, limit) {
  if (!Number.isSafeInteger(context) || context < 2048 || context > maxWindow(local, limit))
    throw Error('上下文窗口超出可用范围。')
  if (max != null && (!Number.isSafeInteger(max) || max < 32 || max >= context))
    throw Error('单次输出上限须为至少 32 且小于上下文窗口的整数。')
  if (effort != null && !['off','low','high','max'].includes(effort))
    throw Error('不支持的推理强度。')
  return {context, max: max ?? defaultTokens(local, context),
    explicitMax: max != null, autoContinue: autoContinue !== false,
    effort: effort ?? 'off'}
}

export function outputBudget(m, phase, mode, reply, taskLimit) {
  const half = Math.floor(m.context / 2)
  const cap = m.explicitMax ? m.max : m.builtin ? half : m.max
  if (phase === 'page') return Math.min(taskLimit, cap)
  if (phase === 'memory') return Math.min(480, m.max)
  if (phase === 'final' && mode === 'chat') {
    if (reply?.length === 'short') return Math.min(m.max, 512)
    if (reply?.length === 'long' && m.builtin && !m.explicitMax) return Math.min(4096, half)
  }
  return m.max
}
