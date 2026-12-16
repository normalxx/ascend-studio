import { createHash } from 'node:crypto'

function flattenName(namespace, name) {
  const combined = `${namespace}__${name}`
  if (combined.length <= 64) return combined
  return `${combined.slice(0, 43)}_${createHash('sha256').update(combined).digest('hex').slice(0, 20)}`
}

export function sortTools(tools) {
  const name = (item) => item.name ?? item.function?.name ?? item.type ?? ''
  return tools.sort((left, right) =>
    name(left) < name(right) ? -1 : name(left) > name(right) ? 1 : 0,
  )
}

export function prepareResponses(body) {
  const namespaces = new Map()
  if (Array.isArray(body.tools)) {
    body.tools = body.tools.flatMap((tool) => {
      if (tool.type !== 'namespace') return [tool]
      return tool.tools
        .filter((child) => child.type === 'function')
        .map((child) => {
          const name = flattenName(tool.name, child.name)
          namespaces.set(name, { name: child.name, namespace: tool.name })
          return { ...child, name }
        })
    })
    sortTools(body.tools)
  }
  if (Array.isArray(body.input)) {
    const prefix = []
    const history = []
    const developer = []
    for (const item of body.input) {
      if (
        item.type === 'message' &&
        ['developer', 'system'].includes(item.role)
      ) {
        const content =
          typeof item.content === 'string'
            ? [{ type: 'input_text', text: item.content }]
            : item.content
        if (history.length) developer.push(...content)
        else prefix.push(...content)
        continue
      }
      if (developer.length)
        history.push({
          role: 'user',
          type: 'message',
          content: developer.splice(0),
        })
      if (item.type === 'function_call' && item.namespace) {
        const { namespace, ...rest } = item
        history.push({ ...rest, name: flattenName(namespace, item.name) })
      } else if (!(item.type === 'reasoning' && !item.content?.length)) {
        history.push(item)
      }
    }
    if (developer.length)
      history.push({ role: 'user', type: 'message', content: developer })
    if (prefix.length) {
      if (body.instructions)
        prefix.unshift({ type: 'input_text', text: body.instructions })
      delete body.instructions
      history.unshift({
        role: 'system',
        type: 'message',
        content: [
          {
            type: 'input_text',
            text: prefix.map((part) => part.text ?? '').join('\n\n'),
          },
        ],
      })
    }
    body.input = history
  }
  return (frame) => {
    for (const item of [
      frame.item,
      ...(frame.output ?? []),
      ...(frame.response?.output ?? []),
    ]) {
      if (item?.type === 'function_call' && namespaces.has(item.name))
        Object.assign(item, namespaces.get(item.name))
    }
    return frame
  }
}
