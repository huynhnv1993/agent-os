const PLATFORM_META = {
  telegram: {
    label: 'Telegram',
    hint: 'Bot API + MTProto Observer (lịch sử & media)',
    publicFields: [
      { key: 'botWakeName', label: 'Tên gọi Bot', placeholder: 'vd: Agent OS' },
      { key: 'ownerTelegramIds', label: 'Owner Telegram IDs', placeholder: 'vd: 123456789' },
      { key: 'mtprotoEnabled', label: 'Bật MTProto', type: 'checkbox' },
      { key: 'telegramApiId', label: 'TELEGRAM_API_ID', placeholder: 'vd: 12345678' },
    ],
    secretFields: [
      { key: 'botToken', label: 'Bot Token' },
      { key: 'apiHash', label: 'TELEGRAM_API_HASH' },
      { key: 'sessionString', label: 'TELEGRAM_SESSION_STRING' },
    ],
    guide: [
      'Mở <code>@BotFather</code> trên Telegram → <code>/newbot</code> (hoặc <code>/mybots</code> → <code>Revoke</code>) để lấy Bot Token.',
      'Nhắn <code>/start</code> cho <code>@userinfobot</code> để lấy Owner Telegram ID.',
      'Đăng nhập <code>https://my.telegram.org</code> → <em>API development tools</em> để lấy <code>API_ID</code> &amp; <code>API_HASH</code>.',
      'Chạy <code>npm run auth:observer</code> tại máy host để lấy <code>TELEGRAM_SESSION_STRING</code>.',
      'Sau khi sửa tài khoản Telegram đang chạy, restart container: <code>docker compose restart bot</code>.',
    ],
  },
  zalo: {
    label: 'Zalo',
    hint: 'Zalo OA / Bot API (lưu cô lập sẵn sàng cắm Adapter)',
    publicFields: [
      { key: 'oaId', label: 'Zalo OA ID', placeholder: 'vd: 1234567890' },
      { key: 'appId', label: 'Zalo App ID', placeholder: 'vd: 9876543210' },
    ],
    secretFields: [
      { key: 'secretKey', label: 'Secret Key' },
      { key: 'accessToken', label: 'Access Token' },
      { key: 'refreshToken', label: 'Refresh Token' },
    ],
    guide: [
      'Truy cập <code>https://developers.zalo.me</code> và đăng nhập tài khoản Zalo OA.',
      'Tạo ứng dụng mới → liên kết Official Account → lấy <code>App ID</code>, <code>OA ID</code> và <code>Secret Key</code>.',
      'Cấp quyền API và lấy <code>Access Token</code> / <code>Refresh Token</code> dán vào form.',
    ],
  },
  whatsapp: {
    label: 'WhatsApp',
    hint: 'WhatsApp Cloud API (Meta Developers)',
    publicFields: [
      { key: 'phoneNumberId', label: 'Phone Number ID', placeholder: 'vd: 1092837465' },
      { key: 'wabaId', label: 'WABA ID', placeholder: 'vd: 1029384756' },
    ],
    secretFields: [
      { key: 'accessToken', label: 'Access Token' },
      { key: 'verifyToken', label: 'Webhook Verify Token' },
    ],
    guide: [
      'Truy cập <code>https://developers.facebook.com</code> → tạo App loại <em>Business</em> → thêm sản phẩm <em>WhatsApp</em>.',
      'Vào <em>API Setup</em> để copy <code>Phone Number ID</code>, <code>WhatsApp Business Account ID</code> và <code>Access Token</code>.',
      'Đặt một chuỗi bất kỳ làm <code>Webhook Verify Token</code> để xác minh webhook.',
    ],
  },
  discord: {
    label: 'Discord',
    hint: 'Discord Bot Token (Guild cô lập)',
    publicFields: [
      { key: 'guildId', label: 'Guild / Server ID', placeholder: 'Tùy chọn' },
    ],
    secretFields: [{ key: 'botToken', label: 'Discord Bot Token' }],
    guide: [
      'Truy cập <code>https://discord.com/developers/applications</code> → tạo New Application → mục <em>Bot</em>.',
      'Reset Token để lấy <code>Bot Token</code> và bật quyền <em>Message Content Intent</em>.',
    ],
  },
  slack: {
    label: 'Slack',
    hint: 'Slack App / Bot Token',
    publicFields: [{ key: 'workspaceId', label: 'Workspace ID', placeholder: 'Tùy chọn' }],
    secretFields: [
      { key: 'botToken', label: 'Bot User OAuth Token' },
      { key: 'signingSecret', label: 'Signing Secret' },
    ],
    guide: [
      'Truy cập <code>https://api.slack.com/apps</code> → tạo App mới → copy <code>Bot User OAuth Token</code> và <code>Signing Secret</code>.',
    ],
  },
  web: {
    label: 'Web Chat',
    hint: 'Kênh nhúng Web Widget / REST API',
    publicFields: [{ key: 'allowedOrigins', label: 'Allowed Origins', placeholder: 'https://example.com' }],
    secretFields: [{ key: 'apiKey', label: 'Widget API Key' }],
    guide: ['Khai báo origin cho phép và API key để tích hợp widget chat trên website riêng.'],
  },
};

