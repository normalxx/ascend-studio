import assert from 'node:assert/strict'
import {indirect} from './tool-indirect.mjs'
import {rankTools,selectDefinitions} from '../../src/core/tool-search.mjs'
import {estimate} from '../../src/core/context.mjs'
// Human-readable labels. These phrases are evaluation data only, never
// imported into the agent or exposed to the model.
export const cases=[
 ['csv_reconcile','按订单号对账订单和收款流水','Reconcile these two ledgers and list exceptions'],
 ['file_tree','看看项目的目录结构','Print the folder tree in this workspace'],
 ['find_files','按文件名找带 refund 的文件','Find files named receipt in the project'],
 ['file_info','报告这张图片文件的大小和修改时间','When was report.md last modified?'],
 ['file_sha256','校验安装包的 SHA256','Compute the SHA-256 digest of the installer file'],
 ['file_types','按扩展名统计项目文件数量','How many files of each extension do we have?'],
 ['read_lines','读取 server.ts 第 26 到 50 行','Show lines 7 to 12 of server.ts'],
 ['tail','只给我日志的最后十行','Show the last twenty lines of app.log'],
 ['text_search','全文搜索项目里出现的 missingId','Search for this exact text in the workspace'],
 ['find_symbols','查找 calculateTax 的函数定义','Locate the definition of the function refundCents'],
 ['text_stats','统计文本中的字符数和行数','Count the lines and characters in notes.txt'],
 ['diff_files','对比两个文件具体的差异','Compare two files line by line'],
 ['code_outline','给我源代码结构大纲','Summarize the code outline of a file'],
 ['js_check','检查 JavaScript 语法','Is index.js syntactically valid?'],
 ['npm_manifest','项目有哪些 npm 脚本和依赖','List the scripts from package.json'],
 ['json_read','读取 JSON 配置下的 server 字段','Read the port field in config.json'],
 ['json_validate','校验这份 JSON 格式','Check whether this JSON is valid'],
 ['yaml_read','读一下 yaml 文件的内容','Show the settings in service.yml'],
 ['markdown_outline','提取 Markdown 的标题层级','List all headings in the README.md document'],
 ['image_info','这张图的像素尺寸是多少','Get the image dimensions of banner.png'],
 ['pdf_read','提取 PDF 正文','Read text on page three of this PDF'],
 ['pdf_info','检查 PDF 页数','How many pages are in the PDF file?'],
 ['clock','伦敦当地现在几点','What time is it in Tokyo?'],
 ['text_sha256','给这段字符串算 SHA256','Hash the literal text with SHA256'],
 ['url_parse','拆解 URL 的查询参数','Parse the host and query of this URL'],
 ['calculate','计算算式 45.8 * 19','Calculate the sum of 9 and 15'],
 ['csv_columns','列出 CSV 的列名','Which column headers are in the CSV?'],
 ['csv_read','预览 CSV 前五行','Read the first rows of table.csv'],
 ['csv_filter','只筛选 CSV 里地区为华东的记录','Filter the CSV by order status'],
 ['csv_stats','统计 CSV 中金额列的均值','Compute summary statistics for a CSV column'],
 ['sqlite_tables','数据库里有哪些表','List tables in the SQLite file'],
 ['sqlite_schema','看下订单表的字段结构','Describe the SQLite table schema'],
 ['zip_list','列出压缩包里的文件','List all entries in this ZIP archive'],
 ['zip_read','读取压缩包里的说明文件内容','Read notes.txt inside bundle.zip'],
 ['xlsx_sheets','Excel 有哪些工作表','Give me the sheet names in the workbook'],
 ['xlsx_read','读取 Excel 销售工作表数据','Show cells in an XLSX spreadsheet'],
 ['docx_read','提取 Word 文档内容','Read the DOCX report'],
 ['pptx_read','读取幻灯片里的文本','Extract the text from a PowerPoint deck'],
 ['html_links','从本地 HTML 提取所有超链接','List links in the saved HTML file'],
 ['html_text','提取 HTML 正文文本','Show the plain text of the HTML document'],
 ['toml_read','读取 toml 配置','Inspect pyproject.toml'],
 ['python_check','检查 Python 脚本语法','Validate Python syntax in billing.py'],
 ['python_symbols','列出 Python 中的函数和类','Find all classes in the Python script'],
 ['git_branch','看一下目前所在的分支','What is the current Git branch?'],
 ['git_branches','列出所有本地分支','Show local Git branches'],
 ['git_tags','查看仓库版本标签','List Git tags'],
 ['git_log','看看最近的提交记录','Show the recent commit history'],
 ['git_files','列出 Git 跟踪的文件','Which files are tracked by Git?'],
 ['git_status','哪些文件还没提交','Show the working tree status'],
 ['git_diff','查看未提交的补丁内容','Show the git diff for pending changes'],
 ['browser_navigate','访问这个网址 https://example.com/','Open https://example.com/docs in a browser'],
 ['browser_snapshot','获取网页结构快照','Take a page accessibility snapshot'],
 ['browser_click','点击页面上的保存按钮','Click the submit button'],
 ['browser_type','在搜索框输入文本','Type a value in the search box'],
 ['browser_press_key','按一下回车键','Press Enter on the keyboard'],
 ['browser_take_screenshot','给网页截个图','Take a screenshot of this page'],
 ['browser_tabs','切换到第二个标签页','Switch to the second browser tab'],
 ['browser_fill_form','填写这张完整的表单','Fill several form fields'],
 ['browser_hover','把鼠标悬停在左侧菜单','Hover over the settings menu'],
 ['browser_navigate_back','返回上一页','Go back in the browser'],
 ['browser_network_requests','列出网页发过的网络请求','List all network requests'],
]

// Evaluate discovery against the current tools returned by the two servers.
// These checks measure retrieval only. The hardware suite checks real calls.
export function verifyRetrieval(tools) {
  const catalog=tools.map(({name,description,inputSchema})=>({name,description,parameters:inputSchema}))
  const labels=[...cases,...indirect].flatMap(([id,...questions])=>
    questions.map(q=>({name:id.startsWith('browser_')?id:'studio_local__'+id,q})))
  assert.equal(labels.length,162)
  for(const budget of [1100,3100]){
    let first=0,enabled=0,recovered=0
    for(const {name,q} of labels) {
      const goal=catalog.find(t=>t.name===name)
      assert.ok(goal,name)
      if(rankTools(catalog,q)[0].t.name===name)first++
      const selected=selectDefinitions(catalog,q,budget,estimate,true,9)
      const match=selected.find(t=>t.name===name)
      if(match){
        enabled++
        assert.equal(match.parameters,goal.parameters)
      }
      assert.ok(estimate(selected)<=budget)
      const explicit=selectDefinitions(catalog,name,budget,estimate,false,9)
      if(explicit.some(t=>t.name===name))recovered++
    }
    console.log('Tool selection',catalog.length,budget,{first,enabled,recovered,total:labels.length})
    assert.ok(first>=156)
    assert.equal(enabled,labels.length)
    assert.equal(recovered,labels.length)
  }
}
