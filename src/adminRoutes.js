'use strict';

const crypto = require('node:crypto');
const express = require('express');
const { getLatestPoll, getPollStatus, getPollResults } = require('./db');
const {
  setPollManualClosed,
  sanitizeCsvCell,
  formatVietnamDateTime,
} = require('./adminService');
const { syncGroupsFromSheet } = require('./sheetSync');
const { createRateLimiter } = require('./rateLimit');

const SESSION_COOKIE_NAME = 'voting_admin_session';

function isLoopbackAddress(addr) {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

/**
 * Chỉ cho phép truy cập trực tiếp từ localhost trên máy chủ.
 * Từ chối mọi request đi qua Cloudflare Tunnel hoặc proxy bên ngoài.
 */
function isDirectLocalhost(req) {
  const remoteAddr = req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : '';
  if (!isLoopbackAddress(remoteAddr)) {
    return false;
  }

  const proxyHeaders = ['cf-connecting-ip', 'cf-ray', 'x-forwarded-for', 'x-forwarded-host'];
  for (const header of proxyHeaders) {
    if (req.headers[header] !== undefined) {
      return false;
    }
  }
  return true;
}

function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return cookies;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    cookies[key] = decodeURIComponent(val);
  }
  return cookies;
}

function constantTimePasswordMatch(input, expected) {
  if (typeof input !== 'string' || typeof expected !== 'string' || !expected) {
    return false;
  }
  const inputHash = crypto.createHash('sha256').update(input, 'utf8').digest();
  const expectedHash = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(inputHash, expectedHash);
}

function requireDirectLocalhost(req, res, next) {
  if (!isDirectLocalhost(req)) {
    return res.status(403).json({
      ok: false,
      code: 'ADMIN_LOCAL_ONLY',
      message: 'Trang quản trị chỉ được phép truy cập trực tiếp từ localhost trên máy chủ.',
    });
  }
  return next();
}

