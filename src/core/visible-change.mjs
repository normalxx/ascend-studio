// Count new occurrences in actual text or form values. A static caption
// must not pass a changed-value assertion. Preserve numeric boundaries.
function occurrences(state,expected) {
  const text=[state.text,...state.values].join('\n').normalize('NFC')
  const token=expected.trim().normalize('NFC')
  if(!token)return 0
  let n=0,from=0
  for(;;){
    const i=text.indexOf(token,from)
    if(i<0)return n
    from=i+token.length
    if(/^\d/u.test(token)&&/(?:[\d+\-−]|\d[.,])$/u.test(text.slice(Math.max(0,i-2),i)))continue
    if(/\d$/u.test(token)&&/^(?:\d|[,.]\d)/u.test(text.slice(from,from+2)))continue
    ++n
  }
}

export function visibleChange(a,b,step) {
  const value=s=>JSON.stringify([s.text,s.values,s.buttons.map(v=>[v.label,v.checked]),s.board.hash])
  if(value(a)===value(b))return false
  return !step.expect||occurrences(b,step.expect)>occurrences(a,step.expect)
}
