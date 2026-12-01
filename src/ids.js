'use strict';
function parseId(value, optional = false) {
  if (value === undefined && optional) return undefined;
  if ((typeof value !== 'string' && typeof value !== 'number') ||
      !/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value)) || Number(value) <= 0) {
    throw new Error('ID phải là số nguyên dương hợp lệ.');
  }
  return Number(value);
}
module.exports = { parseId };
