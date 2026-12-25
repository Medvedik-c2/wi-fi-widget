'use strict';

/**
 * Эмулятор устройства: отправляет тестовые данные в виджет.
 *
 *   node examples/send-demo.js [host]
 *
 * По TCP (9000) шлёт JSON:            {"temperature":23.4,"humidity":45,"rssi":-61}
 * По UDP (9001) шлёт пары key=value:   load=37;uptime=123
 *
 * Порты можно переопределить переменными окружения TCP_PORT и UDP_PORT.
 */

const net = require('node:net');
const dgram = require('node:dgram');

const HOST = process.argv[2] || '127.0.0.1';
const TCP_PORT = Number(process.env.TCP_PORT || 9000);
const UDP_PORT = Number(process.env.UDP_PORT || 9001);

let tick = 0;

function makeJson() {
  tick += 1;
  const wave = Math.sin(tick / 6);
  return JSON.stringify({
    temperature: Number((23 + wave * 2.5 + Math.random()).toFixed(1)),
    humidity: Number((45 + Math.cos(tick / 5) * 6 + Math.random() * 2).toFixed(0)),
    rssi: Math.round(-55 - Math.random() * 12),
    uptime: tick
  });
}

function makePairs() {
  return `load=${Math.round(20 + Math.random() * 60)};clients=${Math.round(Math.random() * 4)}`;
}

// ------------------------------------------------------------------- TCP

let tcpSocket = null;
let tcpTimer = null;

function connectTcp() {
  const socket = net.connect({ host: HOST, port: TCP_PORT });
  tcpSocket = socket;

  socket.on('connect', () => {
    console.log(`[TCP] подключено к ${HOST}:${TCP_PORT}`);
    clearInterval(tcpTimer);
    tcpTimer = setInterval(() => {
      if (!socket.destroyed) socket.write(`${makeJson()}\n`);
    }, 1000);
  });

  socket.on('error', (err) => {
    clearInterval(tcpTimer);
    console.warn(`[TCP] ${err.message} — повтор через 3 с`);
    setTimeout(connectTcp, 3000);
  });

  socket.on('close', () => {
    clearInterval(tcpTimer);
  });
}

connectTcp();

// ------------------------------------------------------------------- UDP

const udpSocket = dgram.createSocket('udp4');
udpSocket.on('error', (err) => console.warn(`[UDP] ${err.message}`));

const udpTimer = setInterval(() => {
  const payload = Buffer.from(makePairs(), 'utf8');
  udpSocket.send(payload, UDP_PORT, HOST, (err) => {
    if (err) console.warn(`[UDP] ${err.message}`);
  });
}, 1000);

console.log(`Отправка демо-данных на ${HOST}: TCP ${TCP_PORT}, UDP ${UDP_PORT}. Ctrl+C — выход.`);

process.on('SIGINT', () => {
  clearInterval(udpTimer);
  clearInterval(tcpTimer);
  if (tcpSocket) tcpSocket.destroy();
  try {
    udpSocket.close();
  } catch {
    // сокет уже закрыт
  }
  process.exit(0);
});
