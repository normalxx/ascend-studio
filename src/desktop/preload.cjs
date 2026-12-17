const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('studio', {
  macOS: process.platform === 'darwin',
  invoke: (name, args) => ipcRenderer.invoke('studio:invoke', name, args),
  onEvent: (handler) => {
    const listener = (_, event) => handler(event)
    ipcRenderer.on('studio:event', listener)
    return () => ipcRenderer.removeListener('studio:event', listener)
  },
})
