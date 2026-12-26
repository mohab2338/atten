const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktopAPI', Object.freeze({
  getDeviceSettings: () => ipcRenderer.invoke('devices:get-settings'),
  selectServiceAccount: () => ipcRenderer.invoke('devices:select-service-account'),
  saveDevice: device => ipcRenderer.invoke('devices:save-device', device),
  deleteDevice: payload => ipcRenderer.invoke('devices:delete-device', payload),
  runDeviceOperation: payload => ipcRenderer.invoke('devices:run-operation', payload)
}));
