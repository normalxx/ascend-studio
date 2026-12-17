function matches(value, schema = {}) {
  if (schema.enum && !schema.enum.includes(value)) return false
  const type = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value
  const types = [schema.type].flat()
  if (schema.type && !types.includes(type) &&
      !(types.includes('integer') && Number.isSafeInteger(value))) return false
  if (type === 'number') {
    return Number.isFinite(value) &&
      (schema.minimum == null || value >= schema.minimum) &&
      (schema.maximum == null || value <= schema.maximum) &&
      (typeof schema.exclusiveMinimum !== 'number' || value > schema.exclusiveMinimum) &&
      (typeof schema.exclusiveMaximum !== 'number' || value < schema.exclusiveMaximum)
  }
  if (type === 'array') return value.every(v=>matches(v,schema.items))
  if (type !== 'object') return true
  if (schema.required?.some(k=>!Object.hasOwn(value,k))) return false
  return Object.entries(value).every(([key,v])=>{
    if (['__proto__','prototype','constructor'].includes(key)) return false
    if (Object.hasOwn(schema.properties ?? {},key)) return matches(v,schema.properties[key])
    return schema.additionalProperties !== false
  })
}

// Shared by the native text adapter and the agent for structured provider calls.
export function validReadRange({ start = 1, end = Number.MAX_SAFE_INTEGER }) {
  return Number.isSafeInteger(start) && start >= 1 &&
    Number.isSafeInteger(end) && end >= start
}

export function validArguments(tool, args) {
  return !!tool && !!args && typeof args === 'object' && !Array.isArray(args) &&
    matches(args, tool.parameters) && (tool.name !== 'read_file' || validReadRange(args))
}
