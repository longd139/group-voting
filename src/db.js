'use strict';

const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

const SAMPLE_GROUPS = [
  {
    name: 'Nhóm 1 - GreenCampus',
    projectTitle: 'Ứng dụng phân loại rác thải thông minh trong khuôn viên trường',
    description: 'Nhận diện loại rác qua camera điện thoại và gợi ý thùng rác gần nhất.',
    displayOrder: 1,
  },
  {
    name: 'Nhóm 2 - StudyMate',
    projectTitle: 'Nền tảng ghép cặp học nhóm và chia sẻ tài liệu môn học',
    description: 'Kết nối sinh viên cùng môn học, đặt lịch ôn tập và trao đổi ghi chú.',
    displayOrder: 2,
  },
  {
    name: 'Nhóm 3 - SafeBus',
    projectTitle: 'Hệ thống theo dõi xe buýt đưa đón sinh viên theo thời gian thực',
    description: 'Cập nhật vị trí xe, dự báo giờ đến trạm và gửi thông báo trễ chuyến.',
    displayOrder: 3,
  },
  {
    name: 'Nhóm 4 - MedQueue',
    projectTitle: 'Đặt lịch khám và theo dõi hàng chờ tại phòng y tế trường học',
    description: 'Giảm thời gian chờ đợi nhờ lấy số trực tuyến và nhắc lượt tự động.',
    displayOrder: 4,
  },
  {
    name: 'Nhóm 5 - VietSign',
    projectTitle: 'Công cụ hỗ trợ dịch ngôn ngữ ký hiệu tiếng Việt cơ bản',
    description: 'Chuyển đổi cử chỉ tay sang văn bản tiếng Việt để hỗ trợ giao tiếp.',
    displayOrder: 5,
  },
  {
    name: 'Nhóm 6 - FinTrack',
    projectTitle: 'Trợ lý quản lý chi tiêu cá nhân dành cho sinh viên ở trọ',
    description: 'Theo dõi tiền phòng, điện nước, ăn uống và cảnh báo vượt ngân sách.',
    displayOrder: 6,
  },
];

function createAppError(code, status, message) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  return err;
}

/**
 * Khởi tạo kết nối SQLite, cấu hình WAL/foreign_keys/busy_timeout và tạo bảng nếu chưa có.
 */
