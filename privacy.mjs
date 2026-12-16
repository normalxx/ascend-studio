// Presentation only. Keep paths, IDs and tool arguments intact in the execution layer.
export function maskSecrets(text) {
  return String(text ?? '')
    .replace(
      /(-----BEGIN [A-Z ]*PRIVATE KEY-----)[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
      '[密钥已隐藏]',
    )
    .replace(/((?:bearer|basic)\s+)[A-Za-z0-9.+/_=-]{4,}/gi, '$1••••')
    .replace(
      /((?:api[_ -]?key|x-api-key|authorization|access[_-]?token|refresh[_-]?token|password|passwd|secret|token|密钥|密码|令牌)["']?\s*(?:[:=：]|是|为)\s*["']?)(?!••••)[^\s"'&，。}]+/gi,
      '$1••••',
    )
    .replace(
      /\b(?:sk-(?:proj-)?|gh[pousr]_|github_pat_|xox[baprs]-|AKIA)[A-Za-z0-9_-]{8,}/g,
      '[密钥已隐藏]',
    )
    .replace(/(https?:\/\/)[^\s/]+@/gi, '$1••••@')
    .replace(/(\bhttps?:\/\/[^\s?#"']+)\?[^\s<>"']*/gi, '$1?…')
}
export function displayText(text) {
  return maskSecrets(text)
    .replace(
      /(?:\b[A-Za-z]:[\\/]|\\\\[^\\/\s]+[\\/]|\/(?:home|Users|mnt|var|opt|private)\/)[^\r\n<>"|，。；\x60]*/g,
      '[本地路径]',
    )
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[邮箱]')
    .replace(
      /(?:https?:\/\/)?(?:\blocalhost\b|(?:\d{1,3}\.){3}\d{1,3}|\[::1\])(?::\d+)?(?:\/[^\s"']*)?/gi,
      '[服务地址]',
    )
    .replace(/\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi, '[标识]')
}
export function diagnostic(text) {
  return displayText(text).replace(
    /\b(?:https?|wss?):\/\/[^\s"'<>\x60]+/gi,
    '[服务地址]',
  )
}
export function folderLabel(path) {
  return path
    ? displayText(path.split(/[\\/]/).filter(Boolean).at(-1) || '工作区')
    : ''
}
