import {isDeepStrictEqual} from 'node:util'

// Never fetch remote schemas or run provider-supplied code. Resolve only
// document-local references and bound recursion and combinator expansion.
function matches(value, schema = {}, root=schema,depth=0,limit={left:50000}) {
  if (++depth>48 || --limit.left<0) throw Error('Tool schema too complex')
  if (typeof schema==='boolean') return schema
  if (!schema || Array.isArray(schema) || typeof schema!=='object') return false
  const check=(child,rule)=>matches(child,rule,root,depth,limit)
  const same=rule=>check(value,rule)
  if (schema.$ref) {
    if (!schema.$ref.startsWith('#/')) return false
    let rule=root
    for(const token of schema.$ref.slice(2).split('/')) {
      const key=token.replaceAll('~1','/').replaceAll('~0','~')
      if (!Object.hasOwn(rule,key)) return false
      rule=rule[key]
    }
    if (!same(rule)) return false
  }
  if (schema.enum && !schema.enum.some(v=>isDeepStrictEqual(v,value))) return false
  if (Object.hasOwn(schema,'const') && !isDeepStrictEqual(value,schema.const)) return false
  if (schema.allOf && !schema.allOf.every(same)) return false
  if (schema.anyOf && !schema.anyOf.some(same)) return false
  if (schema.oneOf && schema.oneOf.filter(same).length!==1) return false
  if (Object.hasOwn(schema,'not') && same(schema.not)) return false
  if (Object.hasOwn(schema,'if') && !same(same(schema.if) ? schema.then : schema.else)) return false
  const type = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value
  const types = [schema.type].flat()
  if (schema.type && !types.includes(type) &&
      !(types.includes('integer') && Number.isSafeInteger(value))) return false
  if (type==='number') {
    if (schema.multipleOf!==undefined) {
      const factor=value/schema.multipleOf
      if (!(schema.multipleOf>0) || Math.abs(factor-Math.round(factor))>1e-9) return false
    }
    return Number.isFinite(value) &&
      (schema.minimum==null || value>=schema.minimum) &&
      (schema.maximum==null || value<=schema.maximum) &&
      (typeof schema.exclusiveMinimum!=='number' || value>schema.exclusiveMinimum) &&
      (typeof schema.exclusiveMaximum!=='number' || value<schema.exclusiveMaximum)
  }
  if (type==='string') {
    if (schema.minLength!=null || schema.maxLength!=null) {
      const n=[...value].length
      if (n<schema.minLength || n>schema.maxLength) return false
    }
    if (schema.pattern!=null) {
      // Accept simple, anchored identifiers. Reject complex or unbounded
      // server patterns instead of running untrusted expressions on user input.
      const pat=schema.pattern
      if (typeof pat!=='string' || pat.length>160 || value.length>8192 ||
          /[()|]|\\[1-9]/.test(pat) || (pat.match(/[+*?{]/g)??[]).length>1) return false
      if (!new RegExp(pat,'u').test(value)) return false
    }
    return true
  }
  if (type==='array') {
    if (value.length<schema.minItems || value.length>schema.maxItems) return false
    if (schema.uniqueItems && (value.length>512 || value.some((v,i)=>value.slice(0,i).some(x=>isDeepStrictEqual(v,x))))) return false
    if (schema.contains) {
      const n=value.filter(v=>check(v,schema.contains)).length
      if (n<(schema.minContains??1) || n>schema.maxContains) return false
    }
    const prefix=schema.prefixItems??(Array.isArray(schema.items)?schema.items:[])
    return value.every((v,i)=>check(v,i<prefix.length ? prefix[i] :
      Array.isArray(schema.items)?schema.additionalItems:schema.items))
  }
  if (type!=='object') return ['null','boolean'].includes(type)
  const keys=Object.keys(value)
  if (keys.length<schema.minProperties || keys.length>schema.maxProperties) return false
  if (schema.required?.some(k=>!Object.hasOwn(value,k))) return false
  if (schema.patternProperties || schema.unevaluatedProperties!==undefined) return false
  for(const [key,required] of Object.entries(schema.dependentRequired??{}))
    if (Object.hasOwn(value,key) && required.some(k=>!Object.hasOwn(value,k))) return false
  for(const [key,rule] of Object.entries(schema.dependentSchemas??{}))
    if (Object.hasOwn(value,key) && !same(rule)) return false
  return keys.every(key=>{
    if (['__proto__','prototype','constructor'].includes(key)) return false
    if (schema.propertyNames && !check(key,schema.propertyNames)) return false
    const rule=Object.hasOwn(schema.properties??{},key)?schema.properties[key]:schema.additionalProperties
    return check(value[key],rule)
  })
}

// Shared by the native text adapter and the agent for structured provider calls.
export function validReadRange({start, end, cursor}) {
  if (cursor!==undefined&&(!Number.isSafeInteger(cursor)||cursor<1||cursor>48))return false
  if (start===undefined) start=1
  if (end===undefined) end=Number.MAX_SAFE_INTEGER
  return Number.isSafeInteger(start) && start >= 1 &&
    Number.isSafeInteger(end) && end >= start
}

export function validArguments(tool, args) {
  try {
    return !!tool && !!args && typeof args==='object' && !Array.isArray(args) &&
      matches(args, tool.parameters) && (tool.name!=='read_file' || validReadRange(args))
  } catch { return false }
}
