'use strict';

/**
 * Разбор входящих сообщений от устройств.
 *
 * Поддерживаются два формата:
 *   1) JSON-объект:            {"temp": 23.4, "hum": 45}
 *                              {"sensors": {"temp": 23.4}} -> ключ "sensors.temp"
 *   2) Пары ключ=значение:     temp=23.4;hum=45   |   temp: 23.4, hum: 45
 *
 * Возвращает { values, raw } или null, если сообщение распознать не удалось.
 */

/** Приводит строковое значение к числу/булеву, если это возможно. */
function coerce(value) {
  if (typeof value === 'number') return value;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    const normalized = trimmed.replace(',', '.');
    if (/^-?\d+(\.\d+)?$/.test(normalized)) return Number(normalized);
    return trimmed;
  }
  return String(value);
}

/** Разворачивает вложенные объекты: { a: { b: 1 } } -> { "a.b": 1 }. */
function flattenObject(obj, prefix = '', out = {}) {
  for (const [key, value] of Object.entries(obj)) {
    if (value === null || value === undefined || Array.isArray(value)) continue;
    const name = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'object') {
      flattenObject(value, name, out);
    } else {
      out[name] = coerce(value);
    }
  }
  return out;
}

const PAIR_RE = /([\p{L}_][\p{L}\p{N} _.\-/]*?)\s*[:=]\s*(-?\d+(?:[.,]\d+)?|[^\s;,&|]+)/gu;

/** Разбирает текст вида "temp=23.4;hum=45" в объект значений. */
function parseKeyValues(text) {
  const out = {};
  for (const match of text.matchAll(PAIR_RE)) {
    const name = match[1].trim();
    if (!name) continue;
    out[name] = coerce(match[2]);
  }
  return out;
}

/**
 * Главная точка входа парсера.
 * @param {string} text сырое сообщение
 * @returns {{ values: Record<string, number|string|boolean>, raw: string } | null}
 */
function parseMessage(text) {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('{')) {
    try {
      const obj = JSON.parse(trimmed);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        const values = flattenObject(obj);
        if (Object.keys(values).length > 0) return { values, raw: trimmed };
      }
    } catch {
      // не JSON — пробуем разобрать как пары ключ=значение
    }
  }

  const values = parseKeyValues(trimmed);
  if (Object.keys(values).length === 0) return null;
  return { values, raw: trimmed };
}

module.exports = { parseMessage, parseKeyValues, flattenObject, coerce };
