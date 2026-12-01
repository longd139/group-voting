'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parsePort } = require('./configValidation');

const ROOT_DIR = path.resolve(__dirname, '..');

/**
 * Đọc file .env cục bộ (nếu có) mà không cần cài thêm thư viện ngoài.
 * Không ghi đè biến môi trường đã được truyền từ shell.
 */
function loadDotEnvIfExists(envPath) {
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

loadDotEnvIfExists(path.join(ROOT_DIR, '.env'));

/**
 * Cấu hình tập trung cho toàn bộ ứng dụng.
 * Người tổ chức chỉ cần chỉnh sửa file này khi muốn đổi cổng, tên đợt mẫu,
 * quy tắc MSSV hoặc giới hạn tần suất gửi phiếu.
 */
const config = {
  server: {
    // Mặc định chỉ lắng nghe trên loopback để dùng cùng cloudflared Quick Tunnel
    host: process.env.HOST || '127.0.0.1',
    port: parsePort(process.env.PORT),
    // Giới hạn kích thước JSON body (16 KB)
    bodyLimit: '16kb',
    // Chỉ tin header proxy từ loopback (cloudflared chạy trên cùng máy)
    trustProxy: 'loopback',
    // Chỉ đọc CF-Connecting-IP khi kết nối đến từ loopback
    trustCloudflareHeaderOnLoopback: true,
  },

  paths: {
    rootDir: ROOT_DIR,
    publicDir: path.join(ROOT_DIR, 'public'),
    dataDir: path.join(ROOT_DIR, 'data'),
    dbFile: process.env.VOTING_DB_PATH || path.join(ROOT_DIR, 'data', 'voting.db'),
    exportsDir: path.join(ROOT_DIR, 'exports'),
    backupsDir: path.join(ROOT_DIR, 'backups'),
  },

  timezone: 'Asia/Ho_Chi_Minh',

  validation: {
    fullNameMinLength: 2,
    fullNameMaxLength: 100,
    emailMaxLength: 254,
    // Để mảng rỗng nếu không giới hạn đuôi email. Ví dụ: ['fpt.edu.vn', 'gmail.com']
    allowedEmailDomains: [],
    // Mặc định MSSV gồm 4-30 ký tự chữ/số (sau khi trim và chuyển chữ hoa)
    studentIdRegex: /^[A-Z0-9]{4,30}$/,
    studentIdHint: 'MSSV gồm 4–30 ký tự chữ cái không dấu hoặc chữ số (ví dụ: SE180123, 001234).',
  },

  rateLimit: {
    // Giới hạn gửi phiếu theo IP: mặc định 10 request / 1 phút
    windowMs: 60 * 1000,
    maxRequests: 10,
  },

  // Nguồn Google Sheet công khai (chế độ "Ai có đường liên kết đều xem được") để đồng bộ tên nhóm qua CLI
  googleSheet: {
    url: 'https://docs.google.com/spreadsheets/d/10jBJAt68jSR1cXLyDQuTV93GTu0tZ_9CfXqbzLTCAVg/edit?gid=0#gid=0',
    columnName: 'Tên nhóm',
  },

  admin: {
    // Mật khẩu trang /admin lấy từ biến môi trường ADMIN_PASSWORD (hoặc file .env), không hardcode
    get password() {
      return process.env.ADMIN_PASSWORD || '';
    },
    sessionTtlMs: 4 * 60 * 60 * 1000,
    loginRateLimitWindowMs: 60 * 1000,
    loginRateLimitMaxRequests: 5,
  },

  // Thông tin đợt mẫu được tạo tự động khi khởi tạo database lần đầu
  defaultPoll: {
    title: 'Bình chọn Nhóm Đồ án Xuất sắc - Học kỳ Fall 2026',
    rules: [
      'Mỗi sinh viên chỉ được bình chọn 1 lần cho 1 nhóm duy nhất.',
      'Mỗi MSSV và mỗi email chỉ được sử dụng cho một phiếu trong đợt bình chọn này.',
      'Phiếu đã gửi không thể chỉnh sửa hoặc xóa.',
      'Kết quả tổng hợp sẽ được công bố ngay sau khi đóng bình chọn.',
    ].join('\n'),
    // Mặc định đóng khi mới seed; người tổ chức mở bằng lệnh: npm run poll:open
    manualClosed: true,
    // Có thể đặt sẵn lịch mở/đóng (ISO-8601 có múi giờ +07:00) hoặc để null
    opensAt: null,
    closesAt: null,
  },
};

module.exports = config;
