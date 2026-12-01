'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseId } = require('./ids');
const { getLatestPoll, getGroupsForPoll, getPollStatus, getPollResults } = require('./db');

function formatVietnamDateTime(isoString) {
  if (!isoString) return '';
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return String(isoString);
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(d);
}

/**
 * Parse chuỗi thời gian nhập từ CLI.
 * Hỗ trợ 'YYYY-MM-DD HH:mm' (mặc định +07:00) hoặc ISO-8601 đầy đủ.
 */
function parseDateTimeInput(raw) {
  if (raw === undefined || raw === null || raw === '' || raw === 'null') {
    return null;
  }
  const str = String(raw).trim();
  const localFormat = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?$/;
  const isoFormat = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;
  if (!localFormat.test(str) && !isoFormat.test(str)) {
    throw new Error('Dùng YYYY-MM-DD HH:mm hoặc ISO-8601 có múi giờ.');
  }
  const calendar = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(str);
  if (calendar) {
    const [, y, m, d, h = '00', minute = '00', second = '00'] = calendar;
    const year = Number(y), month = Number(m), day = Number(d);
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (month < 1 || month > 12 || day < 1 || day > days[month - 1] ||
        Number(h) > 23 || Number(minute) > 59 || Number(second) > 59) {
      throw new Error('Ngày hoặc giờ không tồn tại: ' + str);
    }
  }
  const localMatch = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?$/.exec(str);
  if (localMatch) {
    const seconds = localMatch[3] || '00';
    const iso = `${localMatch[1]}T${localMatch[2]}:${seconds}+07:00`;
    const parsed = Date.parse(iso);
    if (Number.isNaN(parsed)) {
      throw new Error(`Thời gian không hợp lệ: "${raw}"`);
    }
    return new Date(parsed).toISOString();
  }

  const parsed = Date.parse(str);
  if (Number.isNaN(parsed)) {
    throw new Error(`Thời gian không hợp lệ: "${raw}". Dùng định dạng "YYYY-MM-DD HH:mm" hoặc ISO-8601.`);
  }
  return new Date(parsed).toISOString();
}

function listPollsAndGroups(db) {
  const polls = db.prepare('SELECT * FROM polls ORDER BY id DESC').all();
  return polls.map((poll) => ({
    ...poll,
    status: getPollStatus(poll),
    groups: getGroupsForPoll(db, poll.id),
  }));
}

