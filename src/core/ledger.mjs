import {createHash} from 'node:crypto'
import {stat} from 'node:fs/promises'
import {projectPath,readProject} from './project.mjs'

// Keep physical source lines even for CRLF and quoted multiline cells.
// Reject broken rows instead of shifting columns or making a partial total.
export function ledgerTable(path,source) {
  if(!/\.[ct]sv$/i.test(path)||typeof source!=='string'||Buffer.byteLength(source)>256*1024||
     source.includes('\0')||!source.isWellFormed())throw Error('Use a UTF-8 CSV or TSV up to 256 KiB.')
  const sep=/\.tsv$/i.test(path)?'\t':','
  const rows=[]
  let cells=[],value='',line=1,first=line,quote=false,closed=false
  const fail=()=>{throw Error('Invalid ledger at line '+line+'.')}
  const push=()=>{
    if(cells.length>=128)fail()
    cells.push(value)
    value=''
    closed=false
  }
  const finish=()=>{
    if(cells.length||value||closed){
      push()
      if(rows.length>20000||rows.length&&rows[0].cells.length!==cells.length)fail()
      rows.push({line:first,cells})
      cells=[]
    }
  }
  for(let i=Number(source.startsWith('\ufeff'));i<source.length;i++){
    const ch=source[i]
    if(ch==='\r'||ch==='\n'){
      if(ch==='\r'&&source[i+1]==='\n')i++
      if(quote)value+='\n'
      else finish()
      line++
      if(!quote)first=line
    }else if(quote){
      if(ch!=='"')value+=ch
      else if(source[i+1]==='"'){value+='"';i++}
      else {quote=false;closed=true}
    }else if(ch===sep)push()
    else if(closed)fail()
    else if(ch==='"'){
      if(value)fail()
      quote=true
    }else value+=ch
  }
  if(quote)fail()
  finish()
  const headers=rows.shift()?.cells.map(v=>v.trim())||[]
  if(headers.length<2||headers.some(h=>!h||h.length>96||/[\p{Cc}\p{Cf}]/u.test(h))||
     new Set(headers.map(h=>h.normalize('NFKC').toLowerCase())).size!==headers.length)
    throw Error('Use at least two distinct, nonempty column names.')
  return {path,headers,rows,hash:createHash('sha256').update(source).digest('hex')}
}

export async function readLedgers(workspace,paths,signal) {
  if(paths.length!==2||paths.some(p=>typeof p!=='string'||!/\.[ct]sv$/i.test(p))||
     new Set(paths.map(p=>p.replaceAll('\\','/').split('/').filter(s=>s&&s!=='.').join('/').normalize('NFC').toLowerCase())).size!==2)
    throw Error('Select two different CSV or TSV files.')
  const files=await Promise.all(paths.map(async p=>stat(await projectPath(workspace,p),{bigint:true})))
  if(files[0].dev===files[1].dev&&files[0].ino===files[1].ino)throw Error('Select two different ledgers.')
  const entries=await Promise.all(paths.map(async path=>{
    signal?.throwIfAborted()
    const source=await readProject(workspace,path)
    signal?.throwIfAborted()
    return [path,source]
  }))
  return new Map(entries)
}

function cents(text){
  const m=/^([+-]?)(\d{1,22}|\d{1,3}(?:,\d{3}){1,6})(?:\.(\d{1,2}))?$/.exec(text.trim())
  if(!m)return null
  return (m[1]==='-'?-1n:1n)*BigInt(m[2].replaceAll(',','')+(m[3]||'').padEnd(2,'0'))
}
function money(value){
  const digits=(value<0n?-value:value).toString().padStart(3,'0')
  return (value<0n?'-':'')+digits.slice(0,-2)+'.'+digits.slice(-2)
}
const validID=s=>s&&s===s.trim()&&s.length<=128&&!/[\p{Cc}\p{Cf}]/u.test(s)&&
  !/^[=+@-]/u.test(s.normalize('NFKC').trimStart())
const currencyName=/^(?:currency(?:[ _-]?code)?|ccy|币种|货币(?:代码)?)$/i

