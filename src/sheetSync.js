'use strict';

const { getLatestPoll } = require('./db');
const { parseId } = require('./ids');
function sheetError(message, status = 422) {
  return Object.assign(new Error(message), { code: 'SHEET_SYNC_ERROR', status });
}


/**
 * Chuyển URL Google Sheet (/edit?gid=...) sang URL export CSV.
 */
function buildGoogleSheetCsvUrl(sheetUrl) {
  if (!sheetUrl || typeof sheetUrl !== 'string') {
    throw sheetError('URL Google Sheet không hợp lệ.');
  }
  const idMatch = /\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/.exec(sheetUrl);
  if (!idMatch) {
    throw sheetError('Không tìm thấy ID bảng tính trong URL Google Sheet.');
  }
  const spreadsheetId = idMatch[1];
  const gidMatch = /[?&#]gid=(\d+)/.exec(sheetUrl);
  const gid = gidMatch ? gidMatch[1] : '0';
  return `https://docs.google.com/spreadsheets/d/${spreadsheetId}/export?format=csv&gid=${gid}`;
}

/**
 * Parse chuỗi CSV chuẩn RFC 4180 thành mảng 2 chiều.
 */
function parseCsv(text) {
  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    const next = clean[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (inQuotes) throw sheetError('CSV không hợp lệ: thiếu dấu nháy đóng.');

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }

  return rows;
}

/**
 * Tìm cột theo tên tiêu đề (mặc định "Tên nhóm") và trích xuất danh sách tên nhóm unique.
 */
function extractUniqueGroupNamesFromCsv(csvText, columnName = 'Tên nhóm') {
  const rows = parseCsv(csvText);
  const targetHeader = columnName.trim().toLowerCase();

  let headerRowIdx = -1;
  let colIdx = -1;

  for (let r = 0; r < rows.length; r += 1) {
    for (let c = 0; c < rows[r].length; c += 1) {
      if (rows[r][c].trim().replace(/\s+/g, ' ').toLowerCase() === targetHeader) {
        headerRowIdx = r;
        colIdx = c;
        break;
      }
    }
    if (colIdx !== -1) break;
  }

  if (colIdx === -1) {
    throw sheetError(`Không tìm thấy cột "${columnName}" trong Google Sheet.`);
  }

  const seen = new Set();
  const names = [];

  for (let r = headerRowIdx + 1; r < rows.length; r += 1) {
    const raw = rows[r][colIdx];
    if (typeof raw !== 'string') continue;
    const normalized = raw.trim().replace(/\s+/g, ' ');
    if (!normalized) continue;

    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(normalized);
  }

  return names;
}

/**
 * Tải CSV từ Google Sheet và đồng bộ danh sách nhóm vào database.
 * - Nếu đợt chưa có phiếu: cập nhật toàn bộ danh sách nhóm theo đúng thứ tự mới.
 * - Nếu đợt đã có phiếu: chỉ thêm nhóm mới chưa tồn tại để bảo toàn phiếu đã bầu.
 */
async function syncGroupsFromSheet(db, { sheetUrl, pollId, columnName = 'Tên nhóm' }) {
  pollId = parseId(pollId, true);
  const targetPoll = pollId !== undefined
    ? db.prepare('SELECT * FROM polls WHERE id = ?').get(pollId)
    : getLatestPoll(db);
  if (!targetPoll) {
    throw sheetError('Không tìm thấy đợt bình chọn.');
  }

  const csvUrl = buildGoogleSheetCsvUrl(sheetUrl);
  let response, bodyText;
  try {
    response = await fetch(csvUrl, { redirect: 'follow', signal: AbortSignal.timeout(15_000) });
    bodyText = await response.text();
  } catch (err) {
    throw sheetError(err.name === 'TimeoutError' || err.name === 'AbortError'
      ? 'Google Sheet phản hồi quá chậm. Vui lòng thử lại.'
      : 'Không kết nối được Google Sheet. Kiểm tra kết nối mạng.', 502);
  }
  if (!response.ok) {
    throw sheetError(`Không tải được Google Sheet (HTTP ${response.status}). Hãy đảm bảo Sheet đang bật chia sẻ "Ai có đường liên kết đều xem được".`);
  }

  const contentType = response.headers.get('content-type') || '';

  if (contentType.includes('text/html') || bodyText.trim().startsWith('<!DOCTYPE html')) {
    throw sheetError('Google Sheet chưa mở quyền xem công khai ("Ai có đường liên kết đều xem được").');
  }

  const groupNames = extractUniqueGroupNamesFromCsv(bodyText, columnName);
  if (groupNames.length === 0) {
    throw sheetError(`Cột "${columnName}" không có tên nhóm nào hợp lệ.`);
  }

  const syncTx = db.transaction(() => {
    const voteCount = db.prepare('SELECT COUNT(*) AS cnt FROM votes WHERE poll_id = ?').get(targetPoll.id).cnt;
    if (voteCount === 0) {
      db.prepare('DELETE FROM groups WHERE poll_id = ?').run(targetPoll.id);
      const insert = db.prepare(
        'INSERT INTO groups (poll_id, name, project_title, description, display_order) VALUES (?, ?, ?, ?, ?)'
      );
      groupNames.forEach((name, idx) => {
        insert.run(targetPoll.id, name, name, '', idx + 1);
      });
      return { mode: 'replaced', totalGroups: groupNames.length, added: groupNames.length, names: groupNames };
    }

    const existing = db.prepare('SELECT name, display_order FROM groups WHERE poll_id = ?').all(targetPoll.id);
    const existingKeys = new Set(existing.map((g) => g.name.trim().toLowerCase()));
    let maxOrder = existing.reduce((max, g) => Math.max(max, g.display_order || 0), 0);

    const insert = db.prepare(
      'INSERT INTO groups (poll_id, name, project_title, description, display_order) VALUES (?, ?, ?, ?, ?)'
    );
    let added = 0;
    for (const name of groupNames) {
      const key = name.toLowerCase();
      if (!existingKeys.has(key)) {
        maxOrder += 1;
        insert.run(targetPoll.id, name, name, '', maxOrder);
        existingKeys.add(key);
        added += 1;
      }
    }

    return {
      mode: 'appended',
      totalGroups: existing.length + added,
      added,
      names: groupNames,
    };
  });

  return {
    pollId: targetPoll.id,
    ...syncTx.immediate(),
  };
}

module.exports = {
  buildGoogleSheetCsvUrl,
  parseCsv,
  extractUniqueGroupNamesFromCsv,
  syncGroupsFromSheet,
};
