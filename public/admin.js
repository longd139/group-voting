'use strict';

(function () {
  async function fetchWithTimeout(url, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const response = await fetch(url, { ...options, signal: controller.signal });
      // Read the body before clearing the timer, including stalled responses.
      const body = await response.text();
      return { ok: response.ok, status: response.status,
        json: async () => JSON.parse(body) };
    } finally { clearTimeout(timer); }
  }

  const els = {
    alert: document.getElementById('admin-alert'),
    disabledCard: document.getElementById('admin-disabled-card'),
    loginCard: document.getElementById('admin-login-card'),
    loginForm: document.getElementById('admin-login-form'),
    passwordInput: document.getElementById('admin-password'),
    loginBtn: document.getElementById('admin-login-btn'),
    dashboard: document.getElementById('admin-dashboard'),
    pollStatus: document.getElementById('admin-poll-status'),
    pollTitle: document.getElementById('admin-poll-title'),
    totalVotes: document.getElementById('admin-total-votes'),
    votesCount: document.getElementById('admin-votes-count'),
    resultsList: document.getElementById('admin-results-list'),
    votesTbody: document.getElementById('admin-votes-tbody'),
    btnRefresh: document.getElementById('btn-refresh'),
    btnOpenPoll: document.getElementById('btn-open-poll'),
    btnClosePoll: document.getElementById('btn-close-poll'),
    btnSyncSheet: document.getElementById('btn-sync-sheet'),
    btnLogout: document.getElementById('btn-logout'),
  };

  function setAlert(type, message) {
    if (!message) {
      els.alert.hidden = true;
      els.alert.textContent = '';
      els.alert.className = 'alert';
      return;
    }
    els.alert.className = `alert alert-${type}`;
    els.alert.textContent = message;
    els.alert.hidden = false;
  }

  function formatVietnamTime(isoString) {
    if (!isoString) return '—';
    const d = new Date(isoString);
    if (Number.isNaN(d.getTime())) return '—';
    return new Intl.DateTimeFormat('vi-VN', {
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

  function renderStatus(status) {
    els.pollStatus.className = 'status-badge';
    if (status === 'open') {
      els.pollStatus.classList.add('status-open');
      els.pollStatus.textContent = 'Đang mở bình chọn';
    } else if (status === 'upcoming') {
      els.pollStatus.classList.add('status-upcoming');
      els.pollStatus.textContent = 'Chưa mở bình chọn';
    } else {
      els.pollStatus.classList.add('status-closed');
      els.pollStatus.textContent = 'Đã đóng bình chọn';
    }
  }

  function renderResults(results) {
    els.resultsList.textContent = '';
    if (!results || !Array.isArray(results.groups)) return;

    const winnerIds = new Set((results.winners || []).map((w) => w.id));

    for (const item of results.groups) {
      const card = document.createElement('div');
      card.className = 'result-item';
      if (results.totalVotes > 0 && winnerIds.has(item.id)) {
        card.classList.add('result-winner');
      }

      const top = document.createElement('div');
      top.className = 'result-top';

      const nameEl = document.createElement('div');
      nameEl.className = 'result-name';
      nameEl.textContent = `${item.rank ? `#${item.rank} ` : ''}${item.name}`;

      const countEl = document.createElement('div');
      countEl.className = 'result-count';
      countEl.textContent = `${item.votes} phiếu (${item.percentage}%)`;

      top.appendChild(nameEl);
      top.appendChild(countEl);

      const track = document.createElement('div');
      track.className = 'bar-track';

      const fill = document.createElement('div');
      fill.className = 'bar-fill';
      fill.style.width = `${item.percentage}%`;

      track.appendChild(fill);
      card.appendChild(top);
      card.appendChild(track);
      els.resultsList.appendChild(card);
    }
  }

  function renderVotesTable(votes) {
    els.votesTbody.textContent = '';
    els.votesCount.textContent = `${votes.length} phiếu`;

    if (votes.length === 0) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 6;
      td.className = 'empty-cell';
      td.textContent = 'Chưa có phiếu bình chọn nào.';
      tr.appendChild(td);
      els.votesTbody.appendChild(tr);
      return;
    }

    votes.forEach((vote, idx) => {
      const tr = document.createElement('tr');
      const cells = [
        String(idx + 1),
        vote.fullName,
        vote.email,
        vote.studentId,
        vote.groupName,
        formatVietnamTime(vote.createdAt),
      ];
      for (const value of cells) {
        const td = document.createElement('td');
        td.textContent = value;
        tr.appendChild(td);
      }
      els.votesTbody.appendChild(tr);
    });
  }

  async function loadOverview() {
    const res = await fetchWithTimeout('/api/admin/overview', { cache: 'no-store' });
    const data = await res.json().catch(() => null);

    if (res.status === 401) {
      els.dashboard.hidden = true;
      els.loginCard.hidden = false;
      return;
    }

    if (!res.ok || !data || !data.ok) {
      setAlert('error', (data && data.message) || 'Không tải được dữ liệu quản trị.');
      return;
    }

    els.loginCard.hidden = true;
    els.disabledCard.hidden = true;
    els.dashboard.hidden = false;

    els.pollTitle.textContent = data.poll.title;
    renderStatus(data.poll.status);
    els.totalVotes.textContent = `${data.results.totalVotes} phiếu`;
    renderResults(data.results);
    renderVotesTable(data.votes);
  }

  async function checkSession() {
    setAlert(null, '');
    try {
      const res = await fetchWithTimeout('/api/admin/session', { cache: 'no-store' });
      const data = await res.json().catch(() => null);

      if (!res.ok || !data) {
        setAlert('error', (data && data.message) || 'Không thể truy cập trang quản trị.');
        return;
      }

      if (!data.configured) {
        els.disabledCard.hidden = false;
        els.loginCard.hidden = true;
        els.dashboard.hidden = true;
        return;
      }

      if (data.authenticated) {
        await loadOverview();
      } else {
        els.disabledCard.hidden = true;
        els.loginCard.hidden = false;
        els.dashboard.hidden = true;
      }
    } catch {
      setAlert('error', 'Không kết nối được tới máy chủ.');
    }
  }

  async function postAction(url, successFallback) {
    setAlert(null, '');
    try {
      const res = await fetchWithTimeout(url, { method: 'POST' });
      if (res.status === 401) {
        els.dashboard.hidden = true;
        els.loginCard.hidden = false;
        setAlert('info', 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
        return;
      }
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || !data.ok) {
        setAlert('error', (data && data.message) || 'Thao tác thất bại.');
        return;
      }
      setAlert('success', data.message || successFallback);
      await loadOverview();
    } catch {
      setAlert('error', 'Lỗi kết nối khi thực hiện thao tác.');
    }
  }

  els.loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    setAlert(null, '');
    els.loginBtn.disabled = true;
    els.loginBtn.textContent = 'Đang kiểm tra...';

    try {
      const res = await fetchWithTimeout('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: els.passwordInput.value }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || !data.ok) {
        setAlert('error', (data && data.message) || 'Đăng nhập thất bại.');
        return;
      }
      els.passwordInput.value = '';
      await loadOverview();
    } catch {
      setAlert('error', 'Không kết nối được tới máy chủ.');
    } finally {
      els.loginBtn.disabled = false;
      els.loginBtn.textContent = 'Đăng nhập';
    }
  });

  els.btnRefresh.addEventListener('click', () => {
    loadOverview().catch(() => setAlert('error', 'Không kết nối được tới máy chủ. Vui lòng thử lại.'));
  });
  els.btnOpenPoll.addEventListener('click', () => postAction('/api/admin/poll/open', 'Đã mở bình chọn.'));
  els.btnClosePoll.addEventListener('click', () => postAction('/api/admin/poll/close', 'Đã đóng bình chọn.'));
  els.btnSyncSheet.addEventListener('click', () => postAction('/api/admin/poll/sync-sheet', 'Đã đồng bộ Google Sheet.'));
  els.btnLogout.addEventListener('click', async () => {
    await fetchWithTimeout('/api/admin/logout', { method: 'POST' }).catch(() => {});
    els.dashboard.hidden = true;
    els.loginCard.hidden = false;
    setAlert('info', 'Đã đăng xuất.');
  });

  checkSession();
})();
