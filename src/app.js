'use strict';

const path = require('node:path');
const express = require('express');
const { getLatestPoll, getGroupsForPoll, getPollStatus, getPollResults, castVote } = require('./db');
const { validateVotePayload, validateIdentityPayload } = require('./validation');
const { getClientIp, createRateLimiter } = require('./rateLimit');
const { createAdminRouter, requireDirectLocalhost } = require('./adminRoutes');

function createApp({ db, config, nowProvider = Date.now }) {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', config.server.trustProxy);

  // Security headers cơ bản, không bật CORS cho mọi origin (dùng cùng origin)
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"
    );
    next();
  });

  // Chỉ nhận JSON body tối đa 16 KB
  app.use('/api', express.json({ limit: config.server.bodyLimit }));

  const voteRateLimiter = createRateLimiter({
    windowMs: config.rateLimit.windowMs,
    maxRequests: config.rateLimit.maxRequests,
    keyGenerator: (req) => getClientIp(req, config.server),
    nowProvider,
  });

  // GET /api/poll: thông tin đợt bình chọn, danh sách nhóm và kết quả (chỉ khi đã đóng)
  app.get('/api/poll', (req, res) => {
    const nowMs = nowProvider();
    const poll = getLatestPoll(db);
    if (!poll) {
      return res.status(404).json({
        ok: false,
        code: 'POLL_NOT_FOUND',
        message: 'Chưa có đợt bình chọn nào được tạo.',
      });
    }

    const status = getPollStatus(poll, nowMs);
    const groups = getGroupsForPoll(db, poll.id).map((g) => ({
      id: g.id,
      name: g.name,
      projectTitle: g.project_title,
      description: g.description,
      displayOrder: g.display_order,
    }));

    const results = status === 'closed' ? getPollResults(db, poll.id) : null;

    return res.json({
      ok: true,
      poll: {
        id: poll.id,
        title: poll.title,
        rules: poll.rules,
        opensAt: poll.opens_at,
        closesAt: poll.closes_at,
        manualClosed: poll.manual_closed === 1,
        status,
        timezone: config.timezone,
        serverTime: new Date(nowMs).toISOString(),
        studentIdHint: config.validation.studentIdHint,
      },
      groups,
      results,
    });
  });

  // POST /api/votes/check: Bước 1 - kiểm tra hợp lệ và kiểm tra đã bỏ phiếu chưa
  app.post('/api/votes/check', voteRateLimiter, (req, res) => {
    const validation = validateIdentityPayload(req.body, config.validation);
    if (!validation.ok) {
      return res.status(400).json({
        ok: false,
        code: 'VALIDATION_ERROR',
        message: validation.message,
        fieldErrors: validation.fieldErrors,
      });
    }

    const nowMs = nowProvider();
    const poll = getLatestPoll(db);
    if (!poll) {
      return res.status(404).json({
        ok: false,
        code: 'POLL_NOT_FOUND',
        message: 'Chưa có đợt bình chọn nào được tạo.',
      });
    }

    const status = getPollStatus(poll, nowMs);
    if (status === 'upcoming') {
      return res.status(403).json({
        ok: false,
        code: 'POLL_NOT_OPEN',
        message: 'Đợt bình chọn chưa mở. Vui lòng quay lại trong thời gian quy định.',
      });
    }
    if (status === 'closed') {
      return res.status(403).json({
        ok: false,
        code: 'POLL_CLOSED',
        message: 'Đợt bình chọn đã đóng. Không thể gửi thêm phiếu.',
      });
    }

    const existing = db
      .prepare(
        'SELECT 1 FROM votes WHERE poll_id = ? AND (email = ? OR student_id = ?) LIMIT 1'
      )
      .get(poll.id, validation.data.email, validation.data.studentId);

    if (existing) {
      return res.status(409).json({
        ok: false,
        code: 'DUPLICATE_VOTE',
        message: 'Email hoặc MSSV này đã được sử dụng trong đợt bình chọn này.',
      });
    }

    return res.json({
      ok: true,
      message: 'Thông tin hợp lệ. Vui lòng chọn nhóm để bình chọn.',
      voter: validation.data,
    });
  });

  // POST /api/votes: gửi phiếu bình chọn
  app.post('/api/votes', voteRateLimiter, (req, res, next) => {
    const validation = validateVotePayload(req.body, config.validation);
    if (!validation.ok) {
      return res.status(400).json({
        ok: false,
        code: 'VALIDATION_ERROR',
        message: validation.message,
        fieldErrors: validation.fieldErrors,
      });
    }

    const nowMs = nowProvider();
    const poll = getLatestPoll(db);
    if (!poll) {
      return res.status(404).json({
        ok: false,
        code: 'POLL_NOT_FOUND',
        message: 'Chưa có đợt bình chọn nào được tạo.',
      });
    }

    try {
      const receipt = castVote(
        db,
        {
          pollId: poll.id,
          groupId: validation.data.groupId,
          fullName: validation.data.fullName,
          email: validation.data.email,
          studentId: validation.data.studentId,
        },
        nowMs
      );

      return res.status(201).json({
        ok: true,
        message: 'Đã ghi nhận phiếu bình chọn của bạn thành công.',
        receipt: {
          pollId: receipt.pollId,
          groupId: receipt.groupId,
          groupName: receipt.groupName,
          projectTitle: receipt.projectTitle,
          votedAt: receipt.votedAt,
        },
      });
    } catch (err) {
      if (err && err.code && err.status) {
        return res.status(err.status).json({
          ok: false,
          code: err.code,
          message: err.message,
        });
      }
      return next(err);
    }
  });

  // Route quản trị cục bộ (chỉ cho phép truy cập trực tiếp từ localhost trên máy chủ)
  app.use('/api/admin', createAdminRouter({ db, config, nowProvider }));

  // Trả 404 cho các endpoint /api/* không tồn tại
  app.use('/api', (req, res) => {
    res.status(404).json({
      ok: false,
      code: 'NOT_FOUND',
      message: 'API không tồn tại.',
    });
  });

  // Bảo vệ trang /admin và tài nguyên admin chỉ cho phép từ localhost trực tiếp
  app.get('/admin', requireDirectLocalhost, (req, res) => {
    res.sendFile(path.join(config.paths.publicDir, 'admin.html'));
  });
  app.use(['/admin.html', '/admin.js'], requireDirectLocalhost);

  // Chỉ phục vụ các file tĩnh trong thư mục public/ (không lộ data/, exports/, backups/, src/)
  app.use(
    express.static(config.paths.publicDir, {
      dotfiles: 'ignore',
      index: ['index.html'],
    })
  );

  // Middleware xử lý lỗi (không log request body chứa dữ liệu cá nhân)
  app.use((err, req, res, _next) => {
    if (err && err.type === 'entity.too.large') {
      return res.status(413).json({
        ok: false,
        code: 'PAYLOAD_TOO_LARGE',
        message: 'Dữ liệu gửi lên vượt quá giới hạn cho phép.',
      });
    }
    if (err && err.type === 'entity.parse.failed') {
      return res.status(400).json({
        ok: false,
        code: 'INVALID_JSON',
        message: 'Định dạng dữ liệu JSON không hợp lệ.',
      });
    }

    console.error(`[ERROR] ${req.method} ${req.path}: ${err ? err.message : 'Unknown error'}`);
    return res.status(500).json({
      ok: false,
      code: 'INTERNAL_ERROR',
      message: 'Có lỗi hệ thống xảy ra. Vui lòng thử lại sau.',
    });
  });

  return app;
}

module.exports = {
  createApp,
};
