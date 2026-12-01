'use strict';
function parsePort(raw = '3000') {
  const text = String(raw);
  if (!/^\d+$/.test(text) || Number(text) < 1 || Number(text) > 65535) {
    throw new Error('PORT phải là số nguyên từ 1 đến 65535.');
  }
  return Number(text);
}
module.exports = { parsePort };
