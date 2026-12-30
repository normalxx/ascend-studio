// Fast, deterministic search shared by the MCP picker and the inference budget.
// Ignore URLs and repository identifiers as search terms. Preserve operation names.
// Rank names more strongly than untrusted tool descriptions. The aliases
// describe operations, not grants. Matching a synonym never invokes a tool.
const concepts=[
  [/对[账帐]|核对.{0,16}(?:流水|账单|金额)|\breconcil(?:e|ing|iation)\b|ledger discrepancies/i,['csv_reconcile']],
  [/\b(?:bytes?|how big|dimensions of a file)\b|占用空间|文件多大/i,['file_info','file_size']],
  [/工作区改动|本地改动|没入库|未跟踪|\b(?:untracked|uncommitted)\b/i,['git_status','status']],
  [/本地.*分支|\bbranch(?:es)?\b.*\blocal(?:ly)?\b/i,['git_branches','list_branches']],
  [/文件.{0,12}(?:有效|坏了|出错)|格式.{0,9}(?:对吗|正确)/i,['validate','syntax']],
  [/出现过|引用过|哪里用|引用位置|\b(?:references?|occurrences?|usages?)\b/i,['text_search','search_text']],
  [/\bdeclarations?\b|声明位置|跳到定义/i,['find_symbols','symbol_search','go_to_definition']],
  [/checksum|校验和|校验文件/i,['file_sha256','file_hash']],
  [/\b(?:png|jpeg|jpg|webp|gif)\b|多宽|多高|宽度|高度/i,['image_info','image_dimensions']],
  [/\b(?:excel|workbook|xlsx)\b.*\btabs?\b|\btabs?\b.*(?:excel|workbook|xlsx)/i,['xlsx_sheets','list_sheets']],
  [/\bcsv\b.*\b(?:above|below|greater|less|where|matching)\b|满足条件|高于|大于|低于/i,['csv_filter','filter_rows']],
  [/表.{0,8}(?:字段|类型|列定义)|表结构/i,['sqlite_schema','table_schema']],
  [/控制台|console (?:errors?|messages?|logs?)/i,['browser_console_messages','console_logs']],
  [/(?:请求|调用).{0,6}接口|网络面板|请求列表/i,['browser_network_requests','network_requests']],
  [/控件|网页.{0,7}元素|accessible elements|interactive elements/i,['browser_snapshot','snapshot']],
  [/(?:capture|save|take).{0,14}(?:screen|image)|截屏|截.{0,2}图|屏幕捕获|screen ?shot/i,['browser_take_screenshot','take_screenshot','screenshot']],
  [/哪些网页|打开着|标签页|选项卡|切换标签|\b(?:browser|switch|close|show|open|list)\b.{0,36}\btabs?\b/i,['browser_tabs','tabs']],
  [/浏览历史|browser history|previous page|previous url/i,['browser_navigate_back','go_back']],
  [/向[上下]滚|滚轮|上翻|下翻|scroll/i,['browser_mouse_wheel','scroll']],
  [/视口|窗口大小|viewport|\bresize\b/i,['browser_resize','resize']],
  [/加载完|等待|\bwait\b/i,['browser_wait_for','wait_for']],
  [/下拉|选项值|dropdown|select option/i,['browser_select_option','select_option']],
  [/鼠标指针|\bpointer\b|\bmouse over\b/i,['browser_hover','hover']],
  [/文本内容|正文|第.{1,5}页|read\b|extract\b/i,['read','extract_text']],
  [/(?:folder|directory|file)\s+tree|tree\s+(?:of\s+)?(?:files|folders)/i,['file_tree','directory_tree']],
  [/文件大小|修改时间|创建日期|\b(?:last modified|file size|metadata|timestamps?)\b/i,['file_info','file_stat','file_metadata']],
  [/(?:扩展名|后缀|文件类型).{0,8}(?:数量|统计)|(?:统计|数量).{0,8}(?:后缀|扩展名)|(?:extension|type)s?\s+(?:count|distribution)|each extension/i,['file_types','file_counts']],
  [/(?:读取|显示|列出|查看|给我).{0,45}\d.{0,12}行|\blines?\s+\d+|\bline\s+\d+\s+(?:to|through)|first \w+ lines/i,['read_lines','read_file']],
  [/末尾|最后.{0,9}行|\btail\b|last \w+ lines|日志尾|日志.{0,4}尾部/i,['tail','read_tail']],
  [/全文|文本搜索|搜索代码|\b(?:literal|exact text|grep|full[ -]?text|search the code)\b/i,['text_search','search_text','grep']],
  [/(?:函数|符号|类|方法).{0,8}定义|定义位置|definition of|symbol[s ]|where is .+defined/i,['find_symbols','symbol_search','find_definition']],
  [/行数|字符数|词数|\b(?:characters|word count|line count)\b/i,['text_stats','word_count']],
  [/(?:比较|对比|差异).{0,12}文件|compare (?:two )?files|file diff/i,['diff_files','compare_files']],
  [/语法|syntax|syntactic|编译检查/i,['syntax','check']],
  [/javascript|(?:^|\s)[cm]?js\b|(?:check|valid|syntax).{0,32}\.[cm]?js\b|\.[cm]?js.{0,32}(?:语法|valid|syntax)/i,['js_check','javascript']],
  [/package\.json|\bnpm\b|项目依赖/i,['npm_manifest','package_json']],
  [/\bjson\b/i,['json_','json']],
  [/校验|验证格式|是否合法|\bvalid(?:ate|ation)?\b/i,['validate','check']],
  [/\bya?ml\b/i,['yaml_read','yaml']],
  [/大纲|标题层级|章节|目录标题|\b(?:headings?|outline)\b/i,['outline']],
  [/markdown|\.md\b/i,['markdown']],
  [/像素|宽高|分辨率|image (?:size|dimensions)/i,['image_info','image_size']],
  [/\bpdf\b/i,['pdf_']],
  [/页数|how many pages|page count/i,['pdf_info','page_count']],
  [/现在几点|当前时间|此刻.{0,3}时间|当地时间|几点了|\b(?:current time|what time|time now)\b/i,['clock','current_time']],
  [/哈希|散列|校验和|sha-?256|\bdigest\b/i,['sha256','checksum']],
  [/字符串|这段文本|literal text/i,['text_sha256','hash_text']],
  [/拆解|查询参数|解析网址|(?:parse|query).{0,30}url|url.{0,30}(?:parse|query)/i,['url_parse','parse_url']],
  [/\bcsv\b/i,['csv_']],
  [/表头|列名|\b(?:headers|column names)\b/i,['columns','headers']],
  [/筛选|过滤|\bfilter\b/i,['filter']],
  [/均值|总和|数值统计|statistics|average/i,['stats','statistics']],
  [/\b(?:sqlite|database)\b|数据库/i,['sqlite_','database']],
  [/表名|有哪些表|list tables|table names/i,['sqlite_tables','list_tables']],
  [/字段结构|schema|表字段/i,['schema']],
  [/执行查询|查询语句|sql query|\bselect\b.{2,70}\bfrom\b/i,['sqlite_query','sql_query']],
  [/\bzip\b|压缩包/i,['zip_']],
  [/(?:压缩包|zip).{0,23}(?:内容|文本)|read .{0,30}(?:zip|archive)/i,['zip_read','read_archive']],
  [/工作表|电子表格|\b(?:excel|spreadsheet|workbook|xlsx)\b/i,['xlsx_','spreadsheet']],
  [/(?:哪些|列出|所有).{0,10}工作表|工作表名称|sheet names|list sheets/i,['xlsx_sheets','list_sheets']],
  [/\b(?:word (?:file|doc)|docx)\b|word\s*文档/i,['docx_read','word_document']],
  [/幻灯片|演示文稿|\b(?:pptx?|slides?|powerpoint)\b/i,['pptx_read','slides']],
  [/\bhtml\b/i,['html_']],
  [/超链接|所有链接|list links|\bhrefs?\b/i,['links']],
  [/\btoml\b/i,['toml_read','toml']],
  [/\bpython\b|\.py\b/i,['python_']],
  [/函数和类|类名|classes|functions/i,['symbols']],
  [/当前分支|所在的?分支|current (?:git )?branch/i,['git_branch','current_branch']],
  [/本地分支|所有分支|\bbranches\b/i,['git_branches','list_branches']],
  [/版本标签|仓库标签|\bgit tags?\b/i,['git_tags','list_tags']],
  [/跟踪的文件|跟踪文件|tracked (?:by git|files)|ls-files/i,['git_files','ls_files']],
  [/没提交|仓库状态|工作区状态|\b(?:tree|git|repo) status\b/i,['git_status','working_tree']],
  [/未提交的|补丁内容|暂存的差异|\bgit diff\b/i,['git_diff','show_diff']],
  [/悬停|鼠标移到|\bhover\b/i,['browser_hover','hover']],
  [/上一页|浏览器后退|go back|navigate back/i,['browser_navigate_back','go_back']],
  [/滚动|向下翻|\bscroll\b/i,['mouse_wheel','scroll']],
  [/网络请求|network requests|http requests/i,['browser_network_requests','network_requests']],
  [/\btype\b.{0,26}(?:value|text|box|input|field)|输入框/i,['browser_type','type_text']],
  [/填写.{0,7}表单|fill.{0,15}form/i,['browser_fill_form','fill_form']],
  [/\b(?:keyboard|press (?:enter|tab|escape))\b|回车键/i,['browser_press_key','press_key']],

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
  [/点击|单击|按一下|点一下|click/i,['browser_click','click']],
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
  [/时间转换|时区|时间戳|换算.{0,14}时间|convert.{0,25}(?:utc|time)/i,['convert_time','time_zone','timezone','timestamp']],
  [/日程|日历|会议/i,['calendar','event','meeting']],
  [/邮件|邮箱/i,['email','mail']],
]
const noise=new Set('a an and are all at as by for from how in is it of on or our the this that to was what where when which with do we show give me my these any some checking please'.split(' '))
export function rankTools(tools,question,server='') {
  const raw=String(question??'').slice(0,4096).normalize('NFKC').toLowerCase()
  const q=raw.replace(/https?:\/\/[^\s，。？！；\u3400-\u9fff]+/gi,' ')
    .replace(/(?:^|[\s:])[\w.-]+\/[\w.-]+/g,' ').trim()
  const positive=q.replace(/\b(?:without|avoid|don['’]t|do not|no)\s+[\w-]+|(?:不要|避免|禁止)(?:点击|输入|提交|删除|执行|运行|上传)/gi,' ')
  const workbook=/\b(?:workbook|xlsx|excel)\b|工作表/i.test(positive)
  const intent=concepts.filter(([re,terms])=>re.test(positive)&&
    !(workbook && terms.includes('browser_tabs'))).map(([,aliases])=>aliases)
  if (/https?:\/\//.test(raw) && !intent.length) intent.push(['browser_navigate'])
  const tokens=new Set((positive.match(/[a-z0-9_-]{2,}|[\u3400-\u9fff]{2,}/g)??[]).filter(token=>!noise.has(token)).slice(0,42))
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
    const parts=words.split(' ')
    let score=q && (q===name || q===stem || q===words)?5000:0
    for(const aliases of intent) {
      const op=aliases.find(a=>stem.includes(a) || words.includes(a))
      if (op) score+=aliases.includes(stem)||aliases.includes(words) ? 92 : op.length>6?52:28
      else if (aliases.some(a=>detail.includes(a) || detail.includes(a.replaceAll('_',' ')))) score+=10
    }
    for (const token of tokens) {
      if (token===name || token===stem) score+=1200
      else if (parts.includes(token)) score+=39
      else if (stem.includes(token)) score+=25
      else if (group.includes(token)) score+=6
      else if (detail.includes(token)) score+=8
    }
    return {t,score}
  }).sort((a,b)=>b.score-a.score || a.t.name.localeCompare(b.t.name,'en'))
}

// Send descriptions for a bounded working set, leaving the original JSON
// schemas intact. An unselected tool cannot be invoked in this turn.
export function selectDefinitions(catalog,query,budget,estimate,initial=true,limit=Infinity) {
  const ranked=rankTools(catalog,query)
  const ceiling=Math.min(limit,budget<1500?5:budget<4500?9:14)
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
