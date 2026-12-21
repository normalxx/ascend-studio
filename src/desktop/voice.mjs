import {BrowserWindow,globalShortcut,ipcMain,screen,powerMonitor,Tray,Menu,nativeImage} from 'electron'
import {join} from 'node:path'
import {openBridge} from '../tools/desktop.mjs'
import {DesktopTask} from '../tools/desktop-task.mjs'

const shortcut='Control+Alt+Space'
const panic='Control+Alt+Escape'
function waveform(active) {
  const bytes=Buffer.alloc(32*32*4)
  for(let y=0;y<32;y++)for(let x=0;x<32;x++){
    if((x-15.5)**2+(y-15.5)**2>240)continue
    const bar=[4,8,11,7,4].some((h,i)=>Math.abs(x-6-5*i)<=1&&Math.abs(y-16)<=h)
    bytes.writeUInt32LE(bar?0xffffffff:active?0xffcc3154:0xff3955d2,(y*32+x)*4)
  }
  return nativeImage.createFromBitmap(bytes,{width:32,height:32})
}

// No renderer or focus change on activation. Never publish the transcript to a window.
export function installVoice({studio,runtime,context,showModels,enabled,saveEnabled,manual}) {
  let current,registered=false,selected,english=false,disposed=false
  const t=(zh,en)=>english?en:zh
  function notice(s,state,label){
    if(s!==current)return
    const live=s.task.listening
    s.tray.setImage(waveform(live))
    s.tray.setToolTip('Ascend · '+label)
    s.tray.setContextMenu(Menu.buildFromTemplate([
      {label,enabled:false},
      {label:live?t('静音','Mute'):t('继续语音','Resume'),enabled:!!s.active,click:()=>mute(s)},
      {label:t('模型与 API','Models and APIs'),click:()=>{stop(s);showModels()}},
      {label:t('停止','Stop')+'   Ctrl+Alt+Space',click:()=>stop(s)}
    ]))
    studio.webContents.send('studio:event',{type:'voice:state',state,live})
  }
  function clearCard(s){
    clearTimeout(s.expiry)
    const win=s.win
    s.win=null
    if(win&&!win.isDestroyed())win.destroy()
  }
  function stop(s=current) {
    if(!s||current!==s)return
    current=null
    clearTimeout(s.timer)
    clearTimeout(s.idle)
    clearCard(s)
    s.task.close()
    s.tray.destroy()
    if(s.panic)globalShortcut.unregister(panic)
    if(!studio.isDestroyed())studio.webContents.send('studio:event',{type:'voice:state',state:'stopped',live:false})
  }
  function touch(s){
    clearTimeout(s.idle)
    s.idle=setTimeout(()=>stop(s),120000)
  }
  function warn(s,error){
    if(s!==current)return
    clearTimeout(s.timer)
    s.text=''
    s.rev++
    clearCard(s)
    s.task.cancel()
    const msg=String(error.message)
    const label=[
      [/LOCAL_ONLY/,t('请先在 Studio 加载本机模型','Load a local model in Studio')],
      [/NO_MIC|NO_LANGUAGE/,t('请检查麦克风和 Windows 语音包','Check your microphone and Windows speech pack')],
      [/BUSY|MANUAL/,t('请等当前任务或模型加载结束','Wait for the current task or model load')],
      [/NOTE_NOT_EMPTY/,t('请先新建空白记事本，原文档已保留','Open a blank note. Existing text is protected.')],
      [/NO_SHORTCUT/,t('停止快捷键被占用','Stop shortcut unavailable')],
      [/PRIVATE_CONTROL/,t('已跳过受保护的窗口','Protected window skipped')],
      [/EXPIRED/,t('确认超时，请重新说出任务','Approval expired. Say your request again.')],
      [/NO_TARGET|WINDOW_CHANGED|NO_FOCUS/,t('请确认程序可见，重新唤起','Check the target window and try again')],
      [/BAD_PLAN/,t('请换个说法，说明程序和操作','Try naming the app and action')],
      [/UNVERIFIED/,t('未能核对结果，请检查窗口','Check the result in the target window')]
    ].find(([pattern])=>pattern.test(msg))?.[1]||t('操作已停止，请检查目标窗口','Stopped. Check the target.')
    notice(s,'error',label)
    s.tray.displayBalloon({title:'Ascend',content:label,noSound:true})
    if(!s.task.listening||/LOCAL_ONLY|STOPPED|BUSY|MANUAL|WINDOW_TIMEOUT|WINDOW_CHANGED|UNVERIFIED/.test(msg)){
      s.active=null
      s.task.close()
      notice(s,'inactive',label)
      clearTimeout(s.idle)
      s.idle=setTimeout(()=>stop(s),6000)
    }
  }
  async function mute(s){
    if(s!==current||!s.active||s.changing)return
    s.changing=true
    try {
      clearTimeout(s.timer)
      s.text=''
      const live=await s.task.listen(s.language,!s.task.listening)
      notice(s,live?'listening':'muted',live?t('正在听','Listening'):t('已静音','Muted'))
    }catch(e){warn(s,e)}finally{s.changing=false}
  }
  async function confirm(s,step,rev){
    if(s!==current||rev!==s.rev)return
    clearCard(s)
    if(step.done){
      notice(s,'done',t('已完成，请核对结果','Done. Check the result.'))
      if(s.task.listening)s.task.bridge.call('say',{language:s.language,value:'done'}).catch(()=>{})
      return
    }
    const area=screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
    const width=Math.min(area.width,396)
    const content=step.actions?.length||0
    const height=Math.min(area.height-16,360,170+content*24+(step.summary.length>1?24:0)+
      (step.choices?38:0)+(['read','write'].includes(step.op)?32:0))
    const win=s.win=new BrowserWindow({width,height,
      x:area.x+Math.round((area.width-width)/2),y:area.y+12,title:'Ascend',
      frame:false,resizable:false,maximizable:false,minimizable:false,
      alwaysOnTop:true,skipTaskbar:true,show:false,backgroundColor:'#181a20',
      webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,
        preload:join(import.meta.dirname,'voice-preload.cjs')}})
    win.webContents.setWindowOpenHandler(()=>({action:'deny'}))
    win.webContents.on('will-navigate',event=>event.preventDefault())
    win.webContents.on('render-process-gone',()=>stop(s))
    win.on('closed',()=>{if(s.win===win)stop(s)})
    await win.loadFile(join(import.meta.dirname,'../ui/voice.html'))
    if(current!==s||s.win!==win||rev!==s.rev)return
    win.webContents.send('voice:event',{step,english})
    win.showInactive()
    notice(s,'approval',t('请核对操作','Review the action'))
    s.expiry=setTimeout(()=>warn(s,Error('EXPIRED')),60000)
  }
  async function plan(s,rev){
    if(current!==s||rev!==s.rev||!s.text)return
    const task=s.text
    s.text=''
    try {
      const {active,access}=context(s.selected)
      if(active!==s.active)throw Error('LOCAL_ONLY')
      notice(s,'planning',t('正在本机规划','Planning locally'))
      const catalog=await s.task.bridge.call('catalog')
      if(current!==s||rev!==s.rev)return
      s.task.catalog=catalog
      const step=await s.task.start(task,active,access)
      await confirm(s,step,rev)
    }catch(e){if(rev===s.rev)warn(s,e)}
  }
  function hear(s,event){
    if(current!==s)return
    if(event.eventName==='stop')return stop(s)
    clearTimeout(s.timer)
    clearCard(s)
    const rev=++s.rev
    if(event.eventName==='phrase'){
      touch(s)
      s.text=(s.text+' '+event.text).trim().slice(0,600)
      s.timer=setTimeout(()=>plan(s,rev),550)
    }
  }
  async function start(s){
    try {
      if(manual())throw Error('MANUAL')
      s.panic=globalShortcut.register(panic,()=>stop(s))
      if(!s.panic)throw Error('NO_SHORTCUT')
      if(s!==current)return
      s.active=context(s.selected).active
      if(!s.active)throw Error('LOCAL_ONLY')
      await mute(s)
    }catch(e){warn(s,e)}
  }
  function toggle(){
    if(disposed)return
    if(current){stop();return}
    const s={selected,language:english?'en-US':'zh-CN',rev:0,text:'',tray:new Tray(waveform(false))}
    current=s
    // SAPI can block while the audio driver buffers. Keep action checks and
    // the emergency stop independent of speech acquisition.
    const exe=join(runtime,'ascend','ascend-desktop.exe')
    const lost=()=>{if(current===s&&!s.task?.closed)stop(s)}
    const audio=openBridge(exe,event=>s.task?.speech(event),lost)
    let windows
    const bridge={
      call(op,args){
        if(['listen','silence','say'].includes(op))return audio.call(op,args)
        windows??=openBridge(exe,()=>{},lost)
        return windows.call(op,args)
      },
      close(){audio.close();windows?.close()}
    }
    s.task=new DesktopTask(bridge,event=>hear(s,event))
    s.tray.on('click',()=>mute(s))
    notice(s,'starting',t('正在启动','Starting'))
    touch(s)
    start(s)
  }
  function register(){
    if(enabled&&!registered)registered=globalShortcut.register(shortcut,toggle)
    if(!enabled&&registered){globalShortcut.unregister(shortcut);registered=false}
  }
  register()
  ipcMain.handle('voice:request',async(event,op,payload={})=>{
    const s=current
    if(!s?.win||event.sender!==s.win.webContents||event.senderFrame!==event.sender.mainFrame)throw Error('STOPPED')
    touch(s)
    if(op==='close')return stop(s)
    if(op!=='approve'||s.confirming)return
    s.confirming=true
    const rev=s.rev
    try{
      const {active,access}=context(s.selected)
      const next=await s.task.approve(payload,active,access)
      if(!next.guided)await confirm(s,next,rev)
      return next.guided===true
    }catch(e){if(rev===s.rev)warn(s,e)}
    finally{s.confirming=false}
  })
  const close=()=>stop()
  powerMonitor.on('lock-screen',close)
  powerMonitor.on('suspend',close)
  studio.webContents.on('did-start-loading',close)
  studio.webContents.on('render-process-gone',close)
  return {
    sync(id,locale){
      if(current&&(id!==selected||locale!==english))close()
      selected=id
      english=locale===true
      return {registered,enabled}
    },
    async enable(value){
      enabled=value===true
      register()
      if(!enabled)close()
      await saveEnabled(enabled)
      return {registered,enabled}
    },
    open:toggle,close,
    dispose() {
      disposed=true
      close()
      if(registered)globalShortcut.unregister(shortcut)
      powerMonitor.off('lock-screen',close)
      powerMonitor.off('suspend',close)
      ipcMain.removeHandler('voice:request')
    }
  }
}
