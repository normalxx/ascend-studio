// Fast, deterministic search shared by the MCP picker and the inference budget.
// Ignore URLs and repository identifiers as search terms. Preserve operation names.
const concepts=[
  [/拉取请求|合并请求|合入请求|\bprs?\b|pull[ _-]?requests?/i,['pull_request','pull requests','list_prs']],
  [/检查状态|持续集成|检查结果|流水线|\bci\b/i,['check_runs','checks','workflow runs','build status']],
  [/议题|问题列表|工单|缺陷|\bissues?\b/i,['issue','ticket']],
  [/仓库|代码库|repo\b/i,['repository','repo']],
  [/提交记录|提交历史|提交信息|commit/i,['commit','git_log']],
  [/版本发布|发布版本|最新版本/i,['release']],
  [/搜索|检索|查找|搜一下|查询|查一下|搜寻|find|search/i,['search','find','query']],
  [/列出|列表|有哪些|列举|清单|list/i,['list']],
  [/打开|访问|前往|导航|进入|浏览网页|go to|navigate/i,['browser_navigate','navigate','open']],
  [/浏览器|页面|网页|https?:\/\/|website|web page/i,['browser_','page']],
  [/快照|页面结构|页面内容|可访问性|网页内容|snapshot/i,['browser_snapshot','snapshot','accessibility']],
  [/截屏|截图|屏幕捕获|screenshot/i,['take_screenshot','screenshot']],
  [/点击|单击|按一下|点一下|click/i,['browser_click','click']],
  [/标签页|选项卡|切换标签/i,['browser_tabs','tabs']],
  [/键盘|按键|回车|方向键|按下/i,['press_key','keyboard']],
  [/填写表单|填表/i,['fill_form','fill form']],
  [/输入|键入|填写/i,['browser_type','type_text','fill']],
  [/文件树|目录树|目录结构/i,['file_tree','directory_tree','tree']],
  [/文件名|按名称|文件搜索/i,['find_files','file_search','glob']],
  [/读取文件|读文件|读取文本|查看文件/i,['read_file','read_text','read file']],
  [/图片尺寸|图像大小|图片大小/i,['image_size','image_dimensions']],
  [/电子表格|工作表|表格|单元格/i,['sheet','xlsx','excel','spreadsheet']],
  [/数据库|数据表|查表/i,['sqlite','database','table']],
  [/表结构|字段信息/i,['schema','columns']],
  [/压缩包|解压/i,['zip','archive']],
  [/校验和|摘要校验|哈希/i,['sha256','checksum','hash']],
  [/提取文本|抽取文字/i,['extract_text','text_extract']],
  [/天气|气温|天气预报/i,['weather','forecast']],
  [/时间转换|时区|时间戳/i,['time_zone','timezone','timestamp']],
  [/日程|日历|会议/i,['calendar','event','meeting']],
  [/邮件|邮箱/i,['email','mail']],
]
export function rankTools(tools,question,server='') {
  const raw=String(question??'').slice(0,4096).toLowerCase()
  const q=raw.replace(/https?:\/\/[^\s，。？！；\u3400-\u9fff]+/gi,' ')
    .replace(/(?:^|[\s:])[\w.-]+\/[\w.-]+/g,' ').trim()
  const intent=concepts.filter(([re])=>re.test(q)).map(([,aliases])=>aliases)
  if (/https?:\/\//.test(raw) && !intent.length) intent.push(['browser_navigate'])
  const tokens=new Set((q.match(/[a-z0-9_-]{2,}|[\u3400-\u9fff]{2,}/g)??[]).slice(0,42))
  for (const token of [...tokens]) {
    if (/^[\u3400-\u9fff]/.test(token))
      for(let i=1;i<Math.min(token.length,22);i++) tokens.add(token.slice(i-1,i+1))
  }
  return tools.map(t=>{
    const name=t.name.toLowerCase()
    const group=(server || name.split('__').slice(0,-1).join(' ')).toLowerCase()
    const stem=name.replace(/^.*?__/,'').replaceAll('-','_')
    const detail=String(t.description??'').toLowerCase().slice(0,800)
    const words=stem.replaceAll('_',' ')
    let score=q && (q===name || q===stem || q===words)?5000:0
    for(const aliases of intent) {
      const op=aliases.find(a=>stem.includes(a) || words.includes(a))
      if (op) score+=op.length>6?52:28
      else if (aliases.some(a=>detail.includes(a) || detail.includes(a.replaceAll('_',' ')))) score+=10
    }
    for (const token of tokens) {
      if (token===name || token===stem) score+=1200
      else if (stem.includes(token)) score+=25
      else if (group.includes(token)) score+=6
      else if (detail.includes(token)) score+=8
    }
    return {t,score}
  }).sort((a,b)=>b.score-a.score || a.t.name.localeCompare(b.t.name,'en'))
}

// Send descriptions for a bounded working set, leaving the original JSON
// schemas intact. An unselected tool cannot be invoked in this turn.
export function selectDefinitions(catalog,query,budget,estimate,initial=true) {
  const ranked=rankTools(catalog,query)
  const ceiling=budget<1500?5:budget<4500?9:14
  const picked=[]
  let remaining=budget
  for (const {t,score} of ranked) {
    if (picked.length>=ceiling || (!score && (picked.length || !initial))) break
    const compact={...t,description:String(t.description??'').slice(0,230)}
    const cost=estimate(compact)+3
    if (cost>remaining) continue
    if (!score && !/browser_(navigate|snapshot)$/.test(t.name)) continue
    remaining-=cost
    picked.push(compact)
  }
  return picked.sort((a,b)=>a.name.localeCompare(b.name,'en'))
}
