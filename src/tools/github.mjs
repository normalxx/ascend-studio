import {lstat, readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {cleanRepo,safeRef,safeFile,githubTarget} from '../core/intent.mjs'
import {maskSecrets} from '../core/privacy.mjs'

const api = 'https://api.github.com'
const website = 'https://github.com'
const sha = value=>/^[a-f0-9]{40}$/i.test(value)
const label = (value,n=130)=>maskSecrets(String(value ?? ''))
  .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\x60\[\]<>\\*_#]/g,' ').replace(/https?:\/\//ig,'')
  .replace(/\s+/g,' ').trim().slice(0,n)
const fail = (message,code='invalid')=>Object.assign(Error(message),{code})
export function githubURL(target) {
  const {kind,repo,num,ref,view,page=1} = target
  if (kind==='home') return website+'/'
  if (!repo || cleanRepo(repo)!==repo) throw fail('请提供 GitHub 仓库名，例如 owner/repo。')
  const base = website+'/'+repo
  if (kind==='repo') return base
  if (kind==='file' && safeRef(ref) && !ref.includes('/') && safeFile(target.path))
    return base+'/blob/'+ref+'/'+target.path
  if (kind==='readme' && (!ref || safeRef(ref))) return base+(ref?'/tree/'+ref:'')+'#readme'
  if (kind==='release' && (!ref || safeRef(ref))) return base+'/releases/'+(ref?'tag/'+ref:'latest')
  if (kind==='pulls' && Number.isSafeInteger(page) && page>=1 && page<=100)
    return base+'/pulls'+(page===1?'':'?page='+page)
  if (kind==='commit' && /^[a-f0-9]{7,40}$/i.test(ref)) return base+'/commit/'+ref
  if (kind==='branch' && safeRef(ref)) return base+'/tree/'+ref
  if (['pull','issue'].includes(kind) && Number.isSafeInteger(num) && num>0 && num<1e9)
    return base+(kind==='pull'?'/pull/':'/issues/')+num+
      (kind==='pull' && ['checks','files','commits'].includes(view)?'/'+view:'')
  throw fail('暂不支持该 GitHub 目标，请提供仓库、PR、Issue、分支、提交或最新版本链接。')
}

export async function projectRepos(workspace) {
  try {
    // No shell, Git helper, config includes, URL credentials or custom hosts.
    const dir = join(workspace,'.git')
    const file = join(dir,'config')
    const git = await lstat(dir)
    if (git.isSymbolicLink() || !git.isDirectory()) return []
    const info = await lstat(file)
    if (!info.isFile() || info.isSymbolicLink() || info.size>262144) return []
    const repos = new Set()
    let remote = false
    for (const line of (await readFile(file,'utf8')).split(/\r?\n/)) {
      if (/^\s*\[/.test(line)) remote = /^\s*\[remote "[^"]+"\]\s*$/i.test(line)
      if (!remote) continue
      const value = line.match(/^\s*url\s*=\s*(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^\s]+)\s*$/i)?.[1]
      const repo = cleanRepo(value)
      if (repo) repos.add(repo)
    }
    return [...repos].slice(0,8)
  } catch { return [] }
}

function problem(response) {
  const s = response.status
  const limit = response.headers.get('x-ratelimit-remaining')==='0'
  const delay = response.headers.get('retry-after')
  const when = /^\d{1,7}$/.test(delay) ? ' 请在 '+delay+' 秒后重试。' : ' 请稍后重试。'
  if (s===429 || (s===403 && (limit || delay)))
    return fail('GitHub 请求超过限额 ('+s+')。'+when,'quota')
  if (s===401) return fail('GitHub 凭据失效 (401)，请在连接与工具中重新验证。','auth')
  if (s===403) return fail('GitHub 拒绝读取 (403)，请检查仓库权限和访问策略。','permission')
  if (s===404) return fail('无法确认目标是否存在，或当前账号是否可见 (404)。','unknown')
  if (s>=300 && s<400) return fail('GitHub 地址发生重定向，请确认新地址后重试。','redirect')
  if (s===407) return fail('网络代理需要身份验证 (407)。','proxy')
  return fail('GitHub 读取失败 (HTTP '+s+')。','http')
}
export function networkProblem(err) {
  const code = String(err?.cause?.code || err?.code || '')+' '+String(err?.message || '')
  if (/ENOTFOUND|EAI_AGAIN|NAME_NOT_RESOLVED/i.test(code)) return fail('无法解析 api.github.com，请检查 DNS。','dns')
  if (/PROXY|TUNNEL_CONNECTION/i.test(code)) return fail('无法连接代理，请检查系统代理设置。','proxy')
  if (/CERT|TLS|SSL/i.test(code)) return fail('GitHub TLS 校验失败，请检查证书与系统时间。','tls')
  if (/TIMEOUT|TIMED_OUT/i.test(code) || err?.name==='TimeoutError') return fail('GitHub 读取超时，请检查网络。','timeout')
  return fail('GitHub 连接中断，请检查网络后重试。','offline')
}

// Every URL is built from validated fields. Never send a token to links or
// pagination URLs returned by a repository. Omit cookies and prevent redirects.
function reader({signal,request=fetch,authorize=()=>'',repo,timeout=18000}) {
  const deadline = AbortSignal.timeout(timeout)
  const stop = signal ? AbortSignal.any([deadline,signal]) : deadline
  const scope = '/repos/'+repo
  return async path=>{
    if (path!=='/user' && path!==scope && !path.startsWith(scope+'/')) throw fail('仓库范围不匹配。')
    stop.throwIfAborted()
    const token = authorize(repo)
    const headers = {accept:'application/vnd.github+json','user-agent':'Ascend-Studio'}
    if (token) headers.authorization='Bearer '+token
    let res,raw
    try {
      res = await request(api+path,{method:'GET',headers,credentials:'omit',redirect:'manual',signal:stop})
      stop.throwIfAborted()
      if (!res.ok) {
        await res.body?.cancel().catch(()=>{})
        throw Object.assign(problem(res),{httpStatus:res.status})
      }
      const chunks=[]
      let bytes=0
      for await (const chunk of res.body) {
        bytes+=chunk.byteLength
        if (bytes>3*1024*1024) throw fail('GitHub 响应过大，未读取完整结果。','size')
        chunks.push(chunk)
      }
      raw=Buffer.concat(chunks).toString('utf8')
    } catch (err) {
      signal?.throwIfAborted()
      if (deadline.aborted) throw networkProblem(deadline.reason)
      if (err.github || ['quota','auth','permission','unknown','redirect','proxy','http','size'].includes(err.code)) throw err
      throw networkProblem(err)
    }
    stop.throwIfAborted()
    authorize(repo) // a revoked grant invalidates even an in-flight result
    try { return JSON.parse(raw) } catch { throw fail('GitHub 数据不完整，未采用本次响应。','format') }
  }
}

export async function verifyGithub(repo,token,storage,options={}) {
  repo=cleanRepo(repo)
  if (!repo || !/^[A-Za-z0-9_]{20,255}$/.test(token)) throw fail('请提供仓库名及有效的只读令牌。')
  if (!storage.isEncryptionAvailable()) throw fail('系统安全存储不可用。')
  const get=reader({...options,repo,authorize:()=>token})
  const user = await get('/user')
  const project = await get('/repos/'+repo)
  if (!user?.login || project?.full_name?.toLowerCase()!==repo.toLowerCase())
    throw fail('未通过仓库只读验证。')
  return {id:randomUUID(),repo,login:label(user.login,60),protected:storage.encryptString(token).toString('base64')}
}

export function repoAccess(current,storage,repo) {
  const row = current()
  const match = row && row.repo.toLowerCase()===repo?.toLowerCase()
  const id = match ? row.id : 'anonymous'
  const authorize = target=>{
    if (target!==repo) throw fail('仓库范围不匹配。')
    if (!match) return ''
    const active = current()
    if (!active || active.id!==id || active.repo!==row.repo) throw fail('GitHub 授权已撤销。','revoked')
    try { return storage.decryptString(Buffer.from(active.protected,'base64')) }
    catch { throw fail('无法解密 GitHub 授权，请重新验证。','auth') }
  }
  return {id,login:match?row.login:null,authorize}
}

const bad=()=>{ throw fail('GitHub 返回的版本与目标不匹配，未采用本次响应。','mismatch') }
const statuses={success:'通过',failure:'失败',cancelled:'取消',timed_out:'超时',action_required:'需操作',
  neutral:'中性',skipped:'跳过',in_progress:'进行中',queued:'排队中',completed:'已结束',pending:'待处理',error:'错误'}
function report(state) { return Object.hasOwn(statuses,state) ? statuses[state] : label(state||'未知') }

async function checksFor(get,root,ref,tr,english) {
  const rows=[]
  let total=0,truncated=false
  for (let page=1;page<=3;page++) {
    const set = await get(root+'/commits/'+ref+'/check-runs?per_page=100&page='+page)
    if (!Array.isArray(set?.check_runs) || !Number.isSafeInteger(set.total_count)) bad()
    total=set.total_count
    for (const check of set.check_runs) {
      if (check?.head_sha!==ref) bad()
      rows.push([label(check.name),check.conclusion || check.status])
    }
    if (rows.length>=total) break
    if (!set.check_runs.length) break
  }
  if (total!==rows.length) truncated=true
  const legacy = await get(root+'/commits/'+ref+'/status?per_page=100')
  if (legacy?.sha!==ref || !Array.isArray(legacy.statuses)) bad()
  if (legacy.total_count>legacy.statuses.length) truncated=true
  for (const check of legacy.statuses) rows.push([label(check.context),check.state])
  const passed = rows.filter(([,s])=>s==='success').length
  const other = rows.filter(([,s])=>s!=='success')
  const lines = rows.length ? [tr('检查通过 ','Checks passed ')+passed+' / '+rows.length,
    ...other.slice(0,20).map(([name,s])=>'- '+name+' · '+(english?label(s):report(s)))] : [tr('该提交暂无可核实的检查记录。','No checks could be verified for this commit.')]
  if (other.length>20) lines.push(tr('其余 '+(other.length-20)+' 项见检查页面。','See the checks page for the remaining results.'))
  if (truncated) lines.push(tr('检查列表不完整。','Incomplete list of checks.'))
  return {lines,partial:truncated || !rows.length}
}

async function fileAtCommit(get,root,{kind,repo,ref,path},tr) {
  let revision=ref || (await get(root)).default_branch
  // In a blob link the ref and path share the same separators. Only extend
  // a missing ref with components already present in the approved URL.
  // Do not try other paths after resolving a commit, even on a file 404.
  let head
  for (let depth=1; ;depth++) {
    if (!safeRef(revision)) bad()
    try {
      head=(await get(root+'/commits/'+encodeURIComponent(revision)))?.sha
      break
    } catch (err) {
      if (kind!=='file' || depth>=4 || ![404,422].includes(err.httpStatus) ||
          !path.includes('/') || /^[0-9a-f]{7,40}$/i.test(revision)) throw err
      const slash=path.indexOf('/')
      revision+='/'+path.slice(0,slash)
      path=path.slice(slash+1)
    }
  }
  if (!sha(head) || (/^[0-9a-f]{7,40}$/i.test(revision) &&
      !head.toLowerCase().startsWith(revision.toLowerCase()))) bad()
  const file=await get(root+(kind==='readme'?'/readme':'/contents/'+path)+'?ref='+head)
  if (file?.type!=='file' || file.encoding!=='base64' || typeof file.content!=='string' ||
      !safeFile(file.path) || !sha(file.sha) || (path && file.path!==path) || file.submodule_git_url ||
      file.target || !Number.isSafeInteger(file.size) || file.size>1024*1024) bad()
  const bytes=Buffer.from(file.content,'base64')
  if (bytes.length!==file.size || bytes.includes(0)) bad()
  let text
  try {text=new TextDecoder('utf-8',{fatal:true}).decode(bytes)} catch {bad()}
  const partial=text.length>16000
  const visible=maskSecrets(text.slice(0,16000)).replace(/[\u202a-\u202e\u2066-\u2069]/g,'')
  const fence='~'.repeat(1+Math.max(2,...(visible.match(/~+/g)??[]).map(s=>s.length)))
  const url=website+'/'+repo+'/blob/'+head+'/'+file.path
  const lines=['**'+repo+' · '+label(file.path,240)+'**',
    '['+head.slice(0,12)+']('+url+')',fence+'text\n'+visible+'\n'+fence]
  if(partial) lines.push(tr('只显示文件开头，完整内容请打开版本链接。','Excerpt only. Open the commit link for the entire file.'))
  return {lines,head,partial}
}

async function reviewRows(get,root,num,head,tr) {
  const reviews=await get(root+'/pulls/'+num+'/reviews?per_page=100')
  if (!Array.isArray(reviews)) bad()
  const verdicts=new Map()
  let old=0
  for (const r of reviews) {
    if (r.commit_id!==head) {old++;continue}
    if (!r.user?.login || !['APPROVED','CHANGES_REQUESTED','DISMISSED'].includes(r.state)) continue
    verdicts.set(r.user.login,r.state)
  }
  const lines=[tr('当前提交的审核记录','Reviews on this commit')]
  const states={APPROVED:tr('已批准','Approved'),CHANGES_REQUESTED:tr('要求修改','Changes requested'),
    DISMISSED:tr('已撤销','Dismissed')}
  for (const [login,state] of verdicts) lines.push('- '+label(login)+' · '+states[state])
  if (!verdicts.size) lines.push(tr('未查到针对当前版本的审批结论。','No decision found on this revision.'))
  if (old) lines.push(tr('其他版本的审核记录未计入。','Excluded reviews on other revisions.'))
  if (reviews.length===100) lines.push(tr('仅核对前 100 条记录。','Only the first 100 reviews were checked.'))
  lines.push(tr('能否合并还取决于分支规则和检查结果。','Branch protection and checks also affect merge eligibility.'))
  return {lines,partial:reviews.length===100}
}

export async function readGithub(target,options={}) {
  const tr=(zh,en)=>options.english?en:zh
  const url=githubURL(target)
  const {repo,kind,num,ref,page=1}=target
  if (kind==='home') throw fail('请指定 GitHub 仓库。')
  const get=reader({...options,repo})
  const root='/repos/'+repo
  let partial=false,head
  const lines=[]
  if (kind==='readme' || kind==='file') {
    const file=await fileAtCommit(get,root,target,tr)
    head=file.head
    lines.push(...file.lines)
    partial=file.partial
  } else if (kind==='pull' || kind==='issue') {
    const item=await get(root+(kind==='pull'?'/pulls/':'/issues/')+num)
    if (item?.number!==num || !['open','closed'].includes(item.state)) bad()
    lines.push('**'+repo+' · '+(kind==='pull'?'PR':'Issue')+' #'+num+'**',
      label(item.title,200),item.merged?tr('已合并','Merged'):item.state==='open'?(item.draft?tr('草稿','Draft'):tr('开放中','Open')):tr('已关闭','Closed'))
    if (kind==='pull') {
      head=item.head?.sha
      if (!sha(head) || item.base?.repo?.full_name?.toLowerCase()!==repo.toLowerCase()) bad()
      lines.push(label(item.head.ref)+' → '+label(item.base.ref),
        tr('版本 [','Revision [')+head.slice(0,12)+']('+website+'/'+repo+'/commit/'+head+')')
      if (Number.isSafeInteger(item.changed_files)) lines.push(tr('涉及 '+item.changed_files+' 个文件',item.changed_files+' changed files'))
      lines.push(tr('[查看检查](','[View checks](')+website+'/'+repo+'/pull/'+num+'/checks)')
      try {
        const checks=await checksFor(get,root,head,tr,options.english)
        lines.push(...checks.lines)
        partial=checks.partial
      } catch (err) {
        options.signal?.throwIfAborted()
        if (err.code==='revoked' || err.code==='auth') throw err
        lines.push(tr('检查未核实 · '+err.message,'Checks unverified · '+label(err.code)))
        partial=true
      }
      if (target.reviews) {
        const reviews=await reviewRows(get,root,num,head,tr)
        lines.push(...reviews.lines)
        partial ||= reviews.partial
        if ((await get(root+'/pulls/'+num))?.head?.sha!==head) bad()
      }
      if (target.view==='files' || target.view==='commits') {
        const files=target.view==='files'
        const entries=await get(root+'/pulls/'+num+'/'+target.view+'?per_page=30')
        if (!Array.isArray(entries)) bad()
        const confirm=await get(root+'/pulls/'+num)
        if (confirm?.head?.sha!==head) bad()
        for (const item of entries) lines.push('- '+(files ? label(item.filename,180) :
          (sha(item.sha)?item.sha.slice(0,10)+' · '+label(item.commit?.message):bad())))
        if (item[files?'changed_files':'commits']>entries.length) {lines.push(tr('仅列前 30 项，完整列表见来源。','Showing the first 30 results.'));partial=true}
      }
    }
  } else if (kind==='pulls') {
    const items=await get(root+'/pulls?state=open&per_page=10&page='+page)
    if (!Array.isArray(items)) bad()
    lines.push('**'+repo+tr(' · 开放的 PR · 第 '+page+' 页',' · Open PRs · Page '+page)+'**')
    for(const item of items) {
      const link=githubURL({repo,kind:'pull',num:item.number})
      lines.push('- [#'+item.number+']('+link+') '+label(item.title))
    }
    if (!items.length) lines.push(tr('本页没有开放的 PR。','No open pull requests on this page.'))
    if (items.length===10 && page<100) lines.push(tr('可发送“下一页”继续查看。','Send “next page” to continue.'))
  } else if (kind==='release') {
    const release=await get(root+'/releases/'+(ref?'tags/'+encodeURIComponent(ref):'latest'))
    if (!release?.tag_name || (ref && release.tag_name!==ref)) bad()
    const title=ref ? tr(' · 指定版本',' · Release') : tr(' · 最新正式版',' · Latest release')
    lines.push('**'+repo+title+'**',label(release.tag_name),label(release.name),label(release.published_at))
  } else if (kind==='commit' || kind==='branch') {
    const data = await get(root+(kind==='branch'?'/branches/':'/commits/')+encodeURIComponent(ref))
    const entry=kind==='branch'?data.commit:data
    head=entry?.sha
    if (!sha(head) || (kind==='commit' && !head.startsWith(ref.toLowerCase())) ||
        (kind==='branch' && data.name!==ref)) bad()
    lines.push('**'+repo+(kind==='branch'?' · '+label(ref):'')+'**',
      '['+head+']('+website+'/'+repo+'/commit/'+head+')',label(entry.commit?.message,280))
  } else {
    const data=await get(root)
    if (data?.full_name?.toLowerCase()!==repo.toLowerCase()) bad()
    lines.push('**'+repo+'**',label(data.description,260),tr('默认分支 · ','Default branch · ')+label(data.default_branch))
  }
  const at=new Date().toISOString()
  lines.push(tr('[GitHub 来源](','[Source on GitHub](')+url+') · '+at)
  return {partial,head,at,url,text:lines.filter(Boolean).join('\n\n')}
}

export function githubRun({target,workspace,previous,policy,access,ask,notify,open,request,identity,saveTarget,
  grant,remember,english=false,offline=false}) {
  const controller=new AbortController()
  const {signal}=controller
  const tr=(cn,en)=>english?en:cn
  const flow={kind:'github',tasks:[],peak:0,models:[],warnings:[],permissions:'research',
    phase:'direct',privateContext:true}
  const publish=()=>notify({type:'agent:flow',flow:structuredClone(flow)})
  const reply=(text,status='partial')=>{
    signal.throwIfAborted()
    notify({type:'agent:delta',delta:text})
    flow.phase=status
    publish()
    return {status}
  }
  async function run() {
    publish()
    if (offline) return reply(tr('本对话已关闭外部访问，未连接 GitHub。可在权限设置中恢复联网。',
      'This conversation is offline. Enable external access to connect to GitHub.'))
    if (policy==='chat') return reply(tr('只对话模式未连接 GitHub。请切换到自动或查询模式。',
      'Chat mode keeps GitHub offline. Choose Auto or Research to read it.'))
    if (['invalid','missing'].includes(target.kind))
      return reply(tr('请提供完整的 GitHub 仓库或 PR 链接，不含密码、查询参数与片段。','Provide a GitHub repository or pull request URL without credentials, query parameters or fragments.'))
    let chosen={...target}
    if (chosen.kind!=='home' && !chosen.repo) {
      const repos=[...new Set([cleanRepo(previous?.repo),...await projectRepos(workspace)].filter(Boolean))]
      if (repos.length===1) chosen.repo=repos[0]
      else {
        const answer=await ask({title:tr('选择 GitHub 仓库','Choose a GitHub repository'),
          detail:tr('这一步只选择目标，还不会联网。','This step only selects the repository.'),
          questions:[{id:'repo',question:tr('仓库短名或链接','Repository owner/name or URL'),
            options:repos.map(label=>({label})),isOther:true}]})
        signal.throwIfAborted()
        const choice=answer?.content?.answers?.[0]
        const entered=choice?.custom?.trim() || choice?.selected?.[0]
        if (!entered) return reply(tr('已取消，未连接 GitHub。','Cancelled. No GitHub request was sent.'))
        chosen.repo=cleanRepo(entered) || githubTarget(entered)?.repo
        if (!chosen.repo) return reply(tr('请使用 owner/repo 或完整的 HTTPS 仓库地址。','Use owner/repo or an HTTPS repository URL.'))
      }
    }
    const url=githubURL(chosen)
    const launch=chosen.open || chosen.kind==='home'
    const account=launch?null:identity(chosen.repo)
    const key=launch?'':[account.id,chosen.repo,chosen.num,chosen.kind,chosen.ref,chosen.path,chosen.page ?? 1,
      ['files','commits'].includes(chosen.view)?chosen.view:'',!!chosen.reviews].join('|')
    const reusable=!launch && access!=='ask'
    const allowed=reusable && grant(key) ? true : await ask({
      title:launch?tr('在 Google Chrome 中打开','Open in Google Chrome'):tr('只读访问 GitHub','Read GitHub'),
      detail:[url,launch?tr('将使用 Chrome 当前的登录状态。Studio 不读取浏览器 Cookie。','Uses your Chrome profile. Studio does not read browser cookies.'):
        tr('仅向 api.github.com 读取该目标及其检查状态。内容保留在本机。','Read this target and its checks from api.github.com. Results stay on this computer.'),
        !launch && (account.login?'GitHub · '+account.login:tr('无需登录 · 公开读取','Public read · No login'))].filter(Boolean).join('\n'),
      ...(reusable?{choices:[{id:'session',label:tr('本对话同一目标','This target in this chat')}]}:{})})
    signal.throwIfAborted()
    if (!allowed) return reply(tr('已拒绝，未连接 GitHub。','Declined. No GitHub request was sent.'))
    if (reusable && allowed.choice==='session') remember(key)
    const event={type:'agent:tool',id:randomUUID(),name:launch?'Google Chrome':'GitHub',title:url,detail:url}
    notify({...event,status:'running'})
    try {
      if (launch) {
        await open(url)
        signal.throwIfAborted()
        notify({...event,status:'completed'})
        if (chosen.repo) saveTarget(chosen)
        return reply(tr('已交给 Google Chrome 打开','Sent to Google Chrome')+' · [GitHub]('+url+')','completed')
      }
      const result=await readGithub(chosen,{request,signal,authorize:account.authorize,english})
      signal.throwIfAborted()
      saveTarget(chosen)
      flow.source={url,head:result.head,at:result.at}
      notify({...event,status:result.partial?'partial':'completed',detail:url})
      return reply(result.text,result.partial?'partial':'completed')
    } catch(err) {
      signal.throwIfAborted()
      notify({...event,status:'failed',detail:err.message})
      return reply(err.message+'\n\n[GitHub]('+url+')')
    }
  }
  return {run,cancel:()=>controller.abort(),close:()=>controller.abort()}
}
