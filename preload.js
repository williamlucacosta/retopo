const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  // Tools
  getBlenderPath: () => ipcRenderer.invoke('get-blender-path'),
  setBlenderPath: () => ipcRenderer.invoke('set-blender-path'),
  getInstantMeshesPath: () => ipcRenderer.invoke('get-instant-meshes-path'),

  // Model I/O
  importModel: () => ipcRenderer.invoke('import-model'),
  readFile: (filePath) => ipcRenderer.invoke('read-file', filePath),
  exportModel: (sourcePath) => ipcRenderer.invoke('export-model', sourcePath),

  // Retopo pipeline
  runRetopo: (inputPath, params) => ipcRenderer.invoke('run-retopo', inputPath, params),
  cancelRetopo: () => ipcRenderer.invoke('cancel-retopo'),
  onProgress: (callback) => {
    ipcRenderer.on('retopo-progress', (_event, msg) => callback(msg));
  },

  // Settings
  getSettings: () => ipcRenderer.invoke('get-settings'),
  saveSettings: (params) => ipcRenderer.invoke('save-settings', params),

  // Presets
  savePreset: (name, params) => ipcRenderer.invoke('save-preset', name, params),
  loadPresets: () => ipcRenderer.invoke('load-presets'),
  deletePreset: (name) => ipcRenderer.invoke('delete-preset', name),
  exportPreset: (data) => ipcRenderer.invoke('export-preset', data),
  importPreset: () => ipcRenderer.invoke('import-preset'),

  // Misc
  getTempDir: () => ipcRenderer.invoke('get-temp-dir')
});
