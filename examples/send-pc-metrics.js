'use strict';

/**
 * Отправка реальных показателей этого компьютера в виджет.
 *
 *   node examples/send-pc-metrics.js [host]
 *
 * Каждую секунду по TCP (9000) шлёт JSON:
 *   cpu     — загрузка процессора, %      (дельта времён os.cpus())
 *   ram     — занятость памяти, %         (os.totalmem / os.freemem)
 *   disk    — занятость системного диска, % (fs.statfsSync)
 *   wifi    — уровень Wi-Fi сигнала, %    (netsh wlan show interfaces)
 *   rssi    — уровень Wi-Fi сигнала, dBm  (netsh wlan show interfaces)
 *   uptime  — время работы ПК, секунды    (os.uptime)
 *
 * Хост и порт можно переопределить: node examples/send-pc-metrics.js 192.168.0.10
 * и переменной окружения TCP_PORT.
 */

const net = require('node:net');
const os = require('node:os');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');

const HOST = process.argv[2] || '127.0.0.1';
const TCP_PORT = Number(process.env.TCP_PORT || 9000);
const INTERVAL_MS = 1000;
const DISK_PATH = process.env.DISK || (process.platform === 'win32' ? 'C:\\' : '/');

/* ------------------------------------------------------------------ CPU */

function cpuSnapshot() {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    for (const [key, value] of Object.entries(cpu.times)) {
      total += value;
      if (key === 'idle') idle += value;
    }
  }
  return { idle, total };
}

let prevCpu = cpuSnapshot();

function cpuPercent() {
  const cur = cpuSnapshot();
  const total = cur.total - prevCpu.total;
  const idle = cur.idle - prevCpu.idle;
  prevCpu = cur;
  if (total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((1 - idle / total) * 100)));
}

/* ---------------------------------------------------------------- память */

function ramPercent() {
  const total = os.totalmem();
  const free = os.freemem();
  if (!total) return 0;
  return Math.round((1 - free / total) * 100);
}

/* ------------------------------------------------------------------ диск */

function diskPercent() {
  try {
    const stats = fs.statfsSync(DISK_PATH);
    if (!stats.blocks) return null;
    return Math.round(((stats.blocks - stats.bfree) / stats.blocks) * 100);
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------ Wi-Fi (netsh) */

function decodeNetsh(buffer) {
  const utf8 = new TextDecoder('utf-8').decode(buffer);
  if (/Signal|Сигнал/i.test(utf8)) return utf8;
  try {
    return new TextDecoder('ibm866').decode(buffer);
  } catch {
    return utf8;
  }
}

function wifiInfo() {
  if (process.platform !== 'win32') return null;
  const res = spawnSync('netsh', ['wlan', 'show', 'interfaces'], { windowsHide: true });
  if (res.error || !res.stdout) return null;
  const text = decodeNetsh(res.stdout);
  const signal = text.match(/(?:Signal|Сигнал)\s*:\s*(\d+)\s*%/i);
  if (!signal) return null; // интерфейс не найден или Wi-Fi отключён
  const rssi = text.match(/Rssi\s*:\s*(-?\d+)/i);
  return {
    wifi: Number(signal[1]),
    rssi: rssi ? Number(rssi[1]) : null
  };
}

/* --------------------------------------------------------------- сборка */

function collect() {
  const payload = {
    cpu: cpuPercent(),
    ram: ramPercent(),
    uptime: Math.round(os.uptime())
  };

  const disk = diskPercent();
  if (disk !== null) payload.disk = disk;

  const wifi = wifiInfo();
  if (wifi) {
    payload.wifi = wifi.wifi;
    if (wifi.rssi !== null) payload.rssi = wifi.rssi;
  }

  return JSON.stringify(payload);
}

/* ------------------------------------------------------- отправка по TCP */

let socket = null;
let timer = null;

function connect() {
  const s = net.connect({ host: HOST, port: TCP_PORT });
  socket = s;

  s.on('connect', () => {
    console.log(`[TCP] подключено к ${HOST}:${TCP_PORT}`);
    // Первый замер CPU — сразу после подключения, дальше раз в секунду
    prevCpu = cpuSnapshot();
    clearInterval(timer);
    timer = setInterval(() => {
      if (!s.destroyed) s.write(`${collect()}\n`);
    }, INTERVAL_MS);
  });

  s.on('error', (err) => {
    clearInterval(timer);
    console.warn(`[TCP] ${err.message} — повтор через 3 с`);
    setTimeout(connect, 3000);
  });

  s.on('close', () => {
    clearInterval(timer);
  });
}

connect();

console.log(`Отправка показателей ПК на ${HOST}:${TCP_PORT}. Ctrl+C — выход.`);

process.on('SIGINT', () => {
  clearInterval(timer);
  if (socket) socket.destroy();
  process.exit(0);
});
