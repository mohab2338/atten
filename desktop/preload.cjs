const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktopAPI', Object.freeze({
  getDeviceSettings: () => ipcRenderer.invoke('devices:get-settings'),
  getEmailSettings: payload => ipcRenderer.invoke('email:get-settings', payload),
  saveEmailSettings: payload => ipcRenderer.invoke('email:save-settings', payload),
  clearEmailPassword: payload => ipcRenderer.invoke('email:clear-password', payload),
  sendAttendanceEmail: payload => ipcRenderer.invoke('email:send-report', payload),
  selectServiceAccount: () => ipcRenderer.invoke('devices:select-service-account'),
  saveDevice: device => ipcRenderer.invoke('devices:save-device', device),
  deleteDevice: payload => ipcRenderer.invoke('devices:delete-device', payload),
  runDeviceOperation: payload => ipcRenderer.invoke('devices:run-operation', payload)
}));