function createPoll(db, { title, rules = '', opensAt = null, closesAt = null, openNow = false }) {
  if (!title || !String(title).trim()) {
    throw new Error('Tên đợt bình chọn (--title) không được để trống.');
  }
  const parsedOpens = parseDateTimeInput(opensAt);
  const parsedCloses = parseDateTimeInput(closesAt);
  if (parsedOpens && parsedCloses && Date.parse(parsedOpens) >= Date.parse(parsedCloses)) {
    throw new Error('Thời gian đóng phải sau thời gian mở.');
  }

  const nowIso = new Date().toISOString();
  const res = db
    .prepare(
      `INSERT INTO polls (title, rules, opens_at, closes_at, manual_closed, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(String(title).trim(), String(rules || ''), parsedOpens, parsedCloses, openNow ? 0 : 1, nowIso, nowIso);

  return db.prepare('SELECT * FROM polls WHERE id = ?').get(res.lastInsertRowid);
}

function ensurePollEditableBeforeVoting(db, pollId) {
  const poll = db.prepare('SELECT * FROM polls WHERE id = ?').get(pollId);
  if (!poll) {
    throw new Error(`Không tìm thấy đợt bình chọn ID=${pollId}.`);
  }
  const status = getPollStatus(poll);
  if (status === 'open') {
    throw new Error('Không thể thêm/sửa nhóm khi đợt bình chọn đang mở.');
  }
  const voteCount = db.prepare('SELECT COUNT(*) AS cnt FROM votes WHERE poll_id = ?').get(pollId).cnt;
  if (voteCount > 0) {
    throw new Error('Đợt bình chọn đã có phiếu ghi nhận, không thể sửa danh sách nhóm.');
  }
  return poll;
}

function addGroup(db, { pollId, name, projectTitle, description = '', displayOrder }) {
  pollId = parseId(pollId, true);
  const targetPoll = pollId !== undefined
    ? db.prepare('SELECT * FROM polls WHERE id = ?').get(pollId)
    : getLatestPoll(db);
  if (!targetPoll) {
    throw new Error('Không tìm thấy đợt bình chọn.');
  }
  ensurePollEditableBeforeVoting(db, targetPoll.id);

  if (!name || !String(name).trim()) {
    throw new Error('Tên nhóm (--name) không được để trống.');
  }
  if (!projectTitle || !String(projectTitle).trim()) {
    throw new Error('Tên đề tài (--project) không được để trống.');
  }

  let order = Number.parseInt(displayOrder, 10);
  if (Number.isNaN(order)) {
    const maxRow = db
      .prepare('SELECT COALESCE(MAX(display_order), 0) AS maxOrder FROM groups WHERE poll_id = ?')
      .get(targetPoll.id);
    order = maxRow.maxOrder + 1;
  }

  const res = db
    .prepare(
      `INSERT INTO groups (poll_id, name, project_title, description, display_order)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(
      targetPoll.id,
      String(name).trim(),
      String(projectTitle).trim(),
      String(description || '').trim(),
      order
    );

  return db.prepare('SELECT * FROM groups WHERE id = ?').get(res.lastInsertRowid);
}

function updateGroup(db, { groupId, name, projectTitle, description, displayOrder }) {
  const id = parseId(groupId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new Error('Vui lòng truyền --id <groupId> hợp lệ.');
  }

  const existing = db.prepare('SELECT * FROM groups WHERE id = ?').get(id);
  if (!existing) {
    throw new Error(`Không tìm thấy nhóm ID=${id}.`);
  }
  ensurePollEditableBeforeVoting(db, existing.poll_id);

  const nextName = name !== undefined ? String(name).trim() : existing.name;
  const nextProject = projectTitle !== undefined ? String(projectTitle).trim() : existing.project_title;
  const nextDesc = description !== undefined ? String(description).trim() : existing.description;
  const nextOrder =
    displayOrder !== undefined && !Number.isNaN(Number.parseInt(displayOrder, 10))
      ? Number.parseInt(displayOrder, 10)
      : existing.display_order;

  if (!nextName || !nextProject) {
    throw new Error('Tên nhóm và tên đề tài không được để trống.');
  }

  db.prepare(
    `UPDATE groups
     SET name = ?, project_title = ?, description = ?, display_order = ?
     WHERE id = ?`
  ).run(nextName, nextProject, nextDesc, nextOrder, id);

  return db.prepare('SELECT * FROM groups WHERE id = ?').get(id);
}

function setPollManualClosed(db, { pollId, closed }) {
  pollId = parseId(pollId, true);
  const targetPoll = pollId !== undefined
    ? db.prepare('SELECT * FROM polls WHERE id = ?').get(pollId)
    : getLatestPoll(db);
  if (!targetPoll) {
    throw new Error('Không tìm thấy đợt bình chọn.');
  }

  const nowIso = new Date().toISOString();
  db.prepare('UPDATE polls SET manual_closed = ?, updated_at = ? WHERE id = ?').run(
    closed ? 1 : 0,
    nowIso,
    targetPoll.id
  );

  const updated = db.prepare('SELECT * FROM polls WHERE id = ?').get(targetPoll.id);
  return {
    poll: updated,
    status: getPollStatus(updated),
  };
}

/**
 * Chống spreadsheet formula injection và escape CSV theo chuẩn RFC 4180.
 */
function sanitizeCsvCell(value) {
  let str = value === null || value === undefined ? '' : String(value);
  if (/^[\t\r ]*[=+\-@]/.test(str) || /^[\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Xuất danh sách phiếu chi tiết ra file CSV (UTF-8 BOM cho Excel Windows).
 */
function buildVotesCsv(rows, { includeProject = true } = {}) {
  const headers = ['STT', 'Họ và tên', 'Email', 'MSSV', 'Nhóm'];
  if (includeProject) headers.push('Đề tài');
  headers.push('Thời gian bỏ phiếu (GMT+7)');
  const lines = [headers.map(sanitizeCsvCell).join(',')];
  rows.forEach((row, idx) => {
    const record = [idx + 1, row.fullName, row.email, row.studentId, row.groupName];
    if (includeProject) record.push(row.projectTitle);
    record.push(formatVietnamDateTime(row.createdAt));
    lines.push(record.map(sanitizeCsvCell).join(','));
  });
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

function exportVotesCsv(db, exportsDir, pollId) {
  pollId = parseId(pollId, true);
  const targetPoll = pollId !== undefined
    ? db.prepare('SELECT * FROM polls WHERE id = ?').get(pollId)
    : getLatestPoll(db);
  if (!targetPoll) {
    throw new Error('Không tìm thấy đợt bình chọn để xuất.');
  }

  fs.mkdirSync(exportsDir, { recursive: true });

  const rows = db
    .prepare(
      `SELECT
         v.full_name AS fullName,
         v.email AS email,
         v.student_id AS studentId,
         g.name AS groupName,
         g.project_title AS projectTitle,
         v.created_at AS createdAt
       FROM votes v
       JOIN groups g ON g.id = v.group_id AND g.poll_id = v.poll_id
       WHERE v.poll_id = ?
       ORDER BY v.created_at ASC, v.id ASC`
    )
    .all(targetPoll.id);

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const fileName = `votes-poll-${targetPoll.id}-${stamp}.csv`;
  const filePath = path.join(exportsDir, fileName);

  // UTF-8 BOM để Excel Windows hiển thị đúng tiếng Việt có dấu
  const csvContent = buildVotesCsv(rows);
  fs.writeFileSync(filePath, csvContent, 'utf8');

  return {
    pollId: targetPoll.id,
    rowCount: rows.length,
    filePath,
  };
}

/**
 * Sao lưu SQLite an toàn khi đang chạy WAL bằng better-sqlite3 backup API.
 */
async function backupDatabase(db, backupsDir) {
  fs.mkdirSync(backupsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const fileName = `voting-backup-${stamp}.db`;
  const filePath = path.join(backupsDir, fileName);

  await db.backup(filePath);
  return { filePath };
}

function getResultsSummary(db, pollId) {
  pollId = parseId(pollId, true);
  const targetPoll = pollId !== undefined
    ? db.prepare('SELECT * FROM polls WHERE id = ?').get(pollId)
    : getLatestPoll(db);
  if (!targetPoll) {
    throw new Error('Không tìm thấy đợt bình chọn.');
  }
  return {
    poll: targetPoll,
    status: getPollStatus(targetPoll),
    results: getPollResults(db, targetPoll.id),
  };
}

module.exports = {
  formatVietnamDateTime,
  parseDateTimeInput,
  listPollsAndGroups,
  createPoll,
  addGroup,
  updateGroup,
  setPollManualClosed,
  sanitizeCsvCell,
  buildVotesCsv,
  exportVotesCsv,
  backupDatabase,
  getResultsSummary,
};
