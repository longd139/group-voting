'use strict';

const net = require('node:net');

function isLoopbackAddress(addr) {
  if (!addr) return false;
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

/**
 * Lấy IP client an toàn cho Cloudflare Quick Tunnel:
 * chỉ tin header CF-Connecting-IP khi kết nối TCP trực tiếp đến từ loopback (cloudflared).
 */
function getClientIp(req, serverConfig) {
  const remoteAddr = req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : '';
  if (
    serverConfig &&
    serverConfig.trustCloudflareHeaderOnLoopback &&
    isLoopbackAddress(remoteAddr)
  ) {
    const cfIp = req.headers['cf-connecting-ip'];
    if (typeof cfIp === 'string') {
      const candidate = cfIp.trim();
      if (net.isIP(candidate) !== 0) {
        return candidate;
      }
    }
  }
  return req.ip || remoteAddr || 'unknown';
}

/**
 * Rate limiter đơn giản theo sliding/fixed window trong bộ nhớ theo IP.
 */
function createRateLimiter({ windowMs, maxRequests, keyGenerator, nowProvider = Date.now }) {
  const buckets = new Map();

  const cleanupTimer = setInterval(() => {
    const now = nowProvider();
    for (const [key, entry] of buckets.entries()) {
      if (entry.resetAt <= now) {
        buckets.delete(key);
      }
    }
  }, Math.max(windowMs, 30_000));
  if (typeof cleanupTimer.unref === 'function') {
    cleanupTimer.unref();
  }

  return function rateLimitMiddleware(req, res, next) {
    const now = nowProvider();
    const key = keyGenerator(req);
    let entry = buckets.get(key);

    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      buckets.set(key, entry);
    }

    entry.count += 1;

    const remaining = Math.max(0, maxRequests - entry.count);
    const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
    res.setHeader('X-RateLimit-Limit', String(maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(remaining));

    if (entry.count > maxRequests) {
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({
        ok: false,
        code: 'RATE_LIMITED',
        message: `Bạn đã gửi quá nhiều yêu cầu. Vui lòng thử lại sau ${retryAfterSec} giây.`,
      });
    }

    return next();
  };
}

module.exports = {
  getClientIp,
  createRateLimiter,
};
