'use strict';

const { contextBridge, ipcRenderer } = require('electron');

/**
 * Безопасный мост между рендерером (UI) и главным процессом.
 * Рендерер не имеет доступа к Node.js — только к этому API.
 */
contextBridge.exposeInMainWorld('widget', {
  /** Данные из сети: { source, values, raw, from, ts } */
  onData: (callback) => ipcRenderer.on('data', (_event, payload) => callback(payload)),
  /** Состояние сетевых источников: { tcp, udp, ws } */
  onStatus: (callback) => ipcRenderer.on('status', (_event, status) => callback(status)),
  /** Изменённые настройки */
  onSettings: (callback) => ipcRenderer.on('settings', (_event, settings) => callback(settings)),
  /** Текущие настройки */
  getSettings: () => ipcRenderer.invoke('settings:get'),
  /** Обновить настройки (частичный объект) */
  updateSettings: (patch) => ipcRenderer.invoke('settings:update', patch),
  close: () => ipcRenderer.send('window:close'),
  minimize: () => ipcRenderer.send('window:minimize')
});
