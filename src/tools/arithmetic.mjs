// A bounded parser for scalar, decimal expressions from local models. Keep
// operations exact as rational numbers. No evaluation of JavaScript or shell.
export const wantsMath = text => /算式|计算|算出|求和|合计|应付金额|净收入|\b(?:calculate|compute|total cost|amount due)\b/i.test(text)

export function calculate(expression) {
  const invalid=()=>{throw Error('请输入仅含数字、括号和四则运算的算式。')}
  if (typeof expression!=='string' || !expression || expression.length>240) invalid()
  const source=expression.replaceAll('×','*').replaceAll('÷','/').replaceAll('−','-')
    .replaceAll('（','(').replaceAll('）',')')
  const tokens=source.match(/\d+(?:\.\d+)?|[-+*/()]|\S/g) ?? []
  if (!tokens.length || tokens.length>110) invalid()
  let index=0
  function atom() {
    const token=tokens[index++]
    if (token==='-') {const [n,d]=atom();return [-n,d]}
    if (token==='+') return atom()
    if (token==='(') {
      const value=add()
      if (tokens[index++]!==')') invalid()
      return value
    }
    if (!/^\d{1,32}(?:\.\d{1,18})?$/.test(token)) invalid()
    const [a,b='']=token.split('.')
    return [BigInt(a+b),10n**BigInt(b.length)]
  }
  function multiply() {
    let [n,d]=atom()
    while (['*','/'].includes(tokens[index])) {
      const op=tokens[index++]
      const [a,b]=atom()
      if (op==='*') {n*=a;d*=b}
      else {
        if (a===0n) throw Error('不能除以零。')
        n*=b;d*=a
      }
    }
    return [n,d]
  }
  function add() {
    let [n,d]=multiply()
    while (['+','-'].includes(tokens[index])) {
      const op=tokens[index++]
      const [a,b]=multiply()
      n=n*b+(op==='+'?a:-a)*d
      d*=b
    }
    return [n,d]
  }
  let [n,d]=add()
  if (index!==tokens.length) invalid()
  if (d<0n) {n=-n;d=-d}
  const sign=n<0n?'-':''
  if (n<0n) n=-n
  const factor=10n**12n
  const rounded=(n*factor+d/2n)/d
  const decimal=(rounded%factor).toString().padStart(12,'0').replace(/0+$/,'')
  const value=sign+(rounded/factor).toString()+(decimal?'.'+decimal:'')
  return {expression,value,approximate:(n*factor)%d!==0n}
}

// Check literal, single-line equalities only. Don't guess formulas from natural
// language, source code, ranges or numeric series. Never rewrite model prose.
export function disagreements(text) {
  if (/\x60\x60\x60|~~~/.test(text)) return []
  const found=[]
  for (const line of text.split('\n').slice(0,100)) {
    const parts=line.replace(/[ \t]+/g,' ').replaceAll('＝','=').split('=')
    if (parts.length<2 || parts.length>10) continue
    const first=parts[0].replace(/^.*?[：:]/,'').trim()
    const last=parts.at(-1).match(/^\s*(-?\d+(?:\.\d+)?)(?=\s|元|[。.!]|$)/)?.[1]
    if (!last || !/[+*/×÷−]|\s-\s/.test(first) || first.length>240) continue
    try {
      const result=calculate(first)
      if (!result.approximate && result.value!==calculate(last).value) found.push(result)
    } catch {}
  }
  return found.slice(0,4)
}
