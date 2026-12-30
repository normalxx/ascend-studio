// Only local, user-safe diagnostics may cross a partially written SSE response.
export class ProtocolError extends Error {}

// JSON.parse silently keeps the last duplicate key. Reject the whole batch
// instead, including duplicate keys spelled with JSON escapes.
export function uniqueJson(source) {
  const parsed = JSON.parse(source)
  const scopes = []
  for (const [token] of source.matchAll(/"(?:\\.|[^"\\])*"\s*:?|[{}]/g)) {
    if (token === '{') scopes.push(new Set())
    else if (token === '}') scopes.pop()
    else if (token.endsWith(':')) {
      const key = JSON.parse(token.slice(0,-1))
      if (scopes.at(-1).has(key)) throw Error('Duplicate argument')
      scopes.at(-1).add(key)
    }
  }
  return parsed
}
