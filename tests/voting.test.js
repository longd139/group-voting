'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const baseConfig = require('../src/config');
const { openDatabase, seedIfEmpty, getLatestPoll, getGroupsForPoll } = require('../src/db');
const { createApp } = require('../src/app');
const {
  createPoll,
  addGroup,
  setPollManualClosed,
  exportVotesCsv,
  backupDatabase,
} = require('../src/adminService');
const { extractUniqueGroupNamesFromCsv, buildGoogleSheetCsvUrl } = require('../src/sheetSync');

async function createTestEnv(overrides = {}) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'group-voting-test-'));
  const dbPath = path.join(tempDir, 'data', 'voting.db');
  const exportsDir = path.join(tempDir, 'exports');
  const backupsDir = path.join(tempDir, 'backups');

  const config = {
    ...baseConfig,
    paths: {
      ...baseConfig.paths,
      dbFile: dbPath,
      exportsDir,
      backupsDir,
    },
    rateLimit: {
      windowMs: overrides.windowMs || 60_000,
      maxRequests: overrides.maxRequests || 50,
    },
    admin: {
      ...baseConfig.admin,
      password: overrides.adminPassword !== undefined ? overrides.adminPassword : '',
    },
  };

  let fakeNowMs = overrides.initialNowMs || Date.parse('2026-11-30T03:00:00.000Z');
  let db = openDatabase(dbPath);
  seedIfEmpty(db, config.defaultPoll);

  const app = createApp({
    db,
    config,
    nowProvider: () => fakeNowMs,
  });

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    tempDir,
    dbPath,
    exportsDir,
    backupsDir,
    get db() {
      return db;
    },
    config,
    baseUrl,
    setNow(isoOrMs) {
      fakeNowMs = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs);
    },
    reopenDb() {
      if (db && db.open) db.close();
      db = openDatabase(dbPath);
      return db;
    },
    async close() {
      await new Promise((resolve) => server.close(resolve));
      if (db && db.open) db.close();
      fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

async function postJson(url, body, headers = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

test('1. Seed mặc định đóng, mở bình chọn, gửi phiếu hợp lệ và chuẩn hóa dữ liệu', async () => {
  const env = await createTestEnv();
  try {
    // Mặc định đợt mẫu đóng và có 5 nhóm, 0 phiếu
    let pollRes = await fetch(`${env.baseUrl}/api/poll`);
    let pollJson = await pollRes.json();
    assert.equal(pollRes.status, 200);
    assert.equal(pollJson.poll.status, 'closed');
    assert.equal(pollJson.groups.length, 5);
    assert.equal(pollJson.results.totalVotes, 0);

    // Mở bình chọn
    setPollManualClosed(env.db, { closed: false });
    pollRes = await fetch(`${env.baseUrl}/api/poll`);
    pollJson = await pollRes.json();
    assert.equal(pollJson.poll.status, 'open');
    // Chưa đóng bình chọn -> không trả kết quả
    assert.equal(pollJson.results, null);

    const targetGroupId = pollJson.groups[0].id;
    const voteRes = await postJson(`${env.baseUrl}/api/votes`, {
      fullName: '  Nguyễn   Thị   Ánh   Ngọc  ',
      email: '  Ngoc.Nguyen+voting@FPT.EDU.VN ',
      studentId: ' 001234se ',
      groupId: targetGroupId,
    });

    assert.equal(voteRes.status, 201);
    assert.equal(voteRes.data.ok, true);
    assert.equal(voteRes.data.receipt.groupId, targetGroupId);

    const saved = env.db.prepare('SELECT * FROM votes').get();
    assert.equal(saved.full_name, 'Nguyễn Thị Ánh Ngọc');
    assert.equal(saved.email, 'ngoc.nguyen+voting@fpt.edu.vn');
    assert.equal(saved.student_id, '001234SE');
  } finally {
    await env.close();
  }
});

test('2. Từ chối thiếu trường, sai định dạng, hoặc trường không hợp lệ', async () => {
  const env = await createTestEnv();
  try {
    setPollManualClosed(env.db, { closed: false });
    const groupId = getGroupsForPoll(env.db, getLatestPoll(env.db).id)[0].id;

    // Thiếu họ tên
    const r1 = await postJson(`${env.baseUrl}/api/votes`, {
      fullName: '   ',
      email: 'a@example.com',
      studentId: 'SE180001',
      groupId,
    });
    assert.equal(r1.status, 400);
    assert.equal(r1.data.code, 'VALIDATION_ERROR');

    // Sai email
    const r2 = await postJson(`${env.baseUrl}/api/votes`, {
      fullName: 'Trần Văn B',
      email: 'khong-phai-email',
      studentId: 'SE180001',
      groupId,
    });
    assert.equal(r2.status, 400);
    assert.equal(r2.data.code, 'VALIDATION_ERROR');

    // Sai MSSV (quá ngắn hoặc chứa ký tự đặc biệt)
    const r3 = await postJson(`${env.baseUrl}/api/votes`, {
      fullName: 'Trần Văn B',
      email: 'b@example.com',
      studentId: 'S1!',
      groupId,
    });
    assert.equal(r3.status, 400);
    assert.equal(r3.data.code, 'VALIDATION_ERROR');

    // Chứa trường lạ
    const r4 = await postJson(`${env.baseUrl}/api/votes`, {
      fullName: 'Trần Văn B',
      email: 'b@example.com',
      studentId: 'SE180001',
      groupId,
      isAdmin: true,
    });
    assert.equal(r4.status, 400);
    assert.equal(r4.data.code, 'VALIDATION_ERROR');
  } finally {
    await env.close();
  }
});

test('3. Chống trùng email và MSSV sau khi chuẩn hóa, thông báo chung không lộ dữ liệu', async () => {
  const env = await createTestEnv();
  try {
    setPollManualClosed(env.db, { closed: false });
    const groups = getGroupsForPoll(env.db, getLatestPoll(env.db).id);

    const first = await postJson(`${env.baseUrl}/api/votes`, {
      fullName: 'Lê Minh Quân',
      email: 'Quan.Le@example.com',
      studentId: '009988ab',
      groupId: groups[0].id,
    });
    assert.equal(first.status, 201);

    // Trùng email khác hoa/thường + khoảng trắng
    const dupEmail = await postJson(`${env.baseUrl}/api/votes`, {
      fullName: 'Người Khác',
      email: '  quan.le@EXAMPLE.com ',
      studentId: 'SE999999',
      groupId: groups[1].id,
    });
    assert.equal(dupEmail.status, 409);
    assert.equal(dupEmail.data.code, 'DUPLICATE_VOTE');
    assert.match(dupEmail.data.message, /Email hoặc MSSV này đã được sử dụng/);
    assert.equal(dupEmail.data.message.includes('Lê Minh Quân'), false);

    // Trùng MSSV khác hoa/thường + khoảng trắng
    const dupStudentId = await postJson(`${env.baseUrl}/api/votes`, {
      fullName: 'Người Khác 2',
      email: 'other@example.com',
      studentId: ' 009988AB ',
      groupId: groups[1].id,
    });
    assert.equal(dupStudentId.status, 409);
    assert.equal(dupStudentId.data.code, 'DUPLICATE_VOTE');

    const count = env.db.prepare('SELECT COUNT(*) AS cnt FROM votes').get().cnt;
    assert.equal(count, 1);
  } finally {
    await env.close();
  }
});

test('4. Hai request đồng thời cùng thông tin chỉ ghi đúng một phiếu', async () => {
  const env = await createTestEnv();
  try {
    setPollManualClosed(env.db, { closed: false });
    const groupId = getGroupsForPoll(env.db, getLatestPoll(env.db).id)[0].id;

    const payload = {
      fullName: 'Phạm Hoàng Nam',
      email: 'nam.pham@example.com',
      studentId: 'SE170111',
      groupId,
    };

    const [resA, resB] = await Promise.all([
      postJson(`${env.baseUrl}/api/votes`, payload),
      postJson(`${env.baseUrl}/api/votes`, payload),
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [201, 409]);

    const count = env.db.prepare('SELECT COUNT(*) AS cnt FROM votes').get().cnt;
    assert.equal(count, 1);
  } finally {
    await env.close();
  }
});

test('5. Từ chối nhóm không tồn tại hoặc thuộc đợt khác', async () => {
  const env = await createTestEnv();
  try {
    const oldPoll = getLatestPoll(env.db);
    const oldGroup = getGroupsForPoll(env.db, oldPoll.id)[0];

    // Tạo đợt mới (đóng để thêm nhóm), thêm nhóm, rồi mở đợt mới
    const newPoll = createPoll(env.db, { title: 'Đợt 2', openNow: false });
    addGroup(env.db, { pollId: newPoll.id, name: 'Nhóm Đợt 2', projectTitle: 'Đề tài 2' });
    setPollManualClosed(env.db, { pollId: newPoll.id, closed: false });

    // Gửi groupId không tồn tại
    const nonExistent = await postJson(`${env.baseUrl}/api/votes`, {
      fullName: 'Vũ Thu Hà',
      email: 'ha.vu@example.com',
      studentId: 'SE180555',
      groupId: 999999,
    });
    assert.equal(nonExistent.status, 400);
    assert.equal(nonExistent.data.code, 'INVALID_GROUP');

    // Gửi groupId thuộc đợt cũ
    const wrongPollGroup = await postJson(`${env.baseUrl}/api/votes`, {
      fullName: 'Vũ Thu Hà',
      email: 'ha.vu@example.com',
      studentId: 'SE180555',
      groupId: oldGroup.id,
    });
    assert.equal(wrongPollGroup.status, 400);
    assert.equal(wrongPollGroup.data.code, 'INVALID_GROUP');
  } finally {
    await env.close();
  }
});

test('6. Kiểm tra thời gian mở/đóng ở backend và đồng hạng khi đóng', async () => {
  const env = await createTestEnv({ initialNowMs: Date.parse('2026-11-30T08:00:00+07:00') });
  try {
    const poll = createPoll(env.db, {
      title: 'Đợt có lịch',
      opensAt: '2026-11-30 09:00',
      closesAt: '2026-11-30 10:00',
      openNow: true,
    });
    const g1 = addGroup(env.db, { pollId: poll.id, name: 'Nhóm A', projectTitle: 'Đề tài A' });
    const g2 = addGroup(env.db, { pollId: poll.id, name: 'Nhóm B', projectTitle: 'Đề tài B' });

    // Lúc 08:00 -> chưa mở
    let pollJson = await (await fetch(`${env.baseUrl}/api/poll`)).json();
    assert.equal(pollJson.poll.status, 'upcoming');
    assert.equal(pollJson.results, null);

    const earlyVote = await postJson(`${env.baseUrl}/api/votes`, {
      fullName: 'Nguyễn A',
      email: 'a@example.com',
      studentId: 'SE180001',
      groupId: g1.id,
    });
    assert.equal(earlyVote.status, 403);
    assert.equal(earlyVote.data.code, 'POLL_NOT_OPEN');

    // Lúc 09:15 -> đang mở
    env.setNow('2026-11-30T09:15:00+07:00');
    const v1 = await postJson(`${env.baseUrl}/api/votes`, {
      fullName: 'Nguyễn A',
      email: 'a@example.com',
      studentId: 'SE180001',
      groupId: g1.id,
    });
    const v2 = await postJson(`${env.baseUrl}/api/votes`, {
      fullName: 'Nguyễn B',
      email: 'b@example.com',
      studentId: 'SE180002',
      groupId: g2.id,
    });
    assert.equal(v1.status, 201);
    assert.equal(v2.status, 201);

    // Chưa đóng -> không lộ kết quả
    pollJson = await (await fetch(`${env.baseUrl}/api/poll`)).json();
    assert.equal(pollJson.results, null);

    // Lúc 10:00 -> đã đóng
    env.setNow('2026-11-30T10:00:00+07:00');
    const lateVote = await postJson(`${env.baseUrl}/api/votes`, {
      fullName: 'Nguyễn C',
      email: 'c@example.com',
      studentId: 'SE180003',
      groupId: g1.id,
    });
    assert.equal(lateVote.status, 403);
    assert.equal(lateVote.data.code, 'POLL_CLOSED');

    pollJson = await (await fetch(`${env.baseUrl}/api/poll`)).json();
    assert.equal(pollJson.poll.status, 'closed');
    assert.equal(pollJson.results.totalVotes, 2);
    assert.equal(pollJson.results.isTie, true);
    assert.equal(pollJson.results.winners.length, 2);
  } finally {
    await env.close();
  }
});

test('7. Rate limit theo IP, chặn truy cập file nhạy cảm, giữ dữ liệu khi khởi động lại, export CSV & backup', async () => {
  const env = await createTestEnv({ maxRequests: 2 });
  try {
    setPollManualClosed(env.db, { closed: false });
    const groupId = getGroupsForPoll(env.db, getLatestPoll(env.db).id)[0].id;

    // 2 request đầu với cùng CF-Connecting-IP (qua loopback) -> được phép
    const r1 = await postJson(
      `${env.baseUrl}/api/votes`,
      {
        fullName: '=CMD("calc")',
        email: 'csv1@example.com',
        studentId: 'SE180101',
        groupId,
      },
      { 'CF-Connecting-IP': '203.0.113.10' }
    );
    const r2 = await postJson(
      `${env.baseUrl}/api/votes`,
      {
        fullName: 'Đỗ Hoàng Việt',
        email: 'csv2@example.com',
        studentId: 'SE180102',
        groupId,
      },
      { 'CF-Connecting-IP': '203.0.113.10' }
    );
    assert.equal(r1.status, 201);
    assert.equal(r2.status, 201);

    // Request thứ 3 từ cùng IP -> bị rate limit 429
    const r3 = await postJson(
      `${env.baseUrl}/api/votes`,
      {
        fullName: 'Nguyễn Thứ Ba',
        email: 'csv3@example.com',
        studentId: 'SE180103',
        groupId,
      },
      { 'CF-Connecting-IP': '203.0.113.10' }
    );
    assert.equal(r3.status, 429);
    assert.equal(r3.data.code, 'RATE_LIMITED');

    // IP khác vẫn gửi được bình thường (không khóa chung Wi-Fi)
    const rOtherIp = await postJson(
      `${env.baseUrl}/api/votes`,
      {
        fullName: 'Nguyễn Khác IP',
        email: 'csv4@example.com',
        studentId: 'SE180104',
        groupId,
      },
      { 'CF-Connecting-IP': '203.0.113.11' }
    );
    assert.equal(rOtherIp.status, 201);

    // Không truy cập được file nhạy cảm hay endpoint quản lý công khai qua web
    for (const forbiddenPath of [
      '/data/voting.db',
      '/src/config.js',
      '/package.json',
      '/api/export',
      '/api/backup',
      '/exports',
      '/backups',
    ]) {
      const res = await fetch(`${env.baseUrl}${forbiddenPath}`);
      assert.equal(res.status, 404, `Đáng lẽ phải 404 cho ${forbiddenPath}`);
    }

    // Export CSV (kiểm tra UTF-8 BOM và chống formula injection)
    const csvResult = exportVotesCsv(env.db, env.exportsDir);
    assert.equal(csvResult.rowCount, 3);
    const csvBuffer = fs.readFileSync(csvResult.filePath);
    assert.equal(csvBuffer[0], 0xef);
    assert.equal(csvBuffer[1], 0xbb);
    assert.equal(csvBuffer[2], 0xbf);
    const csvText = csvBuffer.toString('utf8');
    assert.match(csvText, /'=CMD/);
    assert.match(csvText, /Đỗ Hoàng Việt/);

    // Backup SQLite
    const backupRes = await backupDatabase(env.db, env.backupsDir);
    assert.equal(fs.existsSync(backupRes.filePath), true);
    const backupDb = openDatabase(backupRes.filePath);
    const backupVoteCount = backupDb.prepare('SELECT COUNT(*) AS cnt FROM votes').get().cnt;
    assert.equal(backupVoteCount, 3);
    backupDb.close();

    // Khởi động lại DB: giữ nguyên dữ liệu và seedIfEmpty không nhân đôi
    const reopenedDb = env.reopenDb();
    const seededAgain = seedIfEmpty(reopenedDb, env.config.defaultPoll);
    assert.equal(seededAgain, false);
    assert.equal(reopenedDb.prepare('SELECT COUNT(*) AS cnt FROM polls').get().cnt, 1);
    assert.equal(reopenedDb.prepare('SELECT COUNT(*) AS cnt FROM votes').get().cnt, 3);
  } finally {
    await env.close();
  }
});

test('8. Tên nhóm là unique trong cùng đợt và trích xuất cột Tên nhóm từ CSV Google Sheet', async () => {
  const env = await createTestEnv();
  try {
    const poll = getLatestPoll(env.db);

    // Không cho phép thêm nhóm trùng tên (không phân biệt hoa/thường)
    assert.throws(() => {
      addGroup(env.db, {
        pollId: poll.id,
        name: 'anti-antigravity',
        projectTitle: 'Trùng tên',
      });
    });

    // Kiểm tra chuyển đổi URL Google Sheet
    const csvUrl = buildGoogleSheetCsvUrl(
      'https://docs.google.com/spreadsheets/d/10jBJAt68jSR1cXLyDQuTV93GTu0tZ_9CfXqbzLTCAVg/edit?gid=0#gid=0'
    );
    assert.equal(
      csvUrl,
      'https://docs.google.com/spreadsheets/d/10jBJAt68jSR1cXLyDQuTV93GTu0tZ_9CfXqbzLTCAVg/export?format=csv&gid=0'
    );

    // Kiểm tra trích xuất cột "Tên nhóm" unique từ CSV có dòng lặp, ô trống, khác hoa thường
    const sampleCsv = [
      ',BẢNG ĐĂNG KÝ NHÓM,,,',
      ',Khối nhóm,STT,Tên nhóm,Họ và tên',
      ',Nhóm 1,1,Anti-Antigravity,Nguyễn A',
      ',,2,  anti-antigravity  ,Trần B',
      ',Nhóm 2,1,VETERAN,Lê C',
      ',Nhóm 3,1,,Phạm D',
      ',Nhóm 4,1,TopDev,Hoàng E',
    ].join('\n');

    const extracted = extractUniqueGroupNamesFromCsv(sampleCsv, 'Tên nhóm');
    assert.deepEqual(extracted, ['Anti-Antigravity', 'VETERAN', 'TopDev']);
  } finally {
    await env.close();
  }
});

test('9. Trang /admin chỉ cho phép từ localhost trực tiếp, yêu cầu mật khẩu và hoạt động đúng', async () => {
  const env = await createTestEnv({ adminPassword: 'test-admin-pass-123' });
  try {
    // 1. Giả lập đi qua Cloudflare Tunnel (có CF-Connecting-IP) -> phải bị chặn 403
    for (const pathItem of ['/admin', '/admin.html', '/api/admin/session', '/api/admin/overview']) {
      const blocked = await fetch(`${env.baseUrl}${pathItem}`, {
        headers: { 'CF-Connecting-IP': '203.0.113.50' },
      });
      assert.equal(blocked.status, 403, `Đáng lẽ phải chặn 403 cho ${pathItem}`);
    }

    // 2. Chưa đăng nhập -> overview trả 401
    const unauthOverview = await fetch(`${env.baseUrl}/api/admin/overview`);
    assert.equal(unauthOverview.status, 401);

    // 3. Sai mật khẩu -> 401
    const wrongLogin = await postJson(`${env.baseUrl}/api/admin/login`, {
      password: 'sai-mat-khau',
    });
    assert.equal(wrongLogin.status, 401);

    // 4. Đúng mật khẩu -> 200 + Set-Cookie
    const okLoginRes = await fetch(`${env.baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'test-admin-pass-123' }),
    });
    assert.equal(okLoginRes.status, 200);
    const rawCookie = okLoginRes.headers.get('set-cookie');
    assert.ok(rawCookie && rawCookie.includes('voting_admin_session='));
    const cookieHeader = rawCookie.split(';')[0];

    // 5. Mở bình chọn qua admin API, bỏ 1 phiếu, xem overview ngay khi đang mở
    const openRes = await fetch(`${env.baseUrl}/api/admin/poll/open`, {
      method: 'POST',
      headers: { Cookie: cookieHeader },
    });
    assert.equal(openRes.status, 200);

    const groupId = getGroupsForPoll(env.db, getLatestPoll(env.db).id)[0].id;
    const voteRes = await postJson(`${env.baseUrl}/api/votes`, {
      fullName: 'Trần Minh Anh',
      email: 'anh.tran@example.com',
      studentId: 'SE180888',
      groupId,
    });
    assert.equal(voteRes.status, 201);

    const overviewRes = await fetch(`${env.baseUrl}/api/admin/overview`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(overviewRes.status, 200);
    const overviewJson = await overviewRes.json();
    assert.equal(overviewJson.poll.status, 'open');
    assert.equal(overviewJson.results.totalVotes, 1);
    assert.equal(overviewJson.votes.length, 1);
    assert.equal(overviewJson.votes[0].fullName, 'Trần Minh Anh');

    // 6. Tải CSV qua admin API
    const exportRes = await fetch(`${env.baseUrl}/api/admin/export`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(exportRes.status, 200);
    const csvText = await exportRes.text();
    assert.match(csvText, /Trần Minh Anh/);

    // 7. Đóng bình chọn qua admin API
    const closeRes = await fetch(`${env.baseUrl}/api/admin/poll/close`, {
      method: 'POST',
      headers: { Cookie: cookieHeader },
    });
    assert.equal(closeRes.status, 200);
    assert.equal((await closeRes.json()).status, 'closed');
  } finally {
    await env.close();
  }
});

test('10. API kiểm tra bước 1 (/api/votes/check) từ chối sai định dạng, phát hiện trùng và chặn khi đóng', async () => {
  const env = await createTestEnv();
  try {
    // Đợt đang đóng -> 403 POLL_CLOSED
    const closedCheck = await postJson(`${env.baseUrl}/api/votes/check`, {
      fullName: 'Nguyễn Văn An',
      email: 'an@example.com',
      studentId: 'SE180123',
    });
    assert.equal(closedCheck.status, 403);
    assert.equal(closedCheck.data.code, 'POLL_CLOSED');

    setPollManualClosed(env.db, { closed: false });

    // Sai định dạng -> 400 VALIDATION_ERROR
    const invalidCheck = await postJson(`${env.baseUrl}/api/votes/check`, {
      fullName: 'A',
      email: 'khong-hop-le',
      studentId: 'SE180123',
    });
    assert.equal(invalidCheck.status, 400);
    assert.equal(invalidCheck.data.code, 'VALIDATION_ERROR');

    // Hợp lệ và chưa vote -> 200 OK + thông tin đã chuẩn hóa
    const okCheck = await postJson(`${env.baseUrl}/api/votes/check`, {
      fullName: '  Nguyễn   Văn   An ',
      email: ' AN@Example.COM ',
      studentId: ' se180123 ',
    });
    assert.equal(okCheck.status, 200);
    assert.equal(okCheck.data.ok, true);
    assert.deepEqual(okCheck.data.voter, {
      fullName: 'Nguyễn Văn An',
      email: 'an@example.com',
      studentId: 'SE180123',
    });

    // Tiến hành vote ở bước 2
    const groupId = getGroupsForPoll(env.db, getLatestPoll(env.db).id)[0].id;
    const voteRes = await postJson(`${env.baseUrl}/api/votes`, {
      ...okCheck.data.voter,
      groupId,
    });
    assert.equal(voteRes.status, 201);

    // Kiểm tra lại với email trùng -> 409 DUPLICATE_VOTE
    const dupEmailCheck = await postJson(`${env.baseUrl}/api/votes/check`, {
      fullName: 'Người Khác',
      email: 'an@example.com',
      studentId: 'SE999999',
    });
    assert.equal(dupEmailCheck.status, 409);
    assert.equal(dupEmailCheck.data.code, 'DUPLICATE_VOTE');

    // Kiểm tra lại với MSSV trùng -> 409 DUPLICATE_VOTE
    const dupIdCheck = await postJson(`${env.baseUrl}/api/votes/check`, {
      fullName: 'Người Khác',
      email: 'khac@example.com',
      studentId: 'SE180123',
    });
    assert.equal(dupIdCheck.status, 409);
    assert.equal(dupIdCheck.data.code, 'DUPLICATE_VOTE');
  } finally {
    await env.close();
  }
});

test('11. Malformed admin cookie does not cause a server error', async () => {
  const env = await createTestEnv({ adminPassword: 'test-password' });
  try {
    const res = await fetch(env.baseUrl + '/api/admin/session', {
      headers: { Cookie: 'voting_admin_session=%ZZ' },
    });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).authenticated, false);
  } finally { await env.close(); }
});

test('12. Sheet synchronization replaces empty groups and preserves groups with votes', async (t) => {
  const { syncGroupsFromSheet } = require('../src/sheetSync');
  const { castVote } = require('../src/db');
  const env = await createTestEnv();
  let csv = 'Tên nhóm\nAlpha\nBeta';
  const mockFetch = t.mock.method(globalThis, 'fetch', async (_url, options) => {
    assert.ok(options.signal instanceof AbortSignal);
    return new Response(csv, { headers: { 'content-type': 'text/csv' } });
  });
  try {
    const options = { sheetUrl: 'https://docs.google.com/spreadsheets/d/test/edit' };
    const first = await syncGroupsFromSheet(env.db, options);
    assert.equal(first.mode, 'replaced');
    const poll = getLatestPoll(env.db);
    const original = getGroupsForPoll(env.db, poll.id);
    setPollManualClosed(env.db, { closed: false });
    castVote(env.db, { pollId: poll.id, groupId: original[0].id,
      fullName: 'Test Student', email: 'test@example.com', studentId: 'TEST123' });
    csv = 'Tên nhóm\nAlpha\nGamma';
    const second = await syncGroupsFromSheet(env.db, options);
    assert.equal(second.mode, 'appended');
    assert.equal(second.added, 1);
    assert.deepEqual(getGroupsForPoll(env.db, poll.id).map(g => g.name), ['Alpha', 'Beta', 'Gamma']);
    assert.equal(env.db.prepare('SELECT COUNT(*) AS n FROM votes').get().n, 1);
    csv = 'Wrong header\nAlpha';
    await assert.rejects(syncGroupsFromSheet(env.db, options), /Tên nhóm/);
    assert.equal(getGroupsForPoll(env.db, poll.id).length, 3);
  } finally {
    mockFetch.mock.restore();
    await env.close();
  }
});
test('13. Concurrent load and restored backup preserve all records', async () => {
  const { getPollResults } = require('../src/db');
  const env = await createTestEnv({ maxRequests: 10 });
  let restored;
  try {
    setPollManualClosed(env.db, { closed: false });
    const poll = getLatestPoll(env.db);
    const groups = getGroupsForPoll(env.db, poll.id);
    const started = performance.now();
    const results = await Promise.all(Array.from({ length: 100 }, (_, i) =>
      postJson(env.baseUrl + '/api/votes', {
        fullName: 'Test Student', email: 'load' + i + '@example.com',
        studentId: 'LOAD' + i, groupId: groups[i % groups.length].id,
      }, { 'CF-Connecting-IP': '192.0.2.' + (i + 1) })));
    assert.equal(results.filter(r => r.status === 201).length, 100);
    console.log('100 local concurrent votes: ' + Math.round(performance.now() - started) + 'ms');
    const duplicates = await Promise.all(Array.from({ length: 20 }, (_, i) =>
      postJson(env.baseUrl + '/api/votes', {
        fullName: 'Test Student', email: 'same@example.com',
        studentId: 'SAME123', groupId: groups[0].id,
      }, { 'CF-Connecting-IP': '198.51.100.' + (i + 1) })));
    assert.equal(duplicates.filter(r => r.status === 201).length, 1);
    assert.equal(duplicates.filter(r => r.status === 409).length, 19);
    const backup = await backupDatabase(env.db, env.backupsDir);
    const restoredPath = path.join(env.tempDir, 'restored', 'voting.db');
    fs.mkdirSync(path.dirname(restoredPath));
    fs.copyFileSync(backup.filePath, restoredPath);
    restored = openDatabase(restoredPath);
    for (const table of ['polls', 'groups', 'votes']) {
      assert.deepEqual(restored.prepare('SELECT * FROM ' + table + ' ORDER BY id').all(),
        env.db.prepare('SELECT * FROM ' + table + ' ORDER BY id').all());
    }
    assert.deepEqual(getPollResults(restored, poll.id), getPollResults(env.db, poll.id));
    assert.equal(restored.pragma('integrity_check', { simple: true }), 'ok');
  } finally { if (restored) restored.close(); await env.close(); }
});

test('14. Shared IP retains the configured limit', async () => {
  const env = await createTestEnv({ maxRequests: 10 });
  try {
    setPollManualClosed(env.db, { closed: false });
    const results = await Promise.all(Array.from({ length: 30 }, (_, i) =>
      postJson(env.baseUrl + '/api/votes/check', {
        fullName: 'Test Student', email: 'wifi' + i + '@example.com', studentId: 'WIFI' + i,
      })));
    assert.equal(results.filter(r => r.status === 200).length, 10);
    assert.equal(results.filter(r => r.status === 429).length, 20);
  } finally { await env.close(); }
});

test('15. Expired admin session and preserved CSV formats', async () => {
  const { buildVotesCsv } = require('../src/adminService');
  const env = await createTestEnv({ adminPassword: 'test-password' });
  try {
    const login = await fetch(env.baseUrl + '/api/admin/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'test-password' }),
    });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    env.setNow('2026-11-30T08:00:00Z');
    assert.equal((await fetch(env.baseUrl + '/api/admin/overview', { headers: { Cookie: cookie } })).status, 401);
    const rows = [{ fullName: '=formula', email: 'a@example.com', studentId: 'TEST123',
      groupName: 'Alpha', projectTitle: 'Project', createdAt: '2026-11-30T03:00:00Z' }];
    const cli = buildVotesCsv(rows);
    const web = buildVotesCsv(rows, { includeProject: false });
    assert.ok(cli.startsWith('\uFEFF'));
    assert.ok(cli.includes('Đề tài'));
    assert.ok(!web.includes('Đề tài'));
    assert.ok(cli.includes("'=formula"));
    assert.ok(cli.includes('2026-11-30 10:00:00'));
  } finally { await env.close(); }
});
test('16. Calendar and port validation reject invalid values', () => {
  const { parseDateTimeInput } = require('../src/adminService');
  const { parsePort } = require('../src/configValidation');
  for (const value of ['2026-02-30 09:00', '2025-02-29T09:00:00+07:00', '2026-04-31 09:00', '2026-01-01 24:00']) {
    assert.throws(() => parseDateTimeInput(value));
  }
  assert.equal(parseDateTimeInput('2024-02-29 09:00'), '2024-02-29T02:00:00.000Z');
  assert.equal(parseDateTimeInput('2026-12-02T09:00:00+07:00'), '2026-12-02T02:00:00.000Z');
  assert.equal(parseDateTimeInput(null), null);
  for (const value of ['3000abc', '0', '-1', '65536', '', '3.5']) assert.throws(() => parsePort(value));
  assert.equal(parsePort(), 3000);
  assert.equal(parsePort('65535'), 65535);
});

test('17. Sheet failure categories leave data intact', async (t) => {
  const { syncGroupsFromSheet } = require('../src/sheetSync');
  const env = await createTestEnv();
  const before = env.db.prepare('SELECT * FROM groups').all();
  let mode = 'timeout';
  t.mock.method(globalThis, 'fetch', async () => {
    if (mode === 'timeout') throw new DOMException('timeout', 'TimeoutError');
    if (mode === 'network') throw new TypeError('fetch failed');
    if (mode === 'body') return { text: async () => { throw new DOMException('timeout', 'TimeoutError'); } };
    if (mode === 'permission') return new Response('Forbidden', { status: 403 });
    return new Response('Wrong column\nAlpha', { headers: { 'content-type': 'text/csv' } });
  });
  try {
    for (mode of ['timeout', 'network', 'body', 'permission', 'column']) {
      await assert.rejects(syncGroupsFromSheet(env.db, {
        sheetUrl: 'https://docs.google.com/spreadsheets/d/test/edit',
      }), err => err.code === 'SHEET_SYNC_ERROR' && err.status >= 400);
      assert.deepEqual(env.db.prepare('SELECT * FROM groups').all(), before);
    }
  } finally { await env.close(); }
});

test('18. Admin API exposes actionable Sheet error', async (t) => {
  const env = await createTestEnv({ adminPassword: 'test-password' });
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, options) => {
    if (String(url).startsWith('https://docs.google.com/')) {
      return Promise.resolve(new Response('Wrong column\nAlpha', { headers: { 'content-type': 'text/csv' } }));
    }
    return realFetch(url, options);
  });
  try {
    const login = await fetch(env.baseUrl + '/api/admin/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'test-password' }),
    });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const res = await fetch(env.baseUrl + '/api/admin/poll/sync-sheet', {
      method: 'POST', headers: { Cookie: cookie },
    });
    assert.equal(res.status, 422);
    const data = await res.json();
    assert.equal(data.code, 'SHEET_SYNC_ERROR');
    assert.match(data.message, /Tên nhóm/);
  } finally { await env.close(); }
});
test('19. Invalid IDs never fall back to latest poll or mutate groups', async () => {
  const { updateGroup } = require('../src/adminService');
  const { spawnSync } = require('node:child_process');
  const env = await createTestEnv();
  try {
    const before = env.db.prepare('SELECT * FROM groups').all();
    for (const bad of ['1xyz', 'oops', 0, NaN, -1, true, null, 1.5, '9007199254740993']) {
      assert.throws(() => updateGroup(env.db, { groupId: bad, name: 'Changed' }), /ID/);
      assert.throws(() => setPollManualClosed(env.db, { pollId: bad, closed: false }), /ID/);
    }
    for (const bad of ['oops', '1xyz', '0']) {
      const run = spawnSync(process.execPath, ['src/cli.js', 'open', '--poll', bad], {
        cwd: path.join(__dirname, '..'), encoding: 'utf8',
        env: { ...process.env, VOTING_DB_PATH: env.dbPath },
      });
      assert.equal(run.status, 1);
      assert.match(run.stderr, /ID/);
    }
    assert.equal(getLatestPoll(env.db).manual_closed, 1);
    assert.deepEqual(env.db.prepare('SELECT * FROM groups').all(), before);
  } finally { await env.close(); }
});

test('20. Unsupported date formats cannot bypass calendar checks', () => {
  const { parseDateTimeInput } = require('../src/adminService');
  for (const bad of ['02/30/2026 09:00', '2026-2-30 09:00', 'February 30, 2026', '2026-02-28 junk', '2026-02-28']) {
    assert.throws(() => parseDateTimeInput(bad));
  }
  assert.equal(parseDateTimeInput('2024-02-29T09:00:00.123Z'), '2024-02-29T09:00:00.123Z');
  assert.equal(parseDateTimeInput('2026-12-02 09:00:30'), '2026-12-02T02:00:30.000Z');
});

test('21. Unterminated CSV is rejected without replacing any groups', async (t) => {
  const { parseCsv, syncGroupsFromSheet } = require('../src/sheetSync');
  const env = await createTestEnv();
  try {
    const before = env.db.prepare('SELECT * FROM groups').all();
    const malformed = 'Tên nhóm\n"Alpha\nBeta';
    assert.throws(() => parseCsv(malformed), /nháy/);
    assert.deepEqual(parseCsv('Name\n"Alpha\nBeta"'), [['Name'], ['Alpha\nBeta']]);
    assert.deepEqual(parseCsv('Name\n"A""B"'), [['Name'], ['A"B']]);
    t.mock.method(globalThis, 'fetch', async () => new Response(malformed, {
      headers: { 'content-type': 'text/csv' },
    }));
    await assert.rejects(syncGroupsFromSheet(env.db, {
      sheetUrl: 'https://docs.google.com/spreadsheets/d/test/edit',
    }), err => err.code === 'SHEET_SYNC_ERROR');
    assert.deepEqual(env.db.prepare('SELECT * FROM groups').all(), before);
  } finally { await env.close(); }
});
