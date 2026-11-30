'use strict';

const config = require('./config');
const { openDatabase, seedIfEmpty } = require('./db');
const {
  formatVietnamDateTime,
  listPollsAndGroups,
  createPoll,
  addGroup,
  updateGroup,
  setPollManualClosed,
  exportVotesCsv,
  backupDatabase,
  getResultsSummary,
} = require('./adminService');
const { syncGroupsFromSheet } = require('./sheetSync');

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        args[key] = next;
        i += 1;
      } else {
        args[key] = true;
      }
    } else {
      args._.push(token);
    }
  }
  return args;
}

function printHelp() {
  console.log(`
Công cụ quản lý bình chọn nội bộ (chỉ chạy trên terminal máy chủ, không có HTTP endpoint)

Các lệnh:
  npm run poll:list
      Xem danh sách đợt bình chọn và các nhóm.

  npm run poll:create -- --title "Tên đợt" [--rules "Thể lệ"] [--opens "YYYY-MM-DD HH:mm"] [--closes "YYYY-MM-DD HH:mm"] [--open-now]
      Tạo đợt bình chọn mới (mặc định đóng).

  npm run poll:add-group -- --name "Nhóm X" --project "Tên đề tài" [--desc "Mô tả"] [--order 1] [--poll 1]
      Thêm nhóm trước khi mở bình chọn.

  npm run poll:update-group -- --id 1 [--name "..."] [--project "..."] [--desc "..."] [--order 1]
      Sửa thông tin nhóm trước khi mở bình chọn.

  npm run poll:open [-- --poll 1]
      Mở bình chọn thủ công.

  npm run poll:close [-- --poll 1]
      Đóng bình chọn thủ công.

  npm run poll:results [-- --poll 1]
      Xem tổng số phiếu từng nhóm trên terminal.

  npm run poll:export [-- --poll 1]
      Xuất chi tiết phiếu ra file CSV (UTF-8 BOM) trong thư mục exports/.

  npm run poll:backup
      Sao lưu database SQLite an toàn (WAL backup API) vào thư mục backups/.

  npm run poll:sync-sheet [-- --url "https://docs.google.com/spreadsheets/..." --poll 1]
      Tự động lấy cột "Tên nhóm" (unique) từ Google Sheet và cập nhật vào đợt bình chọn.
`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const command = args._[0] || 'help';

  if (command === 'help' || command === '--help' || command === '-h') {
    printHelp();
    return;
  }

  const db = openDatabase(config.paths.dbFile);
  seedIfEmpty(db, config.defaultPoll);

  try {
    switch (command) {
      case 'list': {
        const polls = listPollsAndGroups(db);
        if (polls.length === 0) {
          console.log('Chưa có đợt bình chọn nào.');
          break;
        }
        for (const p of polls) {
          console.log(`\n[Đợt #${p.id}] ${p.title}`);
          console.log(
            `  Trạng thái: ${p.status} (manual_closed=${p.manual_closed}) | Mở: ${formatVietnamDateTime(p.opens_at) || 'Không giới hạn'} | Đóng: ${formatVietnamDateTime(p.closes_at) || 'Không giới hạn'}`
          );
          if (p.groups.length === 0) {
            console.log('  (Chưa có nhóm nào)');
          } else {
            for (const g of p.groups) {
              console.log(`  - [ID=${g.id}] (Thứ tự ${g.display_order}) ${g.name}: ${g.project_title}`);
            }
          }
        }
        break;
      }

      case 'create-poll': {
        const poll = createPoll(db, {
          title: args.title,
          rules: args.rules || '',
          opensAt: args.opens,
          closesAt: args.closes,
          openNow: Boolean(args['open-now']),
        });
        console.log(`Đã tạo đợt bình chọn mới ID=${poll.id}: "${poll.title}" (manual_closed=${poll.manual_closed}).`);
        break;
      }

      case 'add-group': {
        const group = addGroup(db, {
          pollId: args.poll ? Number.parseInt(args.poll, 10) : undefined,
          name: args.name,
          projectTitle: args.project,
          description: args.desc || '',
          displayOrder: args.order,
        });
        console.log(`Đã thêm nhóm ID=${group.id} vào đợt #${group.poll_id}: ${group.name}.`);
        break;
      }

      case 'update-group': {
        const group = updateGroup(db, {
          groupId: args.id,
          name: args.name,
          projectTitle: args.project,
          description: args.desc,
          displayOrder: args.order,
        });
        console.log(`Đã cập nhật nhóm ID=${group.id}: ${group.name} (${group.project_title}).`);
        break;
      }

      case 'open': {
        const res = setPollManualClosed(db, {
          pollId: args.poll ? Number.parseInt(args.poll, 10) : undefined,
          closed: false,
        });
        console.log(`Đã mở bình chọn cho đợt #${res.poll.id} ("${res.poll.title}"). Trạng thái hiện tại: ${res.status}`);
        break;
      }

      case 'close': {
        const res = setPollManualClosed(db, {
          pollId: args.poll ? Number.parseInt(args.poll, 10) : undefined,
          closed: true,
        });
        console.log(`Đã đóng bình chọn cho đợt #${res.poll.id} ("${res.poll.title}"). Trạng thái hiện tại: ${res.status}`);
        break;
      }

      case 'results': {
        const { poll, status, results } = getResultsSummary(
          db,
          args.poll ? Number.parseInt(args.poll, 10) : undefined
        );
        console.log(`\nKết quả đợt #${poll.id}: ${poll.title} (Trạng thái: ${status})`);
        console.log(`Tổng số phiếu: ${results.totalVotes}`);
        for (const g of results.groups) {
          const rankLabel = g.rank ? `#${g.rank}` : '-';
          console.log(`  ${rankLabel} | ${g.name}: ${g.votes} phiếu (${g.percentage}%)`);
        }
        break;
      }

      case 'export': {
        const out = exportVotesCsv(
          db,
          config.paths.exportsDir,
          args.poll ? Number.parseInt(args.poll, 10) : undefined
        );
        console.log(`Đã xuất ${out.rowCount} phiếu của đợt #${out.pollId} ra file:\n  ${out.filePath}`);
        break;
      }

      case 'backup': {
        const out = await backupDatabase(db, config.paths.backupsDir);
        console.log(`Đã sao lưu database SQLite an toàn tại:\n  ${out.filePath}`);
        break;
      }

      case 'sync-sheet': {
        const sheetUrl = args.url || (config.googleSheet && config.googleSheet.url);
        const columnName = args.column || (config.googleSheet && config.googleSheet.columnName) || 'Tên nhóm';
        const out = await syncGroupsFromSheet(db, {
          sheetUrl,
          pollId: args.poll ? Number.parseInt(args.poll, 10) : undefined,
          columnName,
        });
        console.log(
          `Đã đồng bộ từ Google Sheet (${out.mode === 'replaced' ? 'cập nhật toàn bộ' : 'bổ sung nhóm mới'}) cho đợt #${out.pollId}:`
        );
        console.log(`  Tổng nhóm hiện có: ${out.totalGroups} | Thêm mới: ${out.added}`);
        console.log(`  Danh sách nhóm: ${out.names.join(', ')}`);
        break;
      }

      default:
        console.error(`Lệnh không hợp lệ: "${command}"`);
        printHelp();
        process.exitCode = 1;
    }
  } finally {
    db.close();
  }
}

main().catch((err) => {
  console.error(`Lỗi CLI: ${err.message}`);
  process.exit(1);
});
