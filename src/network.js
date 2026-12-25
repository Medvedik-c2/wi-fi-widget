'use strict';

const net = require('node:net');
const dgram = require('node:dgram');
const { EventEmitter } = require('node:events');
const { WebSocket } = require('ws');
const { parseMessage } = require('./parser');

/**
 * Приёмник данных из сети.
 *
 * Работает в трёх режимах одновременно:
 *   - TCP-сервер:       устройства подключаются и шлют строки/JSON (порт по умолчанию 9000)
 *   - UDP-слушатель:    устройства шлют датаграммы (порт по умолчанию 9001)
 *   - WebSocket-клиент: подключение к внешнему WS-серверу (если задан wsUrl)
 *
 * События:
 *   'data'   -> { source: 'tcp'|'udp'|'ws', values: {...}, raw, from, ts }
 *   'status' -> { tcp: {...}, udp: {...}, ws: {...} }
 */
class DataReceiver extends EventEmitter {
  constructor({ tcpPort = 9000, udpPort = 9001, wsUrl = '', host = '0.0.0.0' } = {}) {
    super();
    this.tcpPort = tcpPort;
    this.udpPort = udpPort;
    this.wsUrl = (wsUrl || '').trim();
    this.host = host;

    this.status = {
      tcp: { state: 'stopped', port: tcpPort, clients: 0, error: null },
      udp: { state: 'stopped', port: udpPort, error: null },
      ws: { state: this.wsUrl ? 'connecting' : 'disabled', url: this.wsUrl, error: null }
    };

    this._tcpServer = null;
    this._tcpSockets = new Set();
    this._udpSocket = null;
    this._ws = null;
    this._wsRetry = null;
    this._wsBackoff = 1000;
    this._stopped = false;
  }

  start() {
    this._stopped = false;
    this._startTcp();
    this._startUdp();
    if (this.wsUrl) this._connectWs();
    this._emitStatus();
  }

  stop() {
    this._stopped = true;
    clearTimeout(this._wsRetry);
    this._wsRetry = null;

    if (this._tcpServer) {
      this._tcpServer.close();
      this._tcpServer = null;
    }
    for (const socket of this._tcpSockets) socket.destroy();
    this._tcpSockets.clear();

    if (this._udpSocket) {
      try {
        this._udpSocket.close();
      } catch {
        // сокет уже закрыт
      }
      this._udpSocket = null;
    }

    if (this._ws) {
      const ws = this._ws;
      this._ws = null;
      ws.removeAllListeners();
      ws.on('error', () => {});
      try {
        ws.terminate();
      } catch {
        // соединение уже закрыто
      }
    }

    this.status.tcp = { ...this.status.tcp, state: 'stopped', clients: 0 };
    this.status.udp = { ...this.status.udp, state: 'stopped' };
    this.status.ws = { ...this.status.ws, state: this.wsUrl ? 'stopped' : 'disabled' };
    this._emitStatus();
  }

  // ---------------------------------------------------------------- TCP

  _startTcp() {
    const server = net.createServer((socket) => this._handleTcpSocket(socket));
    server.on('error', (err) => {
      this.status.tcp = { ...this.status.tcp, state: 'error', error: err.message };
      this._emitStatus();
    });
    server.listen(this.tcpPort, this.host, () => {
      this.status.tcp = { ...this.status.tcp, state: 'listening', port: this.tcpPort, error: null };
      this._emitStatus();
    });
    this._tcpServer = server;
  }

  _handleTcpSocket(socket) {
    this._tcpSockets.add(socket);
    this.status.tcp = { ...this.status.tcp, clients: this._tcpSockets.size };
    this._emitStatus();

    const from = socket.remoteAddress || null;
    let buffer = '';
    socket.setEncoding('utf8');

    socket.on('data', (chunk) => {
      buffer += chunk;

      // Построчный разбор: одна строка — одно сообщение.
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) this._handleText(line, 'tcp', from);

      // Устройство может прислать JSON без завершающего перевода строки.
      const rest = buffer.trim();
      if (rest.startsWith('{') && rest.endsWith('}')) {
        const parsed = parseMessage(rest);
        if (parsed) {
          buffer = '';
          this.emit('data', { source: 'tcp', values: parsed.values, raw: parsed.raw, from, ts: Date.now() });
        }
      }
    });

    socket.on('error', () => socket.destroy());
    socket.on('close', () => {
      this._tcpSockets.delete(socket);
      this.status.tcp = { ...this.status.tcp, clients: this._tcpSockets.size };
      this._emitStatus();
    });
  }

  // ---------------------------------------------------------------- UDP

  _startUdp() {
    const socket = dgram.createSocket('udp4');
    socket.on('error', (err) => {
      this.status.udp = { ...this.status.udp, state: 'error', error: err.message };
      this._emitStatus();
    });
    socket.on('message', (msg, rinfo) => {
      this._handleText(msg.toString('utf8'), 'udp', rinfo.address);
    });
    socket.bind(this.udpPort, () => {
      this.status.udp = { state: 'listening', port: this.udpPort, error: null };
      this._emitStatus();
    });
    this._udpSocket = socket;
  }

  // -------------------------------------------------------- WebSocket

  _connectWs() {
    if (this._stopped) return;
    const ws = new WebSocket(this.wsUrl);
    this._ws = ws;
    this.status.ws = { state: 'connecting', url: this.wsUrl, error: null };
    this._emitStatus();

    ws.on('open', () => {
      this._wsBackoff = 1000;
      this.status.ws = { state: 'open', url: this.wsUrl, error: null };
      this._emitStatus();
    });

    ws.on('message', (data) => this._handleText(data.toString(), 'ws', this.wsUrl));

    ws.on('error', (err) => {
      this.status.ws = { state: 'error', url: this.wsUrl, error: err.message };
      this._emitStatus();
    });

    ws.on('close', () => {
      if (this._stopped || this._ws !== ws) return;
      this._ws = null;
      this.status.ws = {
        state: 'error',
        url: this.wsUrl,
        error: this.status.ws.error || 'соединение закрыто'
      };
      this._emitStatus();
      this._scheduleWsReconnect();
    });
  }

  _scheduleWsReconnect() {
    clearTimeout(this._wsRetry);
    const delay = this._wsBackoff;
    this._wsBackoff = Math.min(this._wsBackoff * 2, 15000);
    this._wsRetry = setTimeout(() => {
      if (!this._stopped) this._connectWs();
    }, delay);
  }

  // ------------------------------------------------------------- общее

  _handleText(text, source, from) {
    const trimmed = text.trim();
    if (!trimmed) return;
    const parsed = parseMessage(trimmed);
    if (!parsed) return;
    this.emit('data', { source, values: parsed.values, raw: parsed.raw, from: from ?? null, ts: Date.now() });
  }

  _emitStatus() {
    this.emit('status', JSON.parse(JSON.stringify(this.status)));
  }
}

module.exports = { DataReceiver };
