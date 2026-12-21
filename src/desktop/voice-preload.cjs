const {ipcRenderer,contextBridge}=require('electron')
contextBridge.exposeInMainWorld('voice',{
  request:(op,payload)=>ipcRenderer.invoke('voice:request',op,payload),
  watch:handler=>ipcRenderer.on('voice:event',(_,event)=>handler(event))
})