function openDatabase(dbFilePath) {
  const dir = path.dirname(dbFilePath);
  fs.mkdirSync(dir, { recursive: true });

  const db = new Database(dbFilePath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  db.exec(`
    CREATE TABLE IF NOT EXISTS polls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      rules TEXT NOT NULL DEFAULT '',
      opens_at TEXT,
      closes_at TEXT,
      manual_closed INTEGER NOT NULL DEFAULT 1 CHECK (manual_closed IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS groups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      poll_id INTEGER NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      project_title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      display_order INTEGER NOT NULL DEFAULT 0,
      UNIQUE (id, poll_id)
    );

    CREATE TABLE IF NOT EXISTS votes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      poll_id INTEGER NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
      group_id INTEGER NOT NULL,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL,
      student_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (poll_id, student_id),
      UNIQUE (poll_id, email),
      FOREIGN KEY (group_id, poll_id) REFERENCES groups(id, poll_id) ON DELETE RESTRICT
    );

    CREATE INDEX IF NOT EXISTS idx_groups_poll_order ON groups (poll_id, display_order, id);
    CREATE INDEX IF NOT EXISTS idx_votes_poll_group ON votes (poll_id, group_id);
  `);

  return db;
}

/**
 * Chỉ seed dữ liệu mẫu khi database chưa có đợt bình chọn nào.
 * Chạy lại nhiều lần không nhân đôi hoặc ghi đè dữ liệu.
 */
function seedIfEmpty(db, defaultPollConfig) {
  const row = db.prepare('SELECT COUNT(*) AS count FROM polls').get();
  if (row.count > 0) {
    return false;
  }

  const nowIso = new Date().toISOString();
  const insertPoll = db.prepare(`
    INSERT INTO polls (title, rules, opens_at, closes_at, manual_closed, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const insertGroup = db.prepare(`
    INSERT INTO groups (poll_id, name, project_title, description, display_order)
    VALUES (?, ?, ?, ?, ?)
  `);

  const seedTx = db.transaction(() => {
    const doubleCheck = db.prepare('SELECT COUNT(*) AS count FROM polls').get();
    if (doubleCheck.count > 0) return false;

    const pollResult = insertPoll.run(
      defaultPollConfig.title,
      defaultPollConfig.rules || '',
      defaultPollConfig.opensAt || null,
      defaultPollConfig.closesAt || null,
      defaultPollConfig.manualClosed === false ? 0 : 1,
      nowIso,
      nowIso
    );

    const pollId = pollResult.lastInsertRowid;
    for (const group of SAMPLE_GROUPS) {
      insertGroup.run(pollId, group.name, group.projectTitle, group.description, group.displayOrder);
    }
    return true;
  });

  return seedTx();
}

/**
 * Tính trạng thái hiện tại của đợt bình chọn dựa trên trạng thái đóng thủ công và thời gian mở/đóng.
 * Trả về: 'upcoming' | 'open' | 'closed'
 */
function getPollStatus(poll, nowMs = Date.now()) {
  if (!poll) return null;
  if (poll.manual_closed === 1) {
    return 'closed';
  }
  if (poll.opens_at) {
    const opensMs = Date.parse(poll.opens_at);
    if (!Number.isNaN(opensMs) && nowMs < opensMs) {
      return 'upcoming';
    }
  }
  if (poll.closes_at) {
    const closesMs = Date.parse(poll.closes_at);
    if (!Number.isNaN(closesMs) && nowMs >= closesMs) {
      return 'closed';
    }
  }
  return 'open';
}

function getLatestPoll(db) {
  return db.prepare('SELECT * FROM polls ORDER BY id DESC LIMIT 1').get() || null;
}

function getGroupsForPoll(db, pollId) {
  return db
    .prepare(
      `SELECT id, poll_id, name, project_title, description, display_order
       FROM groups
       WHERE poll_id = ?
       ORDER BY display_order ASC, id ASC`
    )
    .all(pollId);
}

/**
 * Tính kết quả tổng hợp theo từng nhóm cho một đợt bình chọn.
 * Xử lý đúng trường hợp chưa có phiếu và trường hợp đồng hạng.
 */
function getPollResults(db, pollId) {
  const rows = db
    .prepare(
      `SELECT
         g.id,
         g.name,
         g.project_title AS projectTitle,
         g.display_order AS displayOrder,
         COUNT(v.id) AS votes
       FROM groups g
       LEFT JOIN votes v ON v.group_id = g.id AND v.poll_id = g.poll_id
       WHERE g.poll_id = ?
       GROUP BY g.id
       ORDER BY votes DESC, g.display_order ASC, g.id ASC`
    )
    .all(pollId);

  const totalVotes = rows.reduce((sum, item) => sum + item.votes, 0);

  let currentRank = 0;
  let lastVotes = null;
  const groups = rows.map((item, index) => {
    if (totalVotes === 0) {
      return {
        id: item.id,
        name: item.name,
        projectTitle: item.projectTitle,
        votes: 0,
        percentage: 0,
        rank: null,
      };
    }

    if (lastVotes === null || item.votes < lastVotes) {
      currentRank = index + 1;
      lastVotes = item.votes;
    }

    return {
      id: item.id,
      name: item.name,
      projectTitle: item.projectTitle,
      votes: item.votes,
      percentage: Number(((item.votes / totalVotes) * 100).toFixed(1)),
      rank: currentRank,
    };
  });

  const topVotes = totalVotes > 0 && groups.length > 0 ? groups[0].votes : 0;
  const winners = totalVotes > 0 ? groups.filter((g) => g.votes === topVotes) : [];

  return {
    totalVotes,
    isTie: winners.length > 1,
    winners: winners.map((w) => ({ id: w.id, name: w.name, votes: w.votes })),
    groups,
  };
}

/**
 * Ghi phiếu bình chọn trong transaction IMMEDIATE để ngăn race condition.
 */
function castVote(db, { pollId, groupId, fullName, email, studentId }, nowMs = Date.now()) {
  const selectPoll = db.prepare('SELECT * FROM polls WHERE id = ?');
  const selectGroup = db.prepare('SELECT id, name, project_title FROM groups WHERE id = ? AND poll_id = ?');
  const insertVote = db.prepare(`
    INSERT INTO votes (poll_id, group_id, full_name, email, student_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const tx = db.transaction(() => {
    const poll = selectPoll.get(pollId);
    if (!poll) {
      throw createAppError('POLL_NOT_FOUND', 404, 'Không tìm thấy đợt bình chọn.');
    }

    const status = getPollStatus(poll, nowMs);
    if (status === 'upcoming') {
      throw createAppError('POLL_NOT_OPEN', 403, 'Đợt bình chọn chưa mở. Vui lòng quay lại trong thời gian quy định.');
    }
    if (status === 'closed') {
      throw createAppError('POLL_CLOSED', 403, 'Đợt bình chọn đã đóng. Không thể gửi thêm phiếu.');
    }

    const group = selectGroup.get(groupId, pollId);
    if (!group) {
      throw createAppError(
        'INVALID_GROUP',
        400,
        'Nhóm được chọn không tồn tại hoặc không thuộc đợt bình chọn hiện tại.'
      );
    }

    const createdAt = new Date(nowMs).toISOString();
    try {
      insertVote.run(pollId, groupId, fullName, email, studentId, createdAt);
    } catch (err) {
      if (
        err &&
        (err.code === 'SQLITE_CONSTRAINT_UNIQUE' ||
          (typeof err.message === 'string' && err.message.includes('UNIQUE constraint failed')))
      ) {
        throw createAppError(
          'DUPLICATE_VOTE',
          409,
          'Email hoặc MSSV này đã được sử dụng trong đợt bình chọn này.'
        );
      }
      throw err;
    }

    return {
      pollId: poll.id,
      groupId: group.id,
      groupName: group.name,
      projectTitle: group.project_title,
      votedAt: createdAt,
    };
  });

  return tx.immediate();
}

module.exports = {
  openDatabase,
  seedIfEmpty,
  getPollStatus,
  getLatestPoll,
  getGroupsForPoll,
  getPollResults,
  castVote,
  createAppError,
};
