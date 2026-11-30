'use strict';

(function () {
  const STORAGE_PREFIX = 'group_voting_submitted_poll_';

  const els = {
    statusBadge: document.getElementById('poll-status-badge'),
    pollTitle: document.getElementById('poll-title'),
    opensAt: document.getElementById('poll-opens-at'),
    closesAt: document.getElementById('poll-closes-at'),
    rulesSection: document.getElementById('rules-section'),
    rulesList: document.getElementById('poll-rules-list'),
    globalAlert: document.getElementById('global-alert'),
    alreadyVotedBanner: document.getElementById('already-voted-banner'),
    alreadyVotedDetail: document.getElementById('already-voted-detail'),
    resultsSection: document.getElementById('results-section'),
    totalVotesBadge: document.getElementById('total-votes-badge'),
    resultsSummary: document.getElementById('results-summary'),
    resultsList: document.getElementById('results-list'),
    voteForm: document.getElementById('vote-form'),
    groupsList: document.getElementById('groups-list'),
    fullNameInput: document.getElementById('fullName'),
    emailInput: document.getElementById('email'),
    studentIdInput: document.getElementById('studentId'),
    studentIdHint: document.getElementById('studentId-hint'),
    formFeedback: document.getElementById('form-feedback'),
    submitBtn: document.getElementById('submit-btn'),
    confirmDialog: document.getElementById('confirm-dialog'),
    confirmFullName: document.getElementById('confirm-fullName'),
    confirmEmail: document.getElementById('confirm-email'),
    confirmStudentId: document.getElementById('confirm-studentId'),
    confirmGroupName: document.getElementById('confirm-groupName'),
    cancelConfirmBtn: document.getElementById('cancel-confirm-btn'),
    confirmSendBtn: document.getElementById('confirm-send-btn'),
  };

  let currentPoll = null;
  let currentGroups = [];
  let pendingPayload = null;
  let isSubmitting = false;

  function formatVietnamTime(isoString) {
    if (!isoString) return 'Không giới hạn';
    const date = new Date(isoString);
    if (Number.isNaN(date.getTime())) return 'Không xác định';
    return new Intl.DateTimeFormat('vi-VN', {
      timeZone: 'Asia/Ho_Chi_Minh',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(date);
  }

  function setAlert(element, type, message) {
    if (!message) {
      element.hidden = true;
      element.textContent = '';
      element.className = 'alert';
      return;
    }
    element.className = `alert alert-${type}`;
    element.textContent = message;
    element.hidden = false;
  }

  function clearFieldErrors() {
    const fields = ['fullName', 'email', 'studentId', 'groupId'];
    for (const field of fields) {
      const errEl = document.getElementById(`error-${field}`);
      if (errEl) {
        errEl.hidden = true;
        errEl.textContent = '';
      }
      const inputEl = document.getElementById(field);
      if (inputEl) {
        inputEl.classList.remove('input-invalid');
      }
    }
  }

  function showFieldErrors(fieldErrors) {
    if (!fieldErrors) return;
    for (const [field, msg] of Object.entries(fieldErrors)) {
      const errEl = document.getElementById(`error-${field}`);
      if (errEl) {
        errEl.textContent = msg;
        errEl.hidden = false;
      }
      const inputEl = document.getElementById(field);
      if (inputEl) {
        inputEl.classList.add('input-invalid');
      }
    }
  }

  function getSavedVote(pollId) {
    try {
      const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${pollId}`);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function saveVoteToLocalStorage(pollId, receipt) {
    try {
      window.localStorage.setItem(
        `${STORAGE_PREFIX}${pollId}`,
        JSON.stringify({
          groupName: receipt.groupName,
          votedAt: receipt.votedAt,
        })
      );
    } catch {
      // Bỏ qua nếu trình duyệt chặn localStorage
    }
  }

  function renderStatusBadge(status) {
    els.statusBadge.className = 'status-badge';
    if (status === 'open') {
      els.statusBadge.classList.add('status-open');
      els.statusBadge.textContent = 'Đang mở bình chọn';
    } else if (status === 'upcoming') {
      els.statusBadge.classList.add('status-upcoming');
      els.statusBadge.textContent = 'Chưa mở bình chọn';
    } else {
      els.statusBadge.classList.add('status-closed');
      els.statusBadge.textContent = 'Đã đóng bình chọn';
    }
  }

  function renderRules(rulesText) {
    els.rulesList.textContent = '';
    if (!rulesText || !rulesText.trim()) {
      els.rulesSection.hidden = true;
      return;
    }
    const lines = rulesText
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);

    for (const line of lines) {
      const li = document.createElement('li');
      li.textContent = line;
      els.rulesList.appendChild(li);
    }
    els.rulesSection.hidden = lines.length === 0;
  }

  function renderGroups(groups) {
    els.groupsList.textContent = '';
    for (const group of groups) {
      const label = document.createElement('label');
      label.className = 'group-option';
      label.dataset.groupId = String(group.id);

      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'groupId';
      radio.value = String(group.id);

      radio.addEventListener('change', () => {
        const allCards = els.groupsList.querySelectorAll('.group-option');
        for (const card of allCards) {
          card.classList.toggle('selected', card.dataset.groupId === String(group.id));
        }
        const errEl = document.getElementById('error-groupId');
        if (errEl) {
          errEl.hidden = true;
          errEl.textContent = '';
        }
      });

      const body = document.createElement('div');
      body.className = 'group-body';

      const nameEl = document.createElement('div');
      nameEl.className = 'group-name';
      nameEl.textContent = group.name;

      const projectEl = document.createElement('div');
      projectEl.className = 'group-project';
      projectEl.textContent = group.projectTitle;

      body.appendChild(nameEl);
      body.appendChild(projectEl);

      if (group.description) {
        const descEl = document.createElement('div');
        descEl.className = 'group-desc';
        descEl.textContent = group.description;
        body.appendChild(descEl);
      }

      label.appendChild(radio);
      label.appendChild(body);
      els.groupsList.appendChild(label);
    }
  }

  function renderResults(results) {
    els.resultsList.textContent = '';
    if (!results) {
      els.resultsSection.hidden = true;
      return;
    }

    els.resultsSection.hidden = false;
    els.totalVotesBadge.textContent = `${results.totalVotes} phiếu`;

    if (results.totalVotes === 0) {
      els.resultsSummary.textContent = 'Đợt bình chọn đã kết thúc nhưng chưa có phiếu nào được ghi nhận.';
    } else if (results.isTie) {
      const winnerNames = results.winners.map((w) => w.name).join(', ');
      els.resultsSummary.textContent = `Đồng hạng nhất (${results.winners[0].votes} phiếu): ${winnerNames}.`;
    } else if (results.winners.length === 1) {
      els.resultsSummary.textContent = `Nhóm dẫn đầu: ${results.winners[0].name} với ${results.winners[0].votes} phiếu.`;
    } else {
      els.resultsSummary.textContent = '';
    }

    const winnerIds = new Set(results.winners.map((w) => w.id));

    for (const item of results.groups) {
      const card = document.createElement('div');
      card.className = 'result-item';
      const isWinner = results.totalVotes > 0 && winnerIds.has(item.id);
      if (isWinner) {
        card.classList.add('result-winner');
      }

      const top = document.createElement('div');
      top.className = 'result-top';

      const nameWrap = document.createElement('div');
      nameWrap.className = 'result-name';
      const rankPrefix = item.rank ? `#${item.rank} ` : '';
      nameWrap.textContent = `${rankPrefix}${item.name}`;

      if (isWinner) {
        const tag = document.createElement('span');
        tag.className = 'winner-tag';
        tag.textContent = results.isTie ? 'Đồng hạng nhất' : 'Dẫn đầu';
        nameWrap.appendChild(tag);
      }

      const countEl = document.createElement('div');
      countEl.className = 'result-count';
      countEl.textContent = `${item.votes} phiếu (${item.percentage}%)`;

      top.appendChild(nameWrap);
      top.appendChild(countEl);

      const projectEl = document.createElement('div');
      projectEl.className = 'result-project';
      projectEl.textContent = item.projectTitle;

      const track = document.createElement('div');
      track.className = 'bar-track';

      const fill = document.createElement('div');
      fill.className = 'bar-fill';
      fill.style.width = `${item.percentage}%`;

      track.appendChild(fill);

      card.appendChild(top);
      card.appendChild(projectEl);
      card.appendChild(track);
      els.resultsList.appendChild(card);
    }
  }

  function renderAlreadyVoted(savedVote) {
    if (!savedVote) {
      els.alreadyVotedBanner.hidden = true;
      return;
    }
    els.alreadyVotedBanner.hidden = false;
    els.alreadyVotedDetail.textContent = `Bạn đã bình chọn cho "${savedVote.groupName}" lúc ${formatVietnamTime(savedVote.votedAt)}.`;
  }

  function validateFormClientSide() {
    clearFieldErrors();
    const fieldErrors = {};

    const fullName = els.fullNameInput.value.trim().replace(/\s+/g, ' ');
    const email = els.emailInput.value.trim().toLowerCase();
    const studentId = els.studentIdInput.value.trim().toUpperCase();
    const selectedRadio = els.voteForm.querySelector('input[name="groupId"]:checked');
    const groupId = selectedRadio ? Number.parseInt(selectedRadio.value, 10) : null;

    if (!groupId) {
      fieldErrors.groupId = 'Vui lòng chọn một nhóm để bình chọn.';
    }
    if (!fullName || fullName.length < 2) {
      fieldErrors.fullName = 'Vui lòng nhập họ và tên (tối thiểu 2 ký tự).';
    }
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      fieldErrors.email = 'Vui lòng nhập địa chỉ email hợp lệ.';
    }
    if (!studentId || studentId.length < 4 || studentId.length > 30) {
      fieldErrors.studentId = currentPoll && currentPoll.studentIdHint
        ? currentPoll.studentIdHint
        : 'Vui lòng nhập MSSV hợp lệ.';
    }

    if (Object.keys(fieldErrors).length > 0) {
      showFieldErrors(fieldErrors);
      setAlert(els.formFeedback, 'error', 'Vui lòng kiểm tra lại các thông tin còn thiếu hoặc chưa đúng.');
      return null;
    }

    setAlert(els.formFeedback, null, '');
    const selectedGroup = currentGroups.find((g) => g.id === groupId);
    return {
      payload: { fullName, email, studentId, groupId },
      groupName: selectedGroup ? `${selectedGroup.name} — ${selectedGroup.projectTitle}` : '',
    };
  }

  function setSubmittingState(submitting) {
    isSubmitting = submitting;
    els.submitBtn.disabled = submitting;
    els.confirmSendBtn.disabled = submitting;
    els.cancelConfirmBtn.disabled = submitting;
    els.submitBtn.textContent = submitting ? 'Đang gửi phiếu...' : 'Gửi phiếu bình chọn';
    els.confirmSendBtn.textContent = submitting ? 'Đang gửi...' : 'Xác nhận gửi phiếu';
  }

  async function submitVote(payload) {
    setSubmittingState(true);
    setAlert(els.formFeedback, null, '');

    try {
      const response = await fetch('/api/votes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = await response.json().catch(() => null);

      if (response.status === 201 && data && data.ok) {
        saveVoteToLocalStorage(currentPoll.id, data.receipt);
        renderAlreadyVoted(data.receipt);
        els.voteForm.hidden = true;
        setAlert(
          els.globalAlert,
          'success',
          `Gửi phiếu thành công! Bạn đã bình chọn cho ${data.receipt.groupName}.`
        );
        return;
      }

      const code = data && data.code ? data.code : '';
      const message =
        data && data.message ? data.message : 'Không thể gửi phiếu. Vui lòng thử lại.';

      if (code === 'VALIDATION_ERROR') {
        showFieldErrors(data.fieldErrors);
        setAlert(els.formFeedback, 'error', message);
      } else if (code === 'DUPLICATE_VOTE') {
        setAlert(els.formFeedback, 'error', message);
      } else if (code === 'POLL_NOT_OPEN') {
        setAlert(els.formFeedback, 'warning', message);
        await loadPoll();
      } else if (code === 'POLL_CLOSED') {
        setAlert(els.formFeedback, 'warning', message);
        await loadPoll();
      } else if (response.status === 429 || code === 'RATE_LIMITED') {
        setAlert(els.formFeedback, 'warning', message);
      } else {
        setAlert(els.formFeedback, 'error', message);
      }
    } catch (_networkErr) {
      // Lỗi mạng: giữ nguyên thông tin đã nhập để người dùng thử lại
      setAlert(
        els.formFeedback,
        'error',
        'Lỗi kết nối mạng. Thông tin bạn đã nhập vẫn được giữ nguyên, vui lòng kiểm tra kết nối và thử lại.'
      );
    } finally {
      setSubmittingState(false);
    }
  }

  async function loadPoll() {
    setAlert(els.globalAlert, null, '');
    try {
      const response = await fetch('/api/poll', { cache: 'no-store' });
      const data = await response.json().catch(() => null);

      if (!response.ok || !data || !data.ok) {
        els.pollTitle.textContent = 'Không thể tải đợt bình chọn';
        renderStatusBadge('closed');
        setAlert(
          els.globalAlert,
          'error',
          (data && data.message) || 'Không tìm thấy đợt bình chọn.'
        );
        return;
      }

      currentPoll = data.poll;
      currentGroups = data.groups || [];

      document.title = currentPoll.title;
      els.pollTitle.textContent = currentPoll.title;
      els.opensAt.textContent = formatVietnamTime(currentPoll.opensAt);
      els.closesAt.textContent = formatVietnamTime(currentPoll.closesAt);
      els.studentIdHint.textContent = currentPoll.studentIdHint || '';

      renderStatusBadge(currentPoll.status);
      renderRules(currentPoll.rules);
      renderGroups(currentGroups);

      const savedVote = getSavedVote(currentPoll.id);
      renderAlreadyVoted(savedVote);

      if (currentPoll.status === 'open') {
        els.resultsSection.hidden = true;
        if (savedVote) {
          els.voteForm.hidden = true;
        } else {
          els.voteForm.hidden = false;
        }
      } else if (currentPoll.status === 'upcoming') {
        els.voteForm.hidden = true;
        els.resultsSection.hidden = true;
        setAlert(
          els.globalAlert,
          'info',
          `Đợt bình chọn chưa mở. Thời gian mở dự kiến: ${formatVietnamTime(currentPoll.opensAt)}.`
        );
      } else {
        els.voteForm.hidden = true;
        renderResults(data.results);
      }
    } catch (_err) {
      els.pollTitle.textContent = 'Lỗi kết nối máy chủ';
      setAlert(
        els.globalAlert,
        'error',
        'Không thể kết nối đến máy chủ. Vui lòng tải lại trang.'
      );
    }
  }

  els.voteForm.addEventListener('submit', (event) => {
    event.preventDefault();
    if (isSubmitting) return;

    const validated = validateFormClientSide();
    if (!validated) return;

    pendingPayload = validated.payload;
    els.confirmFullName.textContent = validated.payload.fullName;
    els.confirmEmail.textContent = validated.payload.email;
    els.confirmStudentId.textContent = validated.payload.studentId;
    els.confirmGroupName.textContent = validated.groupName;

    if (typeof els.confirmDialog.showModal === 'function') {
      els.confirmDialog.showModal();
    } else {
      submitVote(pendingPayload);
    }
  });

  els.cancelConfirmBtn.addEventListener('click', () => {
    if (els.confirmDialog.open) {
      els.confirmDialog.close();
    }
  });

  els.confirmSendBtn.addEventListener('click', async () => {
    if (!pendingPayload || isSubmitting) return;
    const payloadToSend = pendingPayload;
    if (els.confirmDialog.open) {
      els.confirmDialog.close();
    }
    await submitVote(payloadToSend);
  });

  loadPoll();
})();
