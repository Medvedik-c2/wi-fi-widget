'use strict';

const { app, BrowserWindow, ipcMain, screen } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { DataReceiver } = require('./src/network');

const DEFAULT_SETTINGS = {
  tcpPort: 9000,
  udpPort: 9001,
  wsUrl: '',
  opacity: 0.92,
  alwaysOnTop: true,
  maxPoints: 60
};

let settings = { ...DEFAULT_SETTINGS };
let bounds = null;
let settingsFile = '';
let mainWindow = null;
let receiver = null;
let boundsTimer = null;

// --------------------------------------------------------------- настройки

function loadSettings() {
  settingsFile = path.join(app.getPath('userData'), 'settings.json');
  try {
    const raw = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    settings = { ...DEFAULT_SETTINGS, ...(raw.settings || {}) };
    bounds = raw.bounds || null;
  } catch {
    // первый запуск — используются значения по умолчанию
  }
}

function saveSettings() {
  try {
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    fs.writeFileSync(settingsFile, JSON.stringify({ settings, bounds }, null, 2), 'utf8');
  } catch (err) {
    console.error('Не удалось сохранить настройки:', err.message);
  }
}

function clampInt(value, min, max) {
  const num = Math.round(Number(value));
  if (!Number.isFinite(num)) return min;
  return Math.min(max, Math.max(min, num));
}

function sanitize(key, value) {
  switch (key) {
    case 'tcpPort':
    case 'udpPort':
      return clampInt(value, 1024, 65535);
    case 'wsUrl':
      return String(value ?? '').trim();
    case 'opacity':
      return Math.min(1, Math.max(0.25, Number(value) || DEFAULT_SETTINGS.opacity));
    case 'alwaysOnTop':
      return Boolean(value);
    case 'maxPoints':
      return clampInt(value, 10, 300);
    default:
      return value;
  }
}

// ------------------------------------------------------------------- окно

function createWindow() {
  const area = screen.getPrimaryDisplay().workArea;
  const useBounds = bounds && Number.isFinite(bounds.x) && Number.isFinite(bounds.y);

  mainWindow = new BrowserWindow({
    width: useBounds ? bounds.width : 340,
    height: useBounds ? bounds.height : 320,
    x: useBounds ? bounds.x : area.x + area.width - 340 - 24,
    y: useBounds ? bounds.y : area.y + 24,
    minWidth: 240,
    minHeight: 180,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    show: false,
    resizable: true,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: false,
    title: 'Wi-Fi Widget',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  mainWindow.webContents.on('did-fail-load', (_event, code, description, url) => {
    console.error(`Не удалось загрузить UI (${code} ${description}): ${url}`);
  });
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    console.error(`Процесс отрисовки завершён: ${details.reason}`);
  });

  // Рендерер подписывается на события уже после старта приёмника,
  // поэтому повторно отдаём ему актуальные настройки и статус сети.
  mainWindow.webContents.on('did-finish-load', () => {
    broadcast('settings', settings);
    if (receiver) broadcast('status', receiver.status);
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.setAlwaysOnTop(settings.alwaysOnTop, 'screen-saver');
    mainWindow.setOpacity(settings.opacity);
    mainWindow.show();
  });

  const rememberBounds = () => {
    clearTimeout(boundsTimer);
    boundsTimer = setTimeout(() => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      bounds = mainWindow.getBounds();
      saveSettings();
    }, 400);
  };
  mainWindow.on('moved', rememberBounds);
  mainWindow.on('resized', rememberBounds);

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// ---------------------------------------------------------------- приёмник

function broadcast(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function startReceiver() {
  if (receiver) {
    receiver.removeAllListeners();
    receiver.stop();
  }
  receiver = new DataReceiver({
    tcpPort: settings.tcpPort,
    udpPort: settings.udpPort,
    wsUrl: settings.wsUrl
  });
  receiver.on('data', (payload) => broadcast('data', payload));
  receiver.on('status', (status) => broadcast('status', status));
  receiver.start();
}

function applySettings(patch = {}) {
  const prev = { ...settings };
  const next = { ...settings };
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (patch[key] !== undefined) next[key] = sanitize(key, patch[key]);
  }
  settings = next;

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setAlwaysOnTop(settings.alwaysOnTop, 'screen-saver');
    mainWindow.setOpacity(settings.opacity);
  }
  saveSettings();

  const networkChanged =
    prev.tcpPort !== settings.tcpPort ||
    prev.udpPort !== settings.udpPort ||
    prev.wsUrl !== settings.wsUrl;
  if (networkChanged) startReceiver();

  broadcast('settings', settings);
  return settings;
}

// -------------------------------------------------------------------- IPC

function registerIpc() {
  ipcMain.handle('settings:get', () => settings);
  ipcMain.handle('settings:update', (_event, patch) => applySettings(patch));
  ipcMain.on('window:close', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
  });
  ipcMain.on('window:minimize', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize();
  });
}

// --------------------------------------------------------------- жизненный цикл

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    loadSettings();
    registerIpc();
    createWindow();
    startReceiver();
  });

  app.on('window-all-closed', () => {
    if (receiver) receiver.stop();
    app.quit();
  });
}
