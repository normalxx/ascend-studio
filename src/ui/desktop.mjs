// Window data stays inside this short-lived modal and the local bridge.
export function desktopPanel(root,current,english) {
  if (root.macOS) return
  const launch=document.getElementById('desktop-assist')
  const t=(zh,en)=>english?en:zh
  launch.hidden=false
  launch.textContent=t('桌面','Desktop')
  launch.onclick=async()=>{
    const session=current()
    if (!session) return
    const dialog=document.createElement('dialog')
    dialog.className='desktop-panel'
    document.body.append(dialog)
    const make=(tag,text='',parent=dialog)=>{
      const el=document.createElement(tag)
      el.textContent=text
      parent.append(el)
      return el
    }
    const button=(parent,label,fn)=>{
      const b=make('button',label,parent)
      b.type='button'
      b.onclick=()=>run(fn)
      return b
    }
    const send=(op,fields)=>root.invoke('desktop',{id:session.id,op,...fields})
    let ticket,selected=false,listening=false,busy=false,done=0
    const header=make('div')
    const title=make('h2',t('桌面助手','Desktop assistant'),header)
    title.id='desktop-heading'
    dialog.setAttribute('aria-labelledby',title.id)
    const stop=button(header,t('停止并关闭','Stop & close'))
    stop.onclick=()=>dialog.close()
    make('p',t('仅限所选窗口。控件、识别文字和物体名称交给本机模型，预览和听写留在本机。请避开敏感窗口。','Only this window. Control labels, detected text and object names go to the local model. Preview and dictation stay on this PC. Avoid sensitive windows.'))
    const picker=make('div')
    const select=make('select','',picker)
    select.setAttribute('aria-label',t('选择窗口','Choose window'))
    const connect=button(picker,t('连接窗口','Connect'),async()=>{
      const n=await send('select',{window:select.value})
      selected=true
      status.textContent=t('已连接，找到 '+n+' 个控件。','Connected. '+n+' controls.')
    })
    const preview=button(picker,t('查看窗口','Preview'),async()=>{
      const data=await send('preview')
      image.src='data:image/jpeg;base64,'+data.jpeg
      image.hidden=false
    })
    const image=make('img')
    image.alt=t('所选窗口快照','Window snapshot')
    image.hidden=true
    const task=make('textarea')
    task.maxLength=600
    task.placeholder=t('告诉我想在哪些控件上操作…','Describe the controls and actions…')
    task.setAttribute('aria-label',task.placeholder)
    task.oninput=()=>{invalidate();refresh()}
    const tools=make('div')
    const option=(zh,en)=>{
      const label=make('label','',tools)
      const input=make('input','',label)
      input.type='checkbox'
      label.append(t(zh,en))
      input.onchange=()=>{invalidate();refresh()}
      return input
    }
    const visual=option('看图定位','Use pixels')
    const voice=option('语音对话','Live voice')
    const language=english?'en-US':'zh-CN'
    let finishTimer, turn=0, previousText='', firstPhrase=false, revision=0
    const say=task=>voice.checked && send('say',{language,task}).catch(()=>{})
    async function stopListening(){
      clearTimeout(finishTimer)
      ++turn
      listening=false
      await send('silence')
    }
    const mic=button(tools,'',async()=>{
      invalidate()
      if (listening) await stopListening()
      else {
        await send('listen',{language,continuous:voice.checked})
        previousText=task.value
        firstPhrase=voice.checked
        ++turn
        listening=true
      }
      status.textContent=listening?t('听写中…','Listening…'):''
    })
    const plan=button(tools,t('本机规划','Plan locally'),planNow)
    async function planNow(){
      invalidate()
      status.textContent=t('正在识别控件并规划…','Planning with local controls…')
      const at=revision
      let res
      try {res=await send('plan',{task:task.value,vision:visual.checked})}
      catch(error){if(at!==revision)return;throw error}
      if(at!==revision||!dialog.open)return
      ticket=res.ticket
      for (const a of res.actions) {
        const op={set:t('替换','Replace'),toggle:t('切换','Toggle'),click:t('点击','Click')}[a.op]
        const change=a.op==='set'?' '+JSON.stringify(a.before)+' → '+JSON.stringify(a.value):''
        make('li',(visual.checked?t('图像 · ','Pixels · '):'')+op+' · '+(a.name||a.kind)+' (#'+a.index+')'+change,steps)
      }
      status.textContent=(res.planMs/1000).toFixed(2)+' s · '+(readOnly?t('当前权限仅允许指引。','Your permission allows guidance only.'):
        session.access==='ask'&&steps.children.length>1?t('逐次审批模式请每次规划一个动作。','Ask mode requires one action per plan.'):
        t('请核对每一步。60 秒内有效，执行时按 Ctrl + Alt + Esc 停止。','Check each step. Valid for 60 seconds. Stop with Ctrl + Alt + Esc.'))
      if (voice.checked) await say('planned')
    }
    const status=make('p')
    status.setAttribute('role','status')
    const tip=make('p')
    function hint() {
      tip.textContent=[
        visual.checked?t('在所选窗口定位文字、常见物体或彩色圆点。小目标可能误识别，请先放大并标注确认。','Locate visible words, common objects or colored dots. Small targets can be misidentified. Enlarge and guide before clicking.'):'',
        voice.checked?t('点击听写后可连续说出多条指令。新指令替换待确认计划，说“停止”结束。执行仍须点击确认。','Dictate continuously. A pause starts planning. A new request replaces the pending plan. Say “stop” to end. Click to approve.'):''
      ].join(' ').trim()
      tip.hidden=!tip.textContent
    }
    const steps=make('ol')
    if(root.macOS===false) {
      const settings=make('label')
      const hotkey=make('input','',settings)
      hotkey.id='voice-key'
      hotkey.type='checkbox'
      hotkey.disabled=true
      settings.append(t('全局语音 · Ctrl + Alt + Space','Global voice · Ctrl + Alt + Space'))
      const feedback=make('span','',settings)
      const apply=({registered,enabled})=>{
        hotkey.disabled=false
        hotkey.checked=enabled
        feedback.textContent=enabled&&!registered?t('快捷键被占用','Shortcut unavailable'):''
      }
      root.invoke('voiceContext',{id:session.id,english}).then(apply)
      hotkey.onchange=()=>{
        hotkey.disabled=true
        root.invoke('enableVoiceKey',{enabled:hotkey.checked}).then(apply)
      }
    }
    const footer=make('div')
    const readOnly=session.access==='read'||session.offline
    const guide=button(footer,t('只标注','Guide only'),()=>perform('guide'))
    const execute=button(footer,t('确认并执行','Approve & run'),()=>perform('execute'))
    execute.className='primary'
    function invalidate(){ ticket=null; steps.replaceChildren(); done=0 }
    async function perform(op) {
      done=0
      for (const row of steps.children) row.className=''
      const request=send(op,{ticket})
      if (op==='execute') ticket=null
      const result=await request
      if (op==='execute') {
        image.hidden=true
        if (voice.checked) await say('done')
      }
      status.textContent=(op==='execute'?t('已发送动作，请核对窗口结果。','Actions sent. Check the window.'):t('仅标注，未执行。','Guidance only.'))+' '+result.fields.join(' · ')
    }
    function refresh(){
      hint()
      visual.disabled=voice.disabled=busy||listening
      select.disabled=connect.disabled=selected||busy||!select.value
      mic.disabled=busy||!selected
      preview.disabled=mic.disabled||listening
      mic.textContent=listening?(voice.checked?t('语音中 · 结束','Listening · Stop'):t('结束听写','Stop dictation')):t('本机听写','Dictate')
      task.disabled=busy||!selected||listening
      plan.disabled=busy||listening||!selected||!task.value.trim()
      guide.disabled=busy||!ticket
      execute.disabled=guide.disabled||readOnly||session.access==='ask'&&steps.children.length>1
      footer.hidden=!steps.children.length
    }
    async function run(fn) {
      if (busy) return
      busy=true
      refresh()
      try { await fn() }
      catch(e) {
        const msg=String(e.message)
        status.textContent=/LOCAL_ONLY/.test(msg)?t('请先在模型空间加载本地模型。','Load a local model first.'):
          /NO_MIC|NO_LANGUAGE/.test(msg)?t('请检查 Windows 离线语音包和麦克风，或直接输入。','Check your offline speech pack and microphone or type instead.'):
          /NO_TARGET|TARGET_LOST|TARGET_CHANGED/.test(msg)?t('目标缺失、重复或变化，请重新规划。','Target missing, ambiguous or changed. Plan again.'):
          /BAD_PLAN|LOCAL_FAILED/.test(msg)?t('未得到完整方案，请简化指令。','No valid plan. Try a simpler request.'):
          /UNAVAILABLE/.test(msg)?t('桌面组件不可用，请检查安装或重新连接。','Desktop helper unavailable. Check installation or reconnect.'):
          t('已停止，请检查窗口并重新连接。已完成 ','Stopped. Inspect the window and reconnect. Completed ')+done
        if (voice.checked && dialog.open) await say('error')
        ticket=null
      } finally { busy=false; refresh() }
    }
    const off=root.onEvent(event=>{
      if (event.type!=='desktop') return
      if (event.eventName==='stop') dialog.close()
      if (listening && event.eventName==='partial') {
        clearTimeout(finishTimer)
        if(voice.checked){revision++;invalidate();refresh()}
        status.textContent=event.text
      }
      if (listening && event.eventName==='voiceEnd') {clearTimeout(finishTimer);dialog.close();return}
      if (listening && event.eventName==='phrase') {
        clearTimeout(finishTimer)
        if (/^(?:停止|取消|stop|cancel)[。.!！]?$/i.test(event.text.trim())) {
          run(async()=>{await stopListening();task.value=previousText;invalidate();status.textContent=t('已停止','Stopped')})
          return
        }
        if(voice.checked){revision++;invalidate();refresh()}
        task.value=((firstPhrase?'':task.value)+' '+event.text).trim().slice(0,600)
        firstPhrase=false
        status.textContent=t('听写中…','Listening…')
        const token=turn
        if (voice.checked) {
          const at=revision
          const finish=()=>{
            if(token!==turn||!listening||!dialog.open||!task.value.trim()||revision!==at)return
            if(busy){finishTimer=setTimeout(finish,80);return}
            firstPhrase=true
            run(planNow)
          }
          finishTimer=setTimeout(finish,400)
        }
      }
      if (event.eventName==='step') {
        done=event.count
        const row=steps.children[done-1]
        if (row) {
          row.className='done'
          if(event.tracking) row.title=event.tracking.frames+t(' 帧',' frames')
        }
      }
    })
    dialog.onclose=()=>{
      clearTimeout(finishTimer)
      off()
      send('close').catch(()=>{})
      image.removeAttribute('src')
      dialog.remove()
    }
    dialog.showModal()
    await run(async()=>{
      const windows=await send('windows')
      for (const w of windows) select.add(new Option(w.app+' · '+w.title,w.id))
      if (!windows.length) status.textContent=t('请打开目标窗口后重试。','Open a target window and retry.')
    })
  }
}
