// Shared by the composer and the main process. Execution always re-checks
// the entire request, including restrictions, before opening any connection.
export const textOnlyRequest = q =>
  /(?:仅|只)(?:需|想|要)?(?:讨论|解释|讲解|举例|展示示例|给代码|给出代码|写示例)|(?:不要|禁止|别|无需|不用|不允许|切勿)\s*(?:实际|真的|真正|直接)?\s*(?:(?:执行|运行|调用|使用)(?:任何|任何的|这些|这个|此)?(?:工具|命令|调用|示例|操作|函数)|(?:执行|运行|调用)(?=[\s。！!，,；;？?]|$))|\b(?:just|only)\s+(?:discuss|explain|show an? example)|\b(?:do not|don['’]t|never)\s+(?:actually\s+)?(?:execute|run|invoke|call|use\s+(?:any\s+)?tools?)\b|(?:用英语|用英文|英语|英文)怎么说|翻译(?:成|为)|\btranslate\b/i.test(q)
export const forbidsWrites = q =>
  /只读|仅分析|只分析|只查看|只检查|仅查看|不要动(?:任何)?(?:文件|代码)|(?:不要|无需|别|禁止|不用|不许|不允许|不)(?:直接|实际|做任何|进行|做)?(?:修改|改动|更改|写入|编辑|保存|执行|运行|提交|发布|部署|安装|落盘|动代码|改代码)|\bread[- ]only\b|\b(?:no|without|do not|don['’]t|never)\s+(?:any\s+)?(?:changes?|modif\w*|edits?|writ\w*|run|execut\w*|push|commits?|install\w*)\b/i.test(q)
export const forbidsNetwork = q =>
  /(?:不要|无需|别|禁止|不用|不许|不允许|不)\s*(?:上网|联网|访问网络|访问\s*GitHub|打开\s*GitHub|查询网络)|(?:仅|只)(?:限)?离线|离线模式|\b(?:offline only|no (?:network|internet|web)|do not (?:browse|go online|access github|open github))\b/i.test(q)
export const localInference = q =>
  /纯本地|(?:仅|只)(?:用|在|限)?(?:本机|本地)(?:模型|推理|处理|执行|回答|运行|完成|分析|[ ，,。]|$)|不要(?:调用|用|发给|发到|发送到)?(?:云端|云模型|远程模型)|\blocal (?:models? )?only\b|\bno cloud\b/i.test(q)
export const independentReview = q =>
  /独立(?:评审|审核|审阅|复核|验证|检查)|(?:另一个|第二个|不同的?)模型.{0,12}(?:复核|评审|审阅|检查)|\bindependent\s+(?:audit|review|verification)\b/i.test(q)

const segment = /^[a-z0-9][a-z0-9_.-]{0,99}$/i
const refPattern = /^(?!.*\.\.)(?!.*\/\/)[a-z0-9_.-]+(?:\/[a-z0-9_.-]+)*$/i
export function cleanRepo(value='') {
  const parts = String(value).trim().replace(/^https:\/\/github\.com\//i,'').replace(/\/$/,'').replace(/\.git$/i,'').split('/')
  if (parts.length !== 2 || !/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i.test(parts[0]) ||
      !segment.test(parts[1]) || parts[1].includes('..')) return ''
  return parts.join('/')
}
export const safeRef = value => typeof value==='string' && value.length<=180 &&
  refPattern.test(value) && value.split('/').every(p=>p!=='.' && !p.endsWith('.'))
export const safeFile = path => typeof path==='string' && path.length<=320 &&
  path.split('/').every(p=>/^[a-z\d_][a-z\d_.-]{0,119}$/i.test(p) && !p.includes('..')) &&
  !/\.(?:key|pem|pfx|env|kdbx|p12|enc)$/i.test(path)
export function githubTarget(value) {
  const raw = String(value).trim().replace(/\/$/,'')
  // Accept only the two URL suffixes we generate ourselves. Do not pass
  // arbitrary query parameters, fragments or encoded separators to a reader.
  if (raw.endsWith('#readme') && !/[?#]/.test(raw.slice(0,-7))) {
    const base=githubTarget(raw.slice(0,-7))
    if (base?.kind==='repo' || base?.kind==='branch') return {...base,kind:'readme'}
    return
  }
  const list=raw.match(/^(https:\/\/github\.com\/[^/?#]+\/[^/?#]+\/pulls)\?page=([1-9]\d?|100)$/i)
  if (list) {
    const base=githubTarget(list[1])
    if (base?.kind==='pulls') return {...base,page:Number(list[2])}
    return
  }
  if (!/^https:\/\/github\.com(?:\/|$)/i.test(raw) || /[?#\\%\s]/.test(raw)) return
  const [owner,name,part,...tail] = raw.slice('https://github.com/'.length).split('/')
  if (!owner && !name) return {kind:'home'}
  if (!name) return
  const repo = cleanRepo(owner+'/'+name)
  if (!repo) return
  if (!part && !tail.length) return {kind:'repo',repo}
  const [num,sub] = tail
  if (['pull','issues'].includes(part) && /^[1-9]\d{0,8}$/.test(num) &&
      (tail.length===1 || (part==='pull' && tail.length===2 && /^(checks|files|commits)$/.test(sub))))
    return {kind:part==='pull'?'pull':'issue',repo,num:+num,...(sub?{view:sub}:{})}
  if (part==='commit' && tail.length===1 && /^[0-9a-f]{7,40}$/i.test(num)) return {kind:'commit',repo,ref:num}
  if (part==='blob' && safeRef(num) && safeFile(tail.slice(1).join('/')))
    return {kind:'file',repo,ref:num,path:tail.slice(1).join('/')}
  if (part==='tree' && safeRef(tail.join('/'))) return {kind:'branch',repo,ref:tail.join('/')}
  if (part==='releases' && (!tail.length || (num==='latest' && tail.length===1))) return {kind:'release',repo}
  if (part==='releases' && num==='tag' && safeRef(tail.slice(1).join('/')))
    return {kind:'release',repo,ref:tail.slice(1).join('/')}
  if (part==='pulls' && !tail.length) return {kind:'pulls',repo}
}
export function githubIntent(input, previous) {
  let q = String(input).trim()
  if (!q || q.length>700 || /[\x60<>]/.test(q)) return
  // Only unwrap an exact self-link. A misleading label, code example or
  // another link must never be used to infer the navigation destination.
  q=q.replace(/\[(https:\/\/github\.com\/[^\s()[\]]+)\]\(\1\)/g,'$1')
  if (/[\[\]]/.test(q)) return
  if (/^https:\/\/github\.com\/\S+\r?\n\s*(?:github\s*)?(?:请)?(?:用|使用|open in|use)\s*(?:谷歌|google\s*chrome|google|chrome)(?:浏览器)?(?:打开)?[。.]?$/i.test(q))
    q=q.replace(/[\r\n]+/g,' ')
  if (/[\r\n]/.test(q)) return
  const urls = q.match(/https?:\/\/[^\s，。；！？、）)>\]】]+/ig) || []
  if (urls.length>1) return
  let target = urls.length ? githubTarget(urls[0]) : null
  const remainder = urls.length ? q.replace(urls[0],' ') : q
  if (textOnlyRequest(remainder) || forbidsNetwork(remainder) ||
      /(?:如何|怎么)(?:在|使用|访问|打开|创建|提交|查看)|(?:不要|请勿|别|不用|禁止|无需)(?:再)?\s*(?:打开|读取|访问|查询|查|看|用|使用|通过)|示例|举例|例子|教程|是什么意思|给我代码|解释一下.*含义|写一|编写|帮我(?:合并|创建|发布|推送|提交)|\b(?:how to|how do|example|tutorial|write|create|merge this|publish|push|implement|(?:don't|don’t|do not|never) (?:open|use|read|visit|launch|access))\b/i.test(remainder)) return
  const open = /打开|跳转到|用\s*(?:谷歌|google|chrome)|\b(?:open|launch|use (?:google )?chrome)\b/i.test(remainder)
  const explicit = /github|仓库|repo\b/i.test(q)
  const number = remainder.match(/(?:\bpr|pull request|合并请求|拉取请求|issue|议题)\s*#?\s*([1-9]\d{0,8})(?!\d)/i)
  const checks = /(?:\bCI\b|checks?\b|持续集成|检查结果|构建状态|流水线)/i.test(remainder)
  const follow = /(?:继续|刚才|上个|这个|再看|接着|然后|下一页|next page|follow up|its (?:ci|checks))/i.test(remainder)
  if (urls.length && !target) return explicit ? {kind:'invalid'} : undefined
  if (!explicit && !number && !(follow && (checks || previous))) return
  if (/(?:修改|修复|改代码|实现|创建|发布|提交代码|推送|部署|克隆|下载|新建|运行测试|审批|点批准|合并到|发评论|\b(?:fix|edit|run tests?|clone|download|comment on)\b)/i.test(remainder) &&
      !forbidsWrites(remainder)) return
  const short = remainder.match(/(?:^|[\s:：，(]|仓库|项目|github)([a-z0-9.-]+\/[a-z0-9_.-]+)/i)?.[1]
  const repo = target?.repo || cleanRepo(short)
  if (number) target = {kind:/issue|议题/i.test(number[0])?'issue':'pull',repo,num:+number[1]}
  if (/审核|审批结果|复审|review|批准了吗/i.test(remainder)) {
    if (!target && follow && !repo && previous?.kind==='pull')
      target={kind:'pull',repo:previous.repo,num:previous.num}
    if (target?.kind==='pull') target.reviews=true
  }
  if (/readme|自述文件|项目说明文档/i.test(remainder) && (repo || (follow && previous?.repo)) &&
      (!target || ['branch','repo'].includes(target.kind))) {
    const from=target || (!repo && previous)
    return {kind:'readme',repo:repo||previous.repo,...(from?.kind==='branch'?{ref:from.ref}:{}),open}
  }
  if (target && target.kind!=='repo' && target.kind!=='home') return {...target,open}
  const ref = remainder.match(/(?:commit|提交)\s*([a-f0-9]{7,40})\b/i)?.[1]
  const branch = remainder.match(/(?:branch|分支)\s+([a-z0-9_./-]+)/i)?.[1]
  if (ref) target={kind:'commit',repo,ref}
  else if (branch && safeRef(branch)) target={kind:'branch',repo,ref:branch}
  else if (/release|最新版本|最新发布/i.test(remainder)) target={kind:'release',repo}
  else if (/\bPRs?\b|pull requests?|拉取请求/i.test(remainder)) target={kind:'pulls',repo}
  else if (follow && previous && /下一页|next page/i.test(remainder) && previous.kind==='pulls')
    target=previous.page>=100 ? {kind:'invalid'} : {kind:'pulls',repo:previous.repo,page:(previous.page??1)+1}
  else if (checks && follow) target=previous?.kind==='pull' ? {...previous,view:'checks'} : {kind:'missing'}
  else if (repo) target={kind:'repo',repo}
  else if (/github/i.test(q) && open && !/仓库|repo/i.test(q)) target={kind:'home'}
  else if (explicit && /(?:github.*仓库|github repo|仓库.*github)/i.test(q)) target={kind:'repo'}
  if (target) return {...target,open}
}

// Only a whole, unambiguous user command can reach the project-script path.
// The model never supplies arbitrary shell fragments or selects the cwd.
export function projectCheck(text) {
  if (textOnlyRequest(text) || forbidsNetwork(text) || forbidsWrites(text)) return
  const m=String(text).trim().match(/^(?:(?:请|帮我|麻烦|在当前项目中?|在工作区中?|本地|直接|please)\s*)*(?:(?:运行|执行|跑|run)\s*(?:一次|一下|下)?\s*)?\x60?npm\s+(test|run\s+(?:test|lint|build|check|typecheck|test:unit|test:integration))\x60?(?:\s*[,，并]?\s*(?:并)?(?:告诉我|汇报|查看|检查|report)?(?:测试)?结果)?[。.！!]?$/i)
  if (!m) return
  return m[1].toLowerCase().replace(/^run\s+/,'')
}
