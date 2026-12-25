'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const dgram = require('node:dgram');
const { once } = require('node:events');
const { WebSocketServer } = require('ws');
const { DataReceiver } = require('../src/network');

function getFreeTcpPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function getFreeUdpPort() {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket('udp4');
    socket.once('error', reject);
    socket.bind(0, '127.0.0.1', () => {
      const { port } = socket.address();
      socket.close(() => resolve(port));
    });
  });
}

async function waitFor(predicate, timeout = 3000, step = 25) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, step));
  }
  throw new Error('Таймаут ожидания условия');
}

async function createReceiver(extra = {}) {
  const tcpPort = await getFreeTcpPort();
  const udpPort = await getFreeUdpPort();
  const receiver = new DataReceiver({ tcpPort, udpPort, ...extra });
  const packets = [];
  receiver.on('data', (packet) => packets.push(packet));
  receiver.start();
  await waitFor(() => receiver.status.tcp.state === 'listening' && receiver.status.udp.state === 'listening');
  return { receiver, packets, tcpPort, udpPort };
}

test('TCP: принимает JSON-строки и пары key=value', async () => {
  const { receiver, packets, tcpPort } = await createReceiver();
  try {
    const client = net.connect({ port: tcpPort, host: '127.0.0.1' });
    await once(client, 'connect');
    client.write('{"temp":23.4,"hum":45}\n');
    client.write('rssi=-61;bat=87\n');
    await waitFor(() => packets.length >= 2);

    assert.equal(packets[0].source, 'tcp');
    assert.deepEqual(packets[0].values, { temp: 23.4, hum: 45 });
    assert.deepEqual(packets[1].values, { rssi: -61, bat: 87 });
    client.end();
  } finally {
    receiver.stop();
  }
});

test('TCP: JSON без перевода строки в одном пакете', async () => {
  const { receiver, packets, tcpPort } = await createReceiver();
  try {
    const client = net.connect({ port: tcpPort, host: '127.0.0.1' });
    await once(client, 'connect');
    client.write('{"temperature":21.5}');
    await waitFor(() => packets.length >= 1);
    assert.deepEqual(packets[0].values, { temperature: 21.5 });
    client.end();
  } finally {
    receiver.stop();
  }
});

test('UDP: принимает датаграммы', async () => {
  const { receiver, packets, udpPort } = await createReceiver();
  try {
    const sender = dgram.createSocket('udp4');
    sender.send(Buffer.from('load=37;uptime=12', 'utf8'), udpPort, '127.0.0.1');
    await waitFor(() => packets.length >= 1);
    assert.equal(packets[0].source, 'udp');
    assert.deepEqual(packets[0].values, { load: 37, uptime: 12 });
    sender.close();
  } finally {
    receiver.stop();
  }
});

test('WebSocket: подключается к серверу и принимает сообщения', async () => {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(wss, 'listening');
  const connection = once(wss, 'connection');
  const { port } = wss.address();

  const { receiver, packets } = await createReceiver({ wsUrl: `ws://127.0.0.1:${port}` });
  try {
    const [socket] = await connection;
    await waitFor(() => receiver.status.ws.state === 'open');
    socket.send('{"co2":412}');
    await waitFor(() => packets.length >= 1);
    assert.equal(packets[0].source, 'ws');
    assert.deepEqual(packets[0].values, { co2: 412 });
  } finally {
    receiver.stop();
    wss.close();
  }
});

test('stop() освобождает порты и переводит статусы в stopped', async () => {
  const { receiver, tcpPort, udpPort } = await createReceiver();
  receiver.stop();
  assert.equal(receiver.status.tcp.state, 'stopped');
  assert.equal(receiver.status.udp.state, 'stopped');

  // Порты должны снова быть доступны для прослушивания
  await new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(tcpPort, '127.0.0.1', () => probe.close(resolve));
  });

  await new Promise((resolve, reject) => {
    const udpProbe = dgram.createSocket('udp4');
    udpProbe.once('error', reject);
    udpProbe.bind(udpPort, '127.0.0.1', () => udpProbe.close(resolve));
  });
});
