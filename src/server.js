'use strict';

const config = require('./config');
const { openDatabase, seedIfEmpty } = require('./db');
const { createApp } = require('./app');

function startServer() {
  const db = openDatabase(config.paths.dbFile);
  const seeded = seedIfEmpty(db, config.defaultPoll);

  const app = createApp({ db, config });
  const server = app.listen(config.server.port, config.server.host, () => {
    const addr = server.address();
    console.log('====================================================');
    console.log(`Website bình chọn nhóm đang chạy tại: http://${addr.address}:${addr.port}`);
    console.log(`Database SQLite: ${config.paths.dbFile}`);
    if (seeded) {
      console.log('Đã khởi tạo đợt bình chọn mẫu và các nhóm mẫu (trạng thái mặc định: ĐÃ ĐÓNG).');
      console.log('Mở bình chọn bằng lệnh: npm run poll:open');
    }
    console.log('Chia sẻ qua Cloudflare Quick Tunnel (terminal khác):');
    console.log(`  cloudflared tunnel --url http://${addr.address}:${addr.port}`);
    console.log('====================================================');
  });

  server.on('error', (err) => {
    console.error(err.code === 'EADDRINUSE'
      ? 'Cổng đang được sử dụng. Dừng máy chủ cũ hoặc cấu hình PORT khác.'
      : 'Không thể khởi động máy chủ: ' + err.message);
    if (db.open) db.close();
    process.exitCode = 1;
  });

  const shutdown = () => {
    server.close(() => {
      db.close();
      process.exit(0);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  return { server, db };
}

if (require.main === module) {
  try { startServer(); } catch (err) {
    console.error('Không thể mở máy chủ/database. Kiểm tra cấu hình và quyền ghi thư mục data. ' + err.message);
    process.exitCode = 1;
  }
}

module.exports = { startServer };
