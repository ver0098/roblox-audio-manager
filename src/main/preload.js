'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('ram', {
  invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
  onChanged: (callback) => {
    const listener = (_event, data) => callback(data || {});
    ipcRenderer.on('ram:changed', listener);
    return () => ipcRenderer.removeListener('ram:changed', listener);
  },
  getPathForFile: (file) => {
    try { return webUtils.getPathForFile(file); } catch { return ''; }
  },
  mediaUrl: (kind, id, bust) => `ram-media://${encodeURIComponent(String(kind))}/${encodeURIComponent(String(id))}${bust ? `?v=${bust}` : ''}`,
});
