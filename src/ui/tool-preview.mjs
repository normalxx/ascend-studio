import {english} from './locale.mjs'
import {uniqueJson} from '../models/strict-json.mjs'

const t=(zh,en)=>english?en:zh
const names={
  file_info:t('文件信息','File information'),text_stats:t('文本统计','Text statistics'),
  csv_read:t('预览表格','Preview CSV or TSV'),csv_filter:t('筛选表格','Filter CSV or TSV'),
  csv_stats:t('数值列统计','Column statistics'),csv_columns:t('查看表头','Column names'),
  xlsx_read:t('预览工作表','Preview spreadsheet'),xlsx_sheets:t('工作表列表','Sheet names'),
  sqlite_query:t('查询数据库','Query SQLite'),read_lines:t('按行读取文本','Read lines'),
  text_search:t('搜索工作区','Search workspace'),diff_files:t('比较文件','Compare files'),
}
export function localToolTitle(tool) {
  if(Object.hasOwn(names,tool.name))return names[tool.name]
  return english?tool.name.replaceAll('_',' '):tool.description?.split(/[，。]/)[0]||tool.name
}

const labels={
  lines:t('行数','Lines'),characters:t('字符','Characters'),words:t('词数','Words'),bytes:t('字节','Bytes'),
  count:t('有效数值','Values'),skipped:t('已跳过','Skipped'),sum:t('总和','Sum'),
  mean:t('平均值','Mean'),min:t('最小值','Minimum'),max:t('最大值','Maximum'),
  modified:t('修改时间','Modified'),directory:t('类型','Type'),
}
const metrics={
  text_stats:['lines','characters','words','bytes'],
  csv_stats:['count','skipped','sum','mean','min','max'],
  file_info:['directory','bytes','modified'],
}
function facts(el,keys,data){
  const group=el('dl','tool-facts')
  for(const key of keys) {
    if(!Object.hasOwn(data,key))return
    let value=data[key]
    if(key==='directory')value=value?t('目录','Directory'):t('文件','File')
    if(key==='modified')value=new Date(value).toLocaleString(english?'en-US':'zh-CN')
    const entry=el('div')
    entry.append(el('dt','',labels[key]),el('dd','',String(value??'—')))
    group.append(entry)
  }
  return group
}
function tabulate(el,head,rows) {
  if(!Array.isArray(head)||!head.length||!Array.isArray(rows))return
  const box=el('div','tool-grid')
  const table=el('table')
  const add=(target,cells,tag)=>{
    const line=el('tr')
    for(const cell of cells.slice(0,12))line.append(el(tag,'',String(cell??'—')))
    target.append(line)
  }
  const header=el('thead'),body=el('tbody')
  add(header,head,'th')
  for(const row of rows.slice(0,40)) {
    if(!Array.isArray(row)||row.length!==head.length)return
    add(body,row,'td')
  }
  const size=t('返回 '+rows.length+' 行 · '+head.length+' 列',
    rows.length+(rows.length===1?' row':' rows')+' · '+head.length+(head.length===1?' column':' columns'))
  const cut=head.length>12||rows.length>40
  table.append(el('caption','',size+(cut?t(' · 预览已折叠部分数据',' · Partial preview'):'')),header,body)
  box.append(table)
  box.tabIndex=0
  return box
}
// Never parse unsanitized server content or render a tool result as markup.
// Only known built-ins have a display contract. Preserve source for insertion.
export function preview(el,name,text) {
  let data
  try {data=uniqueJson(text)}catch{return}
  if(!data||typeof data!=='object')return
  if(Object.hasOwn(metrics,name))return facts(el,metrics[name],data)
  if(name==='sqlite_query'){
    if(!Array.isArray(data.rows)||data.rows.some(row=>!Array.isArray(row)||row.some(x=>
      typeof x==='number'&&(!Number.isFinite(x)||Number.isInteger(x)&&!Number.isSafeInteger(x)))))return
    return tabulate(el,data.columns,data.rows)
  }
  if(!Array.isArray(data))return
  if(!['csv_read','csv_filter','xlsx_read'].includes(name))return
  if(!data.length)return el('p','',t('未返回记录','No rows returned'))
  if(data.some(row=>!row||Array.isArray(row)||typeof row!=='object'))return
  if(name==='xlsx_read'){
    // Cells may be sparse, so retain their spreadsheet coordinates.
    const cells=data.flatMap(row=>Object.entries(row))
    return tabulate(el,[t('单元格','Cell'),t('内容','Value')],cells)
  }
  const keys=Object.keys(data[0])
  if(data.some(row=>Object.keys(row).length!==keys.length||keys.some(k=>!Object.hasOwn(row,k))))return
  return tabulate(el,keys,data.map(row=>keys.map(key=>row[key])))
}
