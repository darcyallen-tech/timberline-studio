'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('rockStudio', {
  // 0.1.68 test hook: off unless the app is started with TL_TEST_HOOK=1 (headless dialog tests drive window.__tlTest).
  testHook: process.env.TL_TEST_HOOK === '1',
  getDefaults: () => ipcRenderer.invoke('app:getDefaults'),
  getContentPack: () => ipcRenderer.invoke('contentPack:get'),
  getAppPaths: () => ipcRenderer.invoke('paths:get'),
  setAppPaths: (partial) => ipcRenderer.invoke('paths:set', partial),
  pythonSetup: () => ipcRenderer.invoke('python:setup'),
  onPythonProgress: (cb) => {
    const h = (_e, d) => cb(d);
    ipcRenderer.on('python:progress', h);
    return () => ipcRenderer.removeListener('python:progress', h);
  },
  createMod: (args) => ipcRenderer.invoke('mod:create', args),
  modelManifest: () => ipcRenderer.invoke('models:manifest'),
  modelDownload: (id) => ipcRenderer.invoke('models:download', id),
  modelDownloadStatus: (id) => ipcRenderer.invoke('models:downloadStatus', id),
  modelDownloadCancel: (id) => ipcRenderer.invoke('models:downloadCancel', id),
  setContentPack: (dir) => ipcRenderer.invoke('contentPack:set', dir),
  getLibrary: () => ipcRenderer.invoke('library:get'),
  setLibraryRoot: (root) => ipcRenderer.invoke('library:setRoot', root),
  listProjects: () => ipcRenderer.invoke('library:listProjects'),
  selectFolder: (opts) => ipcRenderer.invoke('dialog:selectFolder', opts),
  selectFile: (opts) => ipcRenderer.invoke('dialog:selectFile', opts),
  createProject: (args) => ipcRenderer.invoke('project:create', args),
  openProject: (projectDir) => ipcRenderer.invoke('project:open', projectDir),
  saveProject: (args) => ipcRenderer.invoke('project:save', args),
  listCategories: (projectDir) =>
    ipcRenderer.invoke('project:listCategories', projectDir),
  ensureCategory: (args) => ipcRenderer.invoke('project:ensureCategory', args),
  listCollections: (args) => ipcRenderer.invoke('project:listCollections', args),
  createCollection: (args) =>
    ipcRenderer.invoke('project:createCollection', args),
  listAssets: (collectionDir) =>
    ipcRenderer.invoke('project:listAssets', collectionDir),
  writeAsset: (args) => ipcRenderer.invoke('project:writeAsset', args),
  hasCustomAlbedo: (args) => ipcRenderer.invoke('overlays:hasCustomAlbedo', args),
  setTextureOverride: (args) =>
    ipcRenderer.invoke('project:setTextureOverride', args),
  clearTextureOverride: (args) =>
    ipcRenderer.invoke('project:clearTextureOverride', args),
  readText: (filePath) => ipcRenderer.invoke('fs:readText', filePath),
  readJson: (filePath) => ipcRenderer.invoke('fs:readJson', filePath),
  readBinary: (filePath) => ipcRenderer.invoke('fs:readBinary', filePath),
  pathExists: (filePath) => ipcRenderer.invoke('fs:pathExists', filePath),
  thumbAsDataUrl: (filePath) => ipcRenderer.invoke('thumb:asDataUrl', filePath),
  runExport: (opts) => ipcRenderer.invoke('export:run', opts),
  batchExport: (opts) => ipcRenderer.invoke('export:batch', opts),
  runPreview: (opts) => ipcRenderer.invoke('preview:run', opts),
  cancelPreview: () => ipcRenderer.invoke('preview:cancel'),
  clearPreview: () => ipcRenderer.invoke('preview:clear'),
  onPreviewProgress: (cb) => {
    const h = (_e, d) => cb(d);
    ipcRenderer.on('preview:progress', h);
    return () => ipcRenderer.removeListener('preview:progress', h);
  },
  saveThumb: (args) => ipcRenderer.invoke('thumb:save', args),
  getExportPrefix: (collectionDir) => ipcRenderer.invoke('export:getPrefix', collectionDir),
  setExportPrefix: (args) => ipcRenderer.invoke('export:setPrefix', args),
  previewExportName: (args) => ipcRenderer.invoke('export:previewName', args),
  showItemInFolder: (targetPath) => ipcRenderer.invoke('shell:showItem', targetPath),
  loadSchema: (exportScriptPath) => ipcRenderer.invoke('schema:load', exportScriptPath),
  listTextureSets: (opts) => ipcRenderer.invoke('textures:listSets', opts),
  importTextureSet: (opts) => ipcRenderer.invoke('textures:importSet', opts),
  applyTextureSet: (args) => ipcRenderer.invoke('textures:applySet', args),
  clearTextureSet: (args) => ipcRenderer.invoke('textures:clearSet', args),
  /** Absolute path of a dropped File (Electron 32+ removed File.path). */
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || null;
    } catch {
      return null;
    }
  },
  saveTextureSet: (args) => ipcRenderer.invoke('textures:saveSet', args),
  deleteTextureSet: (setId) => ipcRenderer.invoke('textures:deleteSet', setId),
  renameTextureSet: (args) => ipcRenderer.invoke('textures:renameSet', args),
  listImageFiles: (dir) => ipcRenderer.invoke('fs:listImageFiles', dir),
  biomeRun: (command, args = {}) => ipcRenderer.invoke('biomes:run', { command, args }),
  textureTree: () => ipcRenderer.invoke('textures:tree'),
  createTextureFolder: (args) => ipcRenderer.invoke('textures:createFolder', args),
  renameTextureFolder: (args) => ipcRenderer.invoke('textures:renameFolder', args),
  deleteTextureFolder: (args) => ipcRenderer.invoke('textures:deleteFolder', args),
  moveTextureItem: (args) => ipcRenderer.invoke('textures:move', args),
  updateTextureSetMaps: (args) => ipcRenderer.invoke('textures:updateSetMaps', args),
  inspectPath: (p) => ipcRenderer.invoke('fs:inspectPath', p),
  getOverlays: (args) => ipcRenderer.invoke('overlays:get', args),
  setOverlays: (args) => ipcRenderer.invoke('overlays:set', args),
  prepareOverlayBake: (args) => ipcRenderer.invoke('overlays:prepareBake', args),
  writeOverlayPack: (args) => ipcRenderer.invoke('overlays:writePack', args),
  restoreOverlayPack: (args) => ipcRenderer.invoke('overlays:restore', args),
  writeMgaStats: (args) => ipcRenderer.invoke('overlays:writeMgaStats', args),
  getExportOptions: (args) => ipcRenderer.invoke('asset:getExportOptions', args),
  setExportOptions: (args) => ipcRenderer.invoke('asset:setExportOptions', args),
  downscalePack: (args) => ipcRenderer.invoke('export:downscalePack', args),
  setTextureMapping: (args) =>
    ipcRenderer.invoke('project:setTextureMapping', args),
  addBakeToTextureLibrary: (args) =>
    ipcRenderer.invoke('textures:addBakeToLibrary', args),
  treeInfo: (opts) => ipcRenderer.invoke('tree:info', opts || {}),
  treeExport: (opts) => ipcRenderer.invoke('tree:export', opts),
  treeCheckTextures: (opts) => ipcRenderer.invoke('tree:checkTextures', opts),
  treePreview: (opts) => ipcRenderer.invoke('tree:preview', opts),
  deadwoodList: (opts) => ipcRenderer.invoke('deadwood:list', opts),
  deadwoodSave: (opts) => ipcRenderer.invoke('deadwood:save', opts),
  deadwoodPreview: (opts) => ipcRenderer.invoke('deadwood:preview', opts),
  deadwoodExport: (opts) => ipcRenderer.invoke('deadwood:export', opts),
  bushPresets: (opts) => ipcRenderer.invoke('bush:presets', opts || {}),
  bushPreview: (opts) => ipcRenderer.invoke('bush:preview', opts),
  bushExport: (opts) => ipcRenderer.invoke('bush:export', opts),
  bushListAssets: (opts) => ipcRenderer.invoke('bush:listAssets', opts),
  bushReadExport: (opts) => ipcRenderer.invoke('bush:readExport', opts),
  bushListExports: (opts) => ipcRenderer.invoke('bush:listExports', opts),
  bushTexLoad: (opts) => ipcRenderer.invoke('bush:texLoad', opts),   // 0.1.23 (P5)
  bushTexSave: (opts) => ipcRenderer.invoke('bush:texSave', opts),
  onBushProgress: (cb) => {
    const h = (_e, d) => cb(d);
    ipcRenderer.on('bush:progress', h);
    return () => ipcRenderer.removeListener('bush:progress', h);
  },
  treeCancelPreview: () => ipcRenderer.invoke('tree:cancelPreview'),
  treeCancelExport: () => ipcRenderer.invoke('tree:cancelExport'),
  failedRunsGet: () => ipcRenderer.invoke('failedRuns:get'),
  failedRunsSetKeep: (n) => ipcRenderer.invoke('failedRuns:setKeep', n),
  failedRunsClear: () => ipcRenderer.invoke('failedRuns:clear'),
  treeReadManifest: (packDir) => ipcRenderer.invoke('tree:readManifest', packDir),
  onTreeProgress: (cb) => {
    const h = (_e, d) => cb(d);
    ipcRenderer.on('tree:progress', h);
    return () => ipcRenderer.removeListener('tree:progress', h);
  },
  getLeafPivots: () => ipcRenderer.invoke('tree:getLeafPivots'),
  scanTreeTextures: () => ipcRenderer.invoke('treeTex:scan'),
  ensureTreeMga: (opts) => ipcRenderer.invoke('treeTex:ensureMga', opts),
  makeTwigSpray: (opts) => ipcRenderer.invoke('treeTex:makeTwigSpray', opts),
  treeShadeCacheInfo: () => ipcRenderer.invoke('treeShade:cacheInfo'),
  clearTreeShadeCache: () => ipcRenderer.invoke('treeShade:clear'),
  setLeafPivot: (args) => ipcRenderer.invoke('tree:setLeafPivot', args),
  grassPresets: () => ipcRenderer.invoke('grass:presets'),
  foliageTreeUserLoad: () => ipcRenderer.invoke('foliageTree:userLoad'),
  foliageTreeUserSave: (t) => ipcRenderer.invoke('foliageTree:userSave', t),
  grassBuild: (params) => ipcRenderer.invoke('grass:build', params),
  grassListExports: (opts) => ipcRenderer.invoke('grass:listExports', opts),
  grassExport: (opts) => ipcRenderer.invoke('grass:export', opts),
  grassListSlots: (opts) => ipcRenderer.invoke('grass:listSlots', opts),
  grassExportSlot: (opts) => ipcRenderer.invoke('grass:exportSlot', opts),
  texgenStatus: () => ipcRenderer.invoke('texgen:status'),
  sysStats: (opts) => ipcRenderer.invoke('sys:stats', opts),
  texgenRun: (cmd, args) => ipcRenderer.invoke('texgen:run', { cmd, args }),
  texgenCountTokens: (text) => ipcRenderer.invoke('texgen:countTokens', text),
  texgenReadPng: (file) => ipcRenderer.invoke('texgen:readPng', file),
  texgenListGroundSlots: (opts) => ipcRenderer.invoke('texgen:listGroundSlots', opts),
  texgenExportGround: (opts) => ipcRenderer.invoke('texgen:exportGround', opts),
  scanPackInfo: () => ipcRenderer.invoke('scanPack:info'),
  scanPackRun: (args) => ipcRenderer.invoke('scanPack:run', args),
  scanPackMarkUploaded: (args) => ipcRenderer.invoke('scanPack:markUploaded', args),
  packFixPlan: (args) => ipcRenderer.invoke('packFix:plan', args),
  packFixApply: (args) => ipcRenderer.invoke('packFix:apply', args),
});