export function mountChannelsPanel(root, esc) {
  let accounts = [];
  let sharedDir = '';
  let filter = 'all';
  let editing = null; // null | { isNew, platform, accountId, displayName, mode, publicFields, secretStatus }
  let pendingDelete = null;
  let statusMsg = '';
  let statusErr = false;

  const setStatus = (msg, err = false) => {
    statusMsg = msg;
    statusErr = err;
    const el = root.querySelector('#ch-status');
    if (el) {
      el.textContent = msg;
      el.classList.toggle('is-error', err);
    }
  };

  async function refresh() {
    const res = await fetch('/api/config/channels', { credentials: 'same-origin' });
    if (!res.ok) throw new Error('Không tải được danh sách kênh.');
    const data = await res.json();
    accounts = data.accounts || [];
    sharedDir = data.sharedDir || '';
    render();
  }

  function getTelegramRoleMeta(acc) {
    const role = acc?.publicFields?.role;
    if (role === 'mtproto') {
      return {
        label: 'Telegram · MTProto',
        hint: 'Tài khoản User API (MTProto Observer) để đọc lịch sử tin nhắn & tải media nhóm.',
        publicFields: [
          { key: 'mtprotoEnabled', label: 'Bật MTProto Observer', type: 'checkbox' },
          { key: 'telegramApiId', label: 'TELEGRAM_API_ID', placeholder: 'vd: 12345678' },
        ],
        secretFields: [
          { key: 'apiHash', label: 'TELEGRAM_API_HASH' },
          { key: 'sessionString', label: 'TELEGRAM_SESSION_STRING' },
        ],
        guide: [
          'Đăng nhập <code>https://my.telegram.org</code> → <em>API development tools</em> để lấy <code>API_ID</code> &amp; <code>API_HASH</code>.',
          'Chạy <code>npm run auth:observer</code> tại máy host để lấy <code>TELEGRAM_SESSION_STRING</code>.',
          'Sau khi cập nhật, restart container để áp dụng: <code>docker compose restart agent-os</code>.',
        ],
      };
    }
    if (role === 'bot') {
      return {
        label: 'Telegram · Bot API',
        hint: 'Bot Token chính dùng để nhận lệnh và trả lời trong nhóm Telegram.',
        publicFields: [
          { key: 'botWakeName', label: 'Tên gọi Bot', placeholder: 'vd: Agent OS' },
          { key: 'ownerTelegramIds', label: 'Owner Telegram IDs', placeholder: 'vd: 123456789' },
        ],
        secretFields: [
          { key: 'botToken', label: 'Bot Token' },
        ],
        guide: [
          'Mở <code>@BotFather</code> trên Telegram → <code>/newbot</code> (hoặc <code>/mybots</code> → <code>Revoke</code>) để lấy Bot Token.',
          'Nhắn <code>/start</code> cho <code>@userinfobot</code> để lấy Owner Telegram ID.',
        ],
      };
    }
    return PLATFORM_META.telegram;
  }

  function renderForm() {
    if (!editing) return '';
    const p = editing.platform;
    const meta = p === 'telegram' ? getTelegramRoleMeta(editing) : (PLATFORM_META[p] || PLATFORM_META.telegram);
    const pubHtml = meta.publicFields
      .map((f) => {
        const val = editing.publicFields?.[f.key] ?? '';
        if (f.type === 'checkbox') {
          return `<label class="ch-check"><input type="checkbox" data-ch-pub="${f.key}" ${val === 'true' ? 'checked' : ''}> <span>${esc(f.label)}</span></label>`;
        }
        return `<div class="field"><label>${esc(f.label)}</label><input type="text" data-ch-pub="${f.key}" value="${esc(val)}" placeholder="${esc(f.placeholder || '')}"></div>`;
      })
      .join('');
    const secHtml = meta.secretFields
      .map((f) => {
        const st = editing.secretStatus?.[f.key];
        const hint = st?.present ? st.hint : 'Chưa cấu hình';
        return `<div class="field"><label>${esc(f.label)} <span class="note">(${esc(hint)})</span></label><input type="password" autocomplete="new-password" data-ch-sec="${f.key}" placeholder="${st?.present ? 'Để trống để giữ nguyên' : 'Nhập khóa...'}"></div>`;
      })
      .join('');
    const platformSelect = editing.isNew
      ? `<div class="field"><label for="ch-platform">Nền tảng</label><select id="ch-platform">${Object.entries(PLATFORM_META)
          .map(([k, v]) => `<option value="${k}" ${k === p ? 'selected' : ''}>${esc(v.label)}</option>`)
          .join('')}</select></div>`
      : `<div class="field"><label>Nền tảng</label><input type="text" value="${esc(meta.label)}" disabled></div>`;

    return `<div class="ch-editor">
      <div class="ch-editor-head">
        <div>
          <h3>${editing.isNew ? 'Thêm tài khoản kênh mới' : `Chỉnh sửa: ${esc(editing.displayName)}`}</h3>
          <p class="note">${esc(meta.hint)}</p>
        </div>
        <button type="button" class="btn btn-ghost" id="ch-cancel">Đóng</button>
      </div>
      <div class="ch-form-grid">
        ${platformSelect}
        <div class="field"><label for="ch-account-id">Account / Bot ID</label><input id="ch-account-id" type="text" value="${esc(editing.accountId)}" ${editing.isNew ? '' : 'disabled'} placeholder="vd: zalo_oa_01 hoặc bot_2"></div>
        <div class="field"><label for="ch-display-name">Tên hiển thị</label><input id="ch-display-name" type="text" value="${esc(editing.displayName)}" placeholder="vd: Bot CSKH Zalo"></div>
      </div>
      <div class="ch-form-grid" style="margin-top:12px">${pubHtml}</div>
      <div class="ch-form-grid" style="margin-top:12px">${secHtml}</div>
      <div class="ch-editor-actions">
        <button type="button" class="btn" id="ch-test">Kiểm tra kết nối</button>
        <button type="button" class="btn btn-primary" id="ch-save">Lưu tài khoản</button>
        <span id="ch-status" class="note ${statusErr ? 'is-error' : ''}" role="status">${esc(statusMsg)}</span>
      </div>
      <details class="ch-guide">
        <summary>📖 Hướng dẫn lấy thông tin ${esc(meta.label)}</summary>
        <ol>${meta.guide.map((g) => `<li>${g}</li>`).join('')}</ol>
      </details>
    </div>`;
  }

  function render() {
    const filtered = filter === 'all' ? accounts : accounts.filter((a) => a.platform === filter);
    const pills = [['all', 'Tất cả'], ...Object.entries(PLATFORM_META).map(([k, v]) => [k, v.label])]
      .map(([k, label]) => {
        const count = k === 'all' ? accounts.length : accounts.filter((a) => a.platform === k).length;
        return `<button type="button" class="ch-pill ${filter === k ? 'active' : ''}" data-ch-filter="${k}">${esc(label)} <span>${count}</span></button>`;
      })
      .join('');

    const rows = filtered
      .map((a) => {
        const isDelConfirm = pendingDelete === a.key;
        const canToggleDelete = a.mode === 'isolated';
        const role = a.publicFields?.role;
      const badgeLabel =
        a.platform === 'telegram'
          ? role === 'mtproto'
            ? 'Telegram · MTProto'
            : role === 'bot'
              ? 'Telegram · Bot API'
              : 'Telegram'
          : PLATFORM_META[a.platform]?.label || a.platform;
      return `<tr>
          <td><span class="ch-badge ch-${esc(a.platform)}">${esc(badgeLabel)}</span></td>
          <td><strong>${esc(a.displayName)}</strong><br><small class="note"><code>${esc(a.accountId)}</code></small></td>
          <td>${a.mode === 'isolated' ? '<span class="ch-tag">Cô lập</span>' : '<span class="ch-tag legacy">Legacy</span>'}</td>
          <td class="number">${esc(a.groupCount)} / ${esc(a.memberCount)}</td>
          <td>${
            canToggleDelete
              ? `<label class="ch-check"><input type="checkbox" data-ch-toggle="${esc(a.key)}" ${a.enabled ? 'checked' : ''}> <span>${a.enabled ? 'Bật' : 'Tắt'}</span></label>`
              : a.enabled
                ? '<span class="note">Đang chạy</span>'
                : '<span class="note">Đang tắt</span>'
          }</td>
          <td><div class="ch-row-actions">
            <button type="button" class="btn" data-ch-edit="${esc(a.key)}">Sửa</button>
            <button type="button" class="btn" data-ch-quicktest="${esc(a.key)}">Test</button>
            ${
              canToggleDelete
                ? isDelConfirm
                  ? `<button type="button" class="btn btn-danger" data-ch-delete-confirm="${esc(a.key)}">Xác nhận xóa</button><button type="button" class="btn btn-ghost" data-ch-delete-cancel>Hủy</button>`
                  : `<button type="button" class="btn btn-ghost" data-ch-delete="${esc(a.key)}">Xóa</button>`
                : ''
            }
          </div></td>
        </tr>`;
      })
      .join('');

    root.innerHTML = `<div class="ch-shell">
      <div class="ch-topbar">
        <div>
          <h2>Kênh &amp; Tài khoản</h2>
          <p class="note">Quản lý cô lập từng bot/tài khoản theo <code>channels/&lt;platform&gt;/&lt;accountId&gt;/</code>. Tri thức chung: <code>${esc(sharedDir)}</code>.</p>
        </div>
        <button type="button" class="btn btn-primary" id="ch-add">+ Thêm tài khoản</button>
      </div>
      <div class="ch-filters">${pills}</div>
      ${!editing && statusMsg ? `<p id="ch-status" class="note ${statusErr ? 'is-error' : ''}" role="status" style="margin:8px 0">${esc(statusMsg)}</p>` : ''}
      <div class="table-wrap">
        <table>
          <thead><tr><th>Nền tảng</th><th>Tài khoản</th><th>Lưu trữ</th><th>Nhóm / TV</th><th>Trạng thái</th><th>Thao tác</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="6" class="note">Chưa có tài khoản nào ở bộ lọc này. Bấm "+ Thêm tài khoản" để tạo mới.</td></tr>'}</tbody>
        </table>
      </div>
      ${renderForm()}
    </div>`;

    bindEvents();
  }

  function collectFormPayload() {
    const publicFields = { ...(editing.publicFields?.role ? { role: editing.publicFields.role } : {}) };
    root.querySelectorAll('[data-ch-pub]').forEach((el) => {
      const k = el.getAttribute('data-ch-pub');
      publicFields[k] = el.type === 'checkbox' ? (el.checked ? 'true' : 'false') : el.value.trim();
    });
    const secrets = {};
    root.querySelectorAll('[data-ch-sec]').forEach((el) => {
      const k = el.getAttribute('data-ch-sec');
      if (el.value.trim()) secrets[k] = el.value.trim();
    });
    return {
      platform: editing.isNew ? root.querySelector('#ch-platform')?.value || editing.platform : editing.platform,
      accountId: editing.isNew ? root.querySelector('#ch-account-id')?.value.trim() || '' : editing.accountId,
      displayName: root.querySelector('#ch-display-name')?.value.trim() || '',
      mode: editing.mode,
      publicFields,
      secrets,
    };
  }

  function bindEvents() {
    root.querySelectorAll('[data-ch-filter]').forEach((btn) =>
      btn.addEventListener('click', () => {
        filter = btn.getAttribute('data-ch-filter');
        render();
      }),
    );
    root.querySelector('#ch-add')?.addEventListener('click', () => {
      statusMsg = '';
      pendingDelete = null;
      editing = {
        isNew: true,
        platform: filter === 'all' ? 'zalo' : filter,
        accountId: '',
        displayName: '',
        mode: 'isolated',
        publicFields: {},
        secretStatus: {},
      };
      render();
    });
    root.querySelector('#ch-cancel')?.addEventListener('click', () => {
      editing = null;
      statusMsg = '';
      render();
    });
    root.querySelector('#ch-platform')?.addEventListener('change', (e) => {
      editing.platform = e.target.value;
      editing.publicFields = {};
      editing.secretStatus = {};
      render();
    });
    root.querySelectorAll('[data-ch-edit]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const acc = accounts.find((a) => a.key === btn.getAttribute('data-ch-edit'));
        if (!acc) return;
        statusMsg = '';
        pendingDelete = null;
        editing = { ...acc, isNew: false };
        render();
      }),
    );
    root.querySelectorAll('[data-ch-delete]').forEach((btn) =>
      btn.addEventListener('click', () => {
        pendingDelete = btn.getAttribute('data-ch-delete');
        render();
      }),
    );
    root.querySelector('[data-ch-delete-cancel]')?.addEventListener('click', () => {
      pendingDelete = null;
      render();
    });
    root.querySelectorAll('[data-ch-delete-confirm]').forEach((btn) =>
      btn.addEventListener('click', async () => {
        const acc = accounts.find((a) => a.key === btn.getAttribute('data-ch-delete-confirm'));
        if (!acc) return;
        try {
          const r = await fetch('/api/config/channels', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'delete', platform: acc.platform, accountId: acc.accountId }),
          });
          const d = await r.json();
          if (!r.ok) throw new Error(d.error || 'Xóa thất bại');
          accounts = d.accounts || [];
          pendingDelete = null;
          editing = null;
          statusMsg = `Đã xóa tài khoản ${acc.displayName}.`;
          statusErr = false;
          render();
        } catch (err) {
          setStatus(err?.message || 'Xóa thất bại', true);
        }
      }),
    );
    root.querySelectorAll('[data-ch-toggle]').forEach((cb) =>
      cb.addEventListener('change', async () => {
        const acc = accounts.find((a) => a.key === cb.getAttribute('data-ch-toggle'));
        if (!acc) return;
        try {
          const r = await fetch('/api/config/channels', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'toggle', platform: acc.platform, accountId: acc.accountId, enabled: cb.checked }),
          });
          const d = await r.json();
          if (!r.ok) throw new Error(d.error || 'Không thể cập nhật trạng thái');
          accounts = d.accounts || [];
          statusMsg = `Đã ${cb.checked ? 'bật' : 'tắt'} ${acc.displayName}.`;
          statusErr = false;
          render();
        } catch (err) {
          setStatus(err?.message || 'Lỗi cập nhật trạng thái', true);
        }
      }),
    );
    root.querySelectorAll('[data-ch-quicktest]').forEach((btn) =>
      btn.addEventListener('click', async () => {
        const acc = accounts.find((a) => a.key === btn.getAttribute('data-ch-quicktest'));
        if (!acc) return;
        btn.disabled = true;
        try {
          const r = await fetch('/api/config/channels', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'test', platform: acc.platform, accountId: acc.accountId, mode: acc.mode }),
          });
          const d = await r.json();
          setStatus(d.ok ? `✅ ${d.detail}` : `❌ ${d.detail || d.error}`, !d.ok);
          render();
        } catch (err) {
          setStatus(`❌ ${err?.message || 'Lỗi kiểm tra'}`, true);
          render();
        }
      }),
    );
    root.querySelector('#ch-test')?.addEventListener('click', async () => {
      const payload = collectFormPayload();
      setStatus('Đang kiểm tra kết nối...');
      try {
        const r = await fetch('/api/config/channels', {
          method: 'POST', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'test', ...payload }),
        });
        const d = await r.json();
        setStatus(d.ok ? `✅ ${d.detail}` : `❌ ${d.detail || d.error}`, !d.ok);
      } catch (err) {
        setStatus(`❌ ${err?.message || 'Lỗi kết nối'}`, true);
      }
    });
    root.querySelector('#ch-save')?.addEventListener('click', async () => {
      const payload = collectFormPayload();
      if (!payload.accountId) {
        setStatus('❌ Vui lòng nhập Account / Bot ID.', true);
        return;
      }
      setStatus('Đang lưu tài khoản...');
      try {
        const r = await fetch('/api/config/channels', {
          method: 'POST', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: editing.isNew ? 'create' : 'update', ...payload }),
        });
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || 'Lưu thất bại');
        accounts = d.accounts || [];
        editing = null;
        statusMsg = `✅ Đã lưu tài khoản ${payload.displayName || payload.accountId}.`;
        statusErr = false;
        render();
      } catch (err) {
        setStatus(`❌ ${err?.message || 'Lưu thất bại'}`, true);
      }
    });
  }

  void refresh().catch((err) => {
    root.innerHTML = `<p class="directory-warning">${esc(err?.message || 'Không tải được danh sách kênh.')}</p>`;
  });
}
