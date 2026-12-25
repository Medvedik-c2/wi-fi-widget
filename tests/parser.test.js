'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseMessage } = require('../src/parser');

test('JSON: плоский объект', () => {
  const result = parseMessage('{"temperature":23.4,"humidity":45,"rssi":-61}');
  assert.deepEqual(result.values, { temperature: 23.4, humidity: 45, rssi: -61 });
  assert.equal(result.raw, '{"temperature":23.4,"humidity":45,"rssi":-61}');
});

test('JSON: вложенный объект разворачивается через точку', () => {
  const result = parseMessage('{"sensors":{"temp":23.4,"hum":45},"ok":true}');
  assert.deepEqual(result.values, { 'sensors.temp': 23.4, 'sensors.hum': 45, ok: true });
});

test('JSON: строки с числами приводятся к числу', () => {
  const result = parseMessage('{"temp":"23.4","hum":"45,5","status":"online"}');
  assert.deepEqual(result.values, { temp: 23.4, hum: 45.5, status: 'online' });
});

test('key=value: разделители ; и ,', () => {
  assert.deepEqual(parseMessage('temp=23.4;hum=45').values, { temp: 23.4, hum: 45 });
  assert.deepEqual(parseMessage('temp: 23.4, hum: 45').values, { temp: 23.4, hum: 45 });
});

test('key=value: строковые значения и ключи с пробелами', () => {
  const result = parseMessage('room temp = 23.4;status=online|bat=87');
  assert.deepEqual(result.values, { 'room temp': 23.4, status: 'online', bat: 87 });
});

test('пустые и нераспознаваемые сообщения возвращают null', () => {
  assert.equal(parseMessage(''), null);
  assert.equal(parseMessage('   '), null);
  assert.equal(parseMessage(null), null);
  assert.equal(parseMessage('просто текст без пар'), null);
});

test('JSON-массив игнорируется', () => {
  assert.equal(parseMessage('[1,2,3]'), null);
});

test('битый JSON не ломает разбор key=value', () => {
  const result = parseMessage('{temp=23.4}');
  assert.deepEqual(result.values, { temp: 23.4 });
});