function createAdminRouter({ db, config, nowProvider = Date.now }) {
  const router = express.Router();
  const sessions = new Map();

  const cleanupTimer = setInterval(() => {
    const now = nowProvider();
    for (const [token, session] of sessions.entries()) {
      if (session.expiresAt <= now) {
        sessions.delete(token);
      }
    }
  }, 60_000);
  if (typeof cleanupTimer.unref === 'function') {
    cleanupTimer.unref();
  }

  const loginRateLimiter = createRateLimiter({
    windowMs: (config.admin && config.admin.loginRateLimitWindowMs) || 60_000,
    maxRequests: (config.admin && config.admin.loginRateLimitMaxRequests) || 5,
    keyGenerator: (req) => (req.socket && req.socket.remoteAddress) || 'local',
    nowProvider,
  });

  router.use(requireDirectLocalhost);

  function getConfiguredPassword() {
    return config.admin && config.admin.password ? String(config.admin.password) : '';
  }

  function getActiveSession(req) {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[SESSION_COOKIE_NAME];
    if (!token) return null;
    const session = sessions.get(token);
    if (!session) return null;
    if (session.expiresAt <= nowProvider()) {
      sessions.delete(token);
      return null;
    }
    return { token, session };
  }

  function requireAdminAuth(req, res, next) {
    if (!getConfiguredPassword()) {
      return res.status(503).json({
        ok: false,
        code: 'ADMIN_DISABLED',
        message: 'Chưa cấu hình ADMIN_PASSWORD trong file .env hoặc biến môi trường.',
      });
    }
    const active = getActiveSession(req);
    if (!active) {
      return res.status(401).json({
        ok: false,
        code: 'UNAUTHORIZED',
        message: 'Vui lòng đăng nhập quản trị viên.',
      });
    }
    req.adminSession = active;
    return next();
  }

  router.get('/session', (req, res) => {
    const configured = Boolean(getConfiguredPassword());
    const authenticated = configured && Boolean(getActiveSession(req));
    return res.json({
      ok: true,
      configured,
      authenticated,
    });
  });

  router.post('/login', loginRateLimiter, (req, res) => {
    const expectedPassword = getConfiguredPassword();
    if (!expectedPassword) {
      return res.status(503).json({
        ok: false,
        code: 'ADMIN_DISABLED',
        message: 'Chưa cấu hình ADMIN_PASSWORD trong file .env hoặc biến môi trường.',
      });
    }

    const password = req.body && typeof req.body.password === 'string' ? req.body.password : '';
    if (!constantTimePasswordMatch(password, expectedPassword)) {
      return res.status(401).json({
        ok: false,
        code: 'INVALID_PASSWORD',
        message: 'Mật khẩu quản trị không đúng.',
      });
    }

    const token = crypto.randomBytes(32).toString('hex');
    const ttlMs = (config.admin && config.admin.sessionTtlMs) || 4 * 60 * 60 * 1000;
    sessions.set(token, { expiresAt: nowProvider() + ttlMs });

    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/`
    );
    return res.json({ ok: true, message: 'Đăng nhập thành công.' });
  });

  router.post('/logout', (req, res) => {
    const active = getActiveSession(req);
    if (active) {
      sessions.delete(active.token);
    }
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`
    );
    return res.json({ ok: true });
  });

  router.get('/overview', requireAdminAuth, (req, res) => {
    const poll = getLatestPoll(db);
    if (!poll) {
      return res.status(404).json({
        ok: false,
        code: 'POLL_NOT_FOUND',
        message: 'Chưa có đợt bình chọn nào.',
      });
    }

    const status = getPollStatus(poll, nowProvider());
    const results = getPollResults(db, poll.id);
    const votes = db
      .prepare(
        `SELECT
           v.id,
           v.full_name AS fullName,
           v.email,
           v.student_id AS studentId,
           g.name AS groupName,
           v.created_at AS createdAt
         FROM votes v
         JOIN groups g ON g.id = v.group_id AND g.poll_id = v.poll_id
         WHERE v.poll_id = ?
         ORDER BY v.created_at DESC, v.id DESC`
      )
      .all(poll.id);

    return res.json({
      ok: true,
      poll: {
        id: poll.id,
        title: poll.title,
        opensAt: poll.opens_at,
        closesAt: poll.closes_at,
        manualClosed: poll.manual_closed === 1,
        status,
      },
      results,
      votes,
    });
  });

  router.post('/poll/open', requireAdminAuth, (req, res) => {
    const out = setPollManualClosed(db, { closed: false });
    return res.json({
      ok: true,
      message: 'Đã mở bình chọn.',
      status: out.status,
    });
  });

  router.post('/poll/close', requireAdminAuth, (req, res) => {
    const out = setPollManualClosed(db, { closed: true });
    return res.json({
      ok: true,
      message: 'Đã đóng bình chọn.',
      status: out.status,
    });
  });

  router.post('/poll/sync-sheet', requireAdminAuth, async (req, res, next) => {
    try {
      const sheetUrl = config.googleSheet && config.googleSheet.url;
      const columnName =
        (config.googleSheet && config.googleSheet.columnName) || 'Tên nhóm';
      const out = await syncGroupsFromSheet(db, { sheetUrl, columnName });
      return res.json({
        ok: true,
        message: `Đã đồng bộ ${out.totalGroups} nhóm từ Google Sheet (thêm mới ${out.added}).`,
        ...out,
      });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/export', requireAdminAuth, (req, res) => {
    const poll = getLatestPoll(db);
    if (!poll) {
      return res.status(404).json({
        ok: false,
        code: 'POLL_NOT_FOUND',
        message: 'Không tìm thấy đợt bình chọn.',
      });
    }

    const rows = db
      .prepare(
        `SELECT
           v.full_name AS fullName,
           v.email,
           v.student_id AS studentId,
           g.name AS groupName,
           g.project_title AS projectTitle,
           v.created_at AS createdAt
         FROM votes v
         JOIN groups g ON g.id = v.group_id AND g.poll_id = v.poll_id
         WHERE v.poll_id = ?
         ORDER BY v.created_at ASC, v.id ASC`
      )
      .all(poll.id);

    const headers = ['STT', 'Họ và tên', 'Email', 'MSSV', 'Nhóm', 'Thời gian bỏ phiếu (GMT+7)'];
    const lines = [headers.map(sanitizeCsvCell).join(',')];

    rows.forEach((row, idx) => {
      const record = [
        idx + 1,
        row.fullName,
        row.email,
        row.studentId,
        row.groupName,
        formatVietnamDateTime(row.createdAt),
      ];
      lines.push(record.map(sanitizeCsvCell).join(','));
    });

    const csvContent = '\uFEFF' + lines.join('\r\n') + '\r\n';
    const stamp = new Date(nowProvider()).toISOString().slice(0, 19).replace(/[:T]/g, '-');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="votes-poll-${poll.id}-${stamp}.csv"`
    );
    return res.send(csvContent);
  });

  return router;
}

module.exports = {
  isDirectLocalhost,
  requireDirectLocalhost,
  createAdminRouter,
};
