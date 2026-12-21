const $=id=>document.getElementById(id)
const {request,watch}=window.voice
let english,current,busy=false
const t=(zh,en)=>english?en:zh
const names=()=>({calc:t('计算器','Calculator'),note:t('记事本','Notepad'),paint:t('画图','Paint'),files:t('文件管理器','Explorer')})
function render(){
  $('guide').hidden=!current.actions
  $('guide').disabled=busy
  $('apply').disabled=busy||current.access==='read'&&!['choose','read'].includes(current.op)||
    current.access==='ask'&&current.actions?.length>1||!!current.choices&&!$('choices').value
}
watch(event=>{
  english=event.english
  const step=current=event.step
  document.documentElement.lang=english?'en':'zh-CN'
  $('guide').textContent=t('只标注','Guide')
  $('close').setAttribute('aria-label',t('停止','Stop'))
  $('heading').textContent=t('确认操作','Review action')
  $('target').textContent=step.app
  const {op,goal,app,title,summary,index,actions,choices}=step
  const labelOf=a=>english?a.name:({'blue dot':'蓝点','red dot':'红点','green dot':'绿点'}[a.name]??a.name)
  const labels={
    choose:t('选择窗口','Choose window'),launch:t('打开','Open'),focus:t('切换到','Switch to'),
    write:t('写入空白文档','Write to blank note'),read:t('读取字段','Read field'),
    visual:t('看图定位','Locate visually'),do:t('操作','Operate'),
    click:t('点击','Click'),set:t('替换','Replace'),toggle:t('切换','Toggle')
  }
  $('route').hidden=summary.length===1
  $('route').textContent=summary.map((s,i)=>(i===index?'● ':'')+(names()[s.app]||s.app)).join(' → ')
  $('step').textContent=labels[op]+' · '+(title||names()[app]||app)+(goal&&['read','write'].includes(op)?' · '+goal:'')
  $('actions').replaceChildren()
  for(const a of actions||[]){
    const li=document.createElement('li')
    li.textContent=labels[a.op]+' · '+(labelOf(a)||a.kind)+(a.op==='set'?' · '+JSON.stringify(a.before)+' → '+JSON.stringify(a.value):'')
    $('actions').append(li)
  }
  $('choices').hidden=!choices
  $('choices').replaceChildren(new Option(t('请选择目标窗口','Choose a window'),''))
  for(const c of choices||[])$('choices').add(new Option(c.title,c.id))
  $('apply').textContent=choices?t('继续','Continue'):op==='launch'?t('确认打开','Open app'):t('确认执行','Approve')
  const note=step.access==='read'?t('当前为只读模式','Read only'):step.access==='ask'&&actions?.length>1?
    t('逐次审批仅允许一个动作','Ask mode allows one action'):
    t('请核对目标和动作','Check the target and actions')

  $('status').textContent=(summary.length>1?(index+1)+' / '+summary.length+' · ':'')+note
  render()
})
async function approve(guide){
  if(!current||busy)return
  busy=true
  render()
  $('status').textContent=guide?t('正在标注…','Guiding…'):t('正在执行…','Working…')
  if(await request('approve',{guide,ticket:current.ticket,choice:$('choices').value})){
    $('status').textContent=t('已标注，未执行','Guided only')
    busy=false
    render()
  }
}
$('close').onclick=()=>request('close')
$('choices').onchange=render
$('guide').onclick=()=>approve(true)
$('apply').onclick=()=>approve(false)
window.onkeydown=e=>{if(e.key==='Escape')request('close')}