// Every source row belongs to one group. Bad keys never pair, even with
// another bad key. Report duplicate groups without netting their amounts.
export function reconcile(tables,columns) {
  if(tables.length!==2||!Array.isArray(columns)||columns.length!==4)
    throw Error('Select key and amount columns for both sources.')
  const groups=new Map(),currencies=new Set(),balances=[]
  const currencyColumns=tables.map(({headers})=>headers.filter(h=>currencyName.test(h)))
  const withUnit=currencyColumns.some(c=>c.length)
  if(withUnit&&currencyColumns.some(c=>c.length!==1))
    throw Error('Supply a single currency column in both ledgers, or neither.')
  const sources=tables.map(({path,hash,rows,headers},i)=>{
    const [key,amount]=columns.slice(i*2,i*2+2)
    const ki=headers.indexOf(key),ai=headers.indexOf(amount)
    const ci=headers.indexOf(currencyColumns[i][0])
    if(ki<0||ai<0||ki===ai||ki===ci||ai===ci)throw Error('Check the exact key and amount column names.')
    let sum=0n,invalidAmounts=0,invalidKeys=0
    for(const {line,cells} of rows){
      const raw=cells[ki],value=cents(cells[ai])
      if(withUnit){
        const code=cells[ci].trim().toUpperCase()
        if(!/^[A-Z]{3}$/.test(code)||currencies.add(code).size>1)
          throw Error('Split the data into one currency code before comparing.')
      }
      const id=validID(raw)?raw:null
      if(id===null)invalidKeys++
      if(value===null)invalidAmounts++
      else sum+=value
      const token=id??Symbol()
      const group=groups.get(token)??{id,sides:[[],[]]}
      group.sides[i].push({line,value})
      groups.set(token,group)
    }
    balances.push(sum)
    return {path,sha256:hash,key,amount,rows:rows.length,invalidKeys,invalidAmounts,total:money(sum)}
  })
  const details=[]
  const counts={match:0,mismatch:0,left_only:0,right_only:0,duplicate:0,invalid:0}
  let paired=0n,other=0n
  const seen=[0,0]
  for(const {id,sides} of groups.values()){
    const [a,b]=sides
    const invalid=!id||sides.some(list=>list.some(v=>v.value===null))
    const duplicate=a.length>1||b.length>1
    const sums=sides.map((list,i)=>{
      seen[i]+=list.length
      return list.reduce((n,r)=>n+(r.value??0n),0n)
    })
    const diff=sums[0]-sums[1]
    const comparable=!duplicate&&!invalid&&a.length&&b.length
    if(comparable)paired+=diff
    else other+=diff
    const status=invalid?'invalid':duplicate?'duplicate':!a.length?'right_only':
      !b.length?'left_only':diff===0n?'match':'mismatch'
    counts[status]++
    const [left,right]=sides.map((list,i)=>({
      lines:list.map(row=>row.line),knownTotal:money(sums[i]),
      badAmounts:list.filter(row=>row.value===null).map(row=>row.line)
    }))
    details.push({id,status,duplicate,left,right,delta:comparable?money(diff):null})
  }
  const balance=balances[0]-balances[1]
  if(sources.some((s,i)=>seen[i]!==s.rows)||balance!==paired+other)
    throw Error('Ledger balance check failed.')
  return {sources,currency:[...currencies][0]??null,counts,groups:details.length,
    exceptions:details.length-counts.match,knownDelta:money(balance),
    pairedDelta:money(paired),unpairedKnownDelta:money(other),details}
}

export async function ledgerPage(workspace,a,signal){
  const input=await readLedgers(workspace,[a.path,a.other],signal)
  const {details,...report}=reconcile([...input].map(([p,s])=>ledgerTable(p,s)),
    [a.key,a.amount,a.otherKey??a.key,a.otherAmount??a.amount])
  const start=(a.start??1)-1
  const rows=details.filter(r=>r.status!=='match')
  const compact=({lines,badAmounts,knownTotal})=>({knownTotal,rows:lines.length,
    lines:lines.slice(0,12),invalidAmounts:badAmounts.length,badAmounts:badAmounts.slice(0,12),
    moreLines:lines.length>12})
  const issues=rows.slice(start,start+Math.min(20,a.limit??12)).map(({left,right,...issue})=>
    ({...issue,left:compact(left),right:compact(right)}))
  return {...report,issues,nextStart:start+issues.length<rows.length?start+issues.length+1:null}
}
