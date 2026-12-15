// Only the "Connect to another server" dialog gets a bridge. The web app itself runs with no preload API.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('hqvmConnect', {
  submit: (url, key) => ipcRenderer.invoke('connect:submit', { url, key }),
  cancel: () => ipcRenderer.send('connect:cancel'),
});
