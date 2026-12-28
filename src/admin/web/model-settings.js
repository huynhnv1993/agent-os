import { mountChannelsPanel } from './channels-ui.js';

const names = {
  'gemini-api': 'Gemini API · Google',
  'gemini-proxy': 'Gemini Proxy',
  'claude-bridge': 'Claude Bridge · Host',
  'codex-bridge': 'Codex Bridge · Host',
  'claude-api': 'Claude API · Anthropic',
  'openai-compatible': 'Tương thích OpenAI',
  gemini: 'Gemini CLI', agy: 'Antigravity CLI', 'agy-bridge': 'Antigravity Bridge',
  codex: 'Codex CLI', claude: 'Claude CLI',
};
const readable = route => [names[route.provider] || route.provider, route.model].filter(Boolean).join(' · ');
const cleanRoot = value => value.trim().replace(/\/+$/, '');

export function mountModelSettings(root, data, esc) {
  const labels={ACCOUNT_ARCHIVE_ENABLED:'Lưu trữ theo tài khoản',ACCOUNT_ARCHIVE_INTERVAL_SECONDS:'Khoảng nghỉ giữa chu kỳ (giây)',ACCOUNT_ARCHIVE_CYCLE_SECONDS:'Ngân sách mềm mỗi chu kỳ (giây)',ACCOUNT_ARCHIVE_PAGE_SIZE:'Tin nhắn mỗi trang',ACCOUNT_ARCHIVE_PAGES_PER_GROUP:'Số trang mỗi nhóm / chu kỳ',ACCOUNT_ARCHIVE_GROUPS_PER_CYCLE:'Nhóm mỗi chu kỳ',ACCOUNT_ARCHIVE_MAX_FILE_MB:'Giới hạn mỗi tệp (MiB)',ACCOUNT_ARCHIVE_MEDIA_MB_PER_CYCLE:'Ngân sách media / chu kỳ (MiB)',ACCOUNT_ARCHIVE_MEDIA_FILES_PER_CYCLE:'Tệp media / chu kỳ',ACCOUNT_ARCHIVE_MIN_FREE_MB:'Dung lượng phải chừa lại (MiB)',MTPROTO_ENABLED:'Kết nối tài khoản Telegram'};
  root.innerHTML = `<nav class="cfg-tabs" role="tablist" aria-label="Phân mục cấu hình">
      <button type="button" class="cfg-tab active" role="tab" aria-selected="true" data-cfg-tab="model">AI &amp; Model</button>
      <button type="button" class="cfg-tab" role="tab" aria-selected="false" data-cfg-tab="routing">Điều phối (Routing)</button>
      <button type="button" class="cfg-tab" role="tab" aria-selected="false" data-cfg-tab="channels">Kênh &amp; Tài khoản</button>
      <button type="button" class="cfg-tab" role="tab" aria-selected="false" data-cfg-tab="system">Hệ thống</button>
    </nav>
    <div class="cfg-pane" data-cfg-pane="model"><section id="model-settings" aria-label="Model AI"></section></div>
    <div class="cfg-pane" data-cfg-pane="routing" hidden><section id="stage-routing" aria-label="Điều phối đa Provider theo khâu"></section></div>
    <div class="cfg-pane" data-cfg-pane="channels" hidden><section id="channels-crud" aria-label="Kênh & Tài khoản đa nền tảng"></section></div>
    <div class="cfg-pane" data-cfg-pane="system" hidden><div class="config-more" style="margin-top:0">
    <div class="section-title"><h2>Thu thập & tài nguyên</h2></div><div class="config-list">${Object.entries(data.values).filter(([key])=>key!=='AI_CLI_PROVIDER').map(([key,value])=>`<div class="config-row"><div><strong>${esc(labels[key]||key)}</strong><small>${esc(key)}</small></div><code>${esc(value==='true'?'Đang bật':value==='false'?'Đang tắt':value)}</code></div>`).join('')}</div><div class="section-title"><h2>Chính sách nhóm</h2></div><div class="config-list"><div class="config-row"><strong>Nhóm bị loại trừ</strong><span>${esc(data.disabled.join(', ')||'Không có')}</span></div><div class="config-row"><strong>Danh sách cho phép</strong><span>${data.allowlist.length?esc(data.allowlist.join(', ')):'Các nhóm tài khoản tham gia, trừ nhóm bị loại trừ'}</span></div></div></div></div>`;
  const tabButtons = [...root.querySelectorAll('[data-cfg-tab]')];
  const panes = [...root.querySelectorAll('[data-cfg-pane]')];
  const activateTab = (tabId) => {
    for (const btn of tabButtons) {
      const on = btn.getAttribute('data-cfg-tab') === tabId;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    }
    for (const pane of panes) {
      pane.hidden = pane.getAttribute('data-cfg-pane') !== tabId;
    }
  };
  for (const btn of tabButtons) {
    btn.addEventListener('click', () => activateTab(btn.getAttribute('data-cfg-tab')));
  }
  const channelsCrudRoot = root.querySelector('#channels-crud');
  if (channelsCrudRoot) mountChannelsPanel(channelsCrudRoot, esc);
  const panel = root.querySelector('#model-settings');
  let state = data.model;
  if (!state) {
    panel.innerHTML = `<h2>Model AI</h2><p>Nhà cung cấp lúc khởi động · ${esc(data.values.AI_CLI_PROVIDER)}</p>
      <p class="note">Đây là trang quản trị chạy riêng. Mở trang quản trị chạy cùng bot để kiểm tra và áp dụng model.</p>`;
    return;
  }
  panel.innerHTML = `<div class="model-current">
      <div><span id="model-source"></span><h2 id="model-active"></h2><p id="model-address"></p></div>
      <button type="button" class="btn btn-ghost" id="model-reset">Khôi phục mặc định</button>
    </div>
    <form id="model-form" autocomplete="off">
      <fieldset><legend>Model hội thoại</legend>
        <div class="model-fields">
          <div class="field"><label for="model-provider">Nhà cung cấp</label>
            <select id="model-provider" aria-describedby="provider-tip"></select>
            <small id="provider-tip"></small>
          </div>
          <div class="field" id="model-url-field"><label for="model-url">URL gốc của API</label>
            <input id="model-url" type="url" maxlength="512" spellcheck="false" autocapitalize="none" aria-describedby="url-tip">
            <small id="url-tip"></small>
          </div>
          <div class="field"><label for="model-key">API key <span id="key-state"></span></label>
            <input type="password" id="model-key" autocomplete="new-password" spellcheck="false" maxlength="2048" aria-describedby="key-tip">
            <small id="key-tip"></small>
          </div>
          <div class="field" id="model-name-field"><label for="model-name">Mã model</label>
            <div class="model-picker">
              <input id="model-name" maxlength="180" required spellcheck="false" autocapitalize="none" aria-describedby="model-tip">
              <button id="model-list" class="btn" type="button" aria-controls="model-options">Tải danh sách model</button>
            </div>
            <select id="model-options" aria-label="Chọn model từ danh sách" hidden></select>
            <small id="model-tip" role="status"></small>
          </div>
        </div>
      </fieldset>
      <div class="model-impact">
        <strong>Phạm vi áp dụng</strong>
        <p>Từ lượt tiếp theo, tất cả nhóm Telegram, chat quản trị và tác vụ AI chạy nền sẽ dùng model này. Tạm ngừng lựa chọn riêng của nhóm và model dự phòng.</p>
        <p id="image-service"></p>
      </div>
      <div class="model-actions">
        <button type="submit" class="btn" id="model-test">Kiểm tra kết nối</button>
        <button type="button" class="btn btn-primary" id="model-apply" disabled>Áp dụng</button>
        <button type="button" class="btn btn-ghost" id="model-discard" hidden>Hủy sửa</button>
      </div>
      <div id="model-feedback" role="status" aria-live="polite" aria-atomic="true"></div>
    </form>`;

  const find = id => panel.querySelector('#model-' + id);
  const form = find('form'), provider = find('provider'), model = find('name'), url = find('url'), key = find('key');
  const feedback = find('feedback'), apply = find('apply'), reset = find('reset'), test = find('test'), discard = find('discard');
  const list = find('list'), options = find('options'), tip = find('tip');
  const lifecycle = new AbortController();
  const { signal } = lifecycle;
  let busy = false, dirty = false, receipt, expiryTimer, baseline;
  const profile = () => state.profiles.find(item => item.provider === provider.value);
  for (const item of state.profiles) provider.add(new Option(names[item.provider], item.provider));
  const defaultMessage = 'Lần thử chỉ gửi một câu ngắn, có thể tính phí. Kiểm tra thành công để mở nút Áp dụng.';
  function message(text, kind = '') {
    feedback.dataset.kind = kind;
    feedback.textContent = text;
  }
  function updateButtons() {
    apply.disabled = busy || !receipt;
    test.disabled = reset.disabled = discard.disabled = busy;
    discard.hidden = !dirty;
    form.querySelector('fieldset').disabled = busy;
    form.setAttribute('aria-busy', String(busy));
  }
  function keyHint() {
    const item = profile();
    const reuse = item.keySource !== 'none' && cleanRoot(url.value) === item.baseUrl;
    key.required = !reuse;
    key.placeholder = reuse ? 'Để trống để giữ khóa hiện tại' : 'Nhập khóa của dịch vụ này';
    panel.querySelector('#key-state').textContent = !reuse ? 'Bắt buộc' : item.keySource === 'saved' ? 'Đã lưu' : 'Từ môi trường';
    panel.querySelector('#key-tip').textContent = reuse ? 'Nhập khóa mới nếu muốn thay. Khóa đã lưu luôn được ẩn.'
      : 'Khóa được mã hóa khi lưu và chỉ dùng cho địa chỉ này.';
  }
  function clearOptions() {
    options.replaceChildren();
    options.hidden = true;
    tip.textContent = 'Nhập mã thủ công hoặc tải danh sách từ nhà cung cấp.';
  }
  function fill() {
    clearOptions();
    const item = profile();
    const isBridge = item.provider === 'agy-bridge' || item.provider === 'claude-bridge' || item.provider === 'codex-bridge';
    const isClaude = item.provider === 'claude-api';
    const direct = item.provider === 'gemini-api' || isBridge, openai = item.provider === 'openai-compatible';
    model.value = item.model || (item.provider === 'agy-bridge' ? 'gemini-4-hydrogen-low' : (isClaude || item.provider === 'claude-bridge') ? 'sonnet' : item.provider === 'codex-bridge' ? 'default' : '');
    model.placeholder = openai ? 'Mã model hoặc nhà cung cấp/model' : (isClaude || item.provider === 'claude-bridge') ? 'sonnet' : item.provider === 'codex-bridge' ? 'default (tự chọn theo tài khoản ChatGPT)' : 'Mã model Gemini';
    url.value = item.baseUrl || (isClaude ? 'https://api.anthropic.com' : '');
    url.required = !direct && !isClaude;
    url.disabled = direct;
    find('url-field').hidden = direct;
    find('name-field').classList.toggle('model-wide', direct);
    url.placeholder = openai ? 'https://proxy.example/v1' : isClaude ? 'https://api.anthropic.com' : 'https://proxy.example/v1beta';
    panel.querySelector('#provider-tip').textContent = item.provider === 'codex-bridge' ? 'Kết nối OpenAI Codex CLI trên máy chủ qua host-bridge (bỏ config.toml lỗi, không cần API key).'
      : item.provider === 'claude-bridge' ? 'Kết nối Claude Code CLI trên máy chủ qua host-bridge (không cần API key).'
      : item.provider === 'agy-bridge' ? 'Kết nối Antigravity CLI (agy) trên máy chủ qua host-bridge (không cần API key).'
      : isClaude ? 'Anthropic Messages API (hoặc Claude proxy) với khóa x-api-key.'
      : direct ? 'Khóa Google AI Studio · ' + new URL(item.baseUrl).host
      : openai ? 'Chat Completions với khóa Bearer, kể cả proxy Gemini.'
      : 'Giao thức generateContent với khóa x-goog-api-key.';
    const guides = {
      'agy-bridge': [
        'Đảm bảo daemon đang chạy trên máy host: <code>npm run host-bridge</code> (cổng <code>18923</code>).',
        'Nếu gặp lỗi xác thực hoặc hết phiên: đăng nhập lại Antigravity CLI (<code>agy</code>) trên máy host.',
        'Model gợi ý: <code>gemini-4-hydrogen-low</code>, <code>gemini-4-hydrogen-medium</code>, <code>gemini-4-hydrogen-high</code>.',
      ],
      'codex-bridge': [
        'Đảm bảo daemon đang chạy trên máy host: <code>npm run host-bridge</code> (cổng <code>18923</code>).',
        'Host-bridge tự truyền <code>--ignore-user-config --ignore-rules --ephemeral --sandbox read-only -o &lt;tmp&gt;</code> để tránh model mặc định không hợp lệ và trả output sạch.',
        'Model gợi ý: để <code>default</code> (tự chọn theo tài khoản ChatGPT) hoặc nhập rõ <code>gpt-6-astra</code>.',
      ],
      'claude-bridge': [
        '<strong>Lưu ý:</strong> dùng <code>claude.exe</code> (Claude Code CLI), <strong>không</strong> nối trực tiếp app Claude Desktop GUI.',
        'Đảm bảo daemon đang chạy trên máy host: <code>npm run host-bridge</code> (cổng <code>18923</code>).',
        'Nếu báo lỗi OAuth / hết phiên: mở PowerShell chạy <code>claude auth login</code> (hoặc <code>claude</code> → <code>/login</code>).',
        'Dùng alias mới: <code>sonnet</code>, <code>opus</code>, <code>haiku</code> (tránh <code>claude-sonnet-4-20250514</code> đã ngừng hỗ trợ).',
      ],
      'claude-api': [
        'Lấy API key từ <code>console.anthropic.com</code> → <em>API Keys</em>.',
        'Mặc định gọi <code>https://api.anthropic.com</code>. Nếu dùng proxy tương thích Anthropic, điền Base URL riêng.',
        'Model gợi ý: <code>claude-sonnet-4-5</code> hoặc <code>claude-opus-4-5</code>.',
      ],
      'gemini-api': [
        'Tạo khóa miễn phí/trả phí tại Google AI Studio (<code>aistudio.google.com/apikey</code>).',
        'Dán API key vào ô trên rồi bấm <strong>Tải danh sách model</strong> hoặc <strong>Kiểm tra kết nối</strong>.',
      ],
      'gemini-proxy': [
        'Điền Base URL kết thúc bằng <code>/v1beta</code> (bỏ phần <code>/models/…</code>).',
        'Nếu bot chạy trong Docker còn proxy chạy trên máy chủ, thay <code>localhost</code> bằng <code>host.docker.internal</code>.',
      ],
      'openai-compatible': [
        'Điền Base URL kết thúc bằng <code>/v1</code> (bỏ <code>/chat/completions</code>).',
        'Nhập Bearer API key từ OpenAI hoặc proxy tương thích (OpenRouter, LiteLLM, vLLM…).',
        'Nếu proxy ở máy host và bot ở Docker, dùng <code>host.docker.internal</code> thay cho <code>localhost</code>.',
      ],
    };
    let guideBox = panel.querySelector('#provider-guide');
    if (!guideBox) {
      guideBox = document.createElement('details');
      guideBox.id = 'provider-guide';
      guideBox.className = 'ch-guide';
      guideBox.style.marginTop = '12px';
      const scopeNote = panel.querySelector('.model-scope');
      if (scopeNote) scopeNote.before(guideBox);
      else form.append(guideBox);
    }
    const steps = guides[item.provider] || [];
    guideBox.hidden = steps.length === 0;
    guideBox.open = isBridge;
    guideBox.innerHTML = `<summary>📖 Hướng dẫn cấu hình &amp; đăng nhập (${item.provider})</summary><ol>${steps.map(s => `<li>${s}</li>`).join('')}</ol>`;
    key.required = !isBridge;
    key.disabled = isBridge;
    key.closest('.field').hidden = isBridge;
    panel.querySelector('#url-tip').textContent = (openai ? 'Thường kết thúc bằng /v1. Bỏ /chat/completions.'
      : 'Thường kết thúc bằng /v1beta. Bỏ phần /models/…') +
      ' Nếu bot chạy trong Docker và proxy trên máy chủ, dùng host.docker.internal thay cho localhost.';
    key.value = '';
    keyHint();
  }
  function renderState() {
    find('source').classList.toggle('model-warning', state.source === 'error');
    find('source').textContent = state.source === 'error' ? 'Cần kiểm tra' : state.source === 'admin'
      ? 'Đang dùng · Đã lưu trong quản trị' : 'Đang dùng · Cấu hình khởi động';
    find('active').textContent = state.active ? readable(state.active) : 'Tạm dừng gọi model';
    const activeProfile = state.profiles.find(item => item.provider === state.active?.provider);
    find('address').textContent = !state.active ? 'Không đọc được cấu hình đã lưu. Chọn lại dịch vụ hoặc khôi phục mặc định.'
      : activeProfile?.baseUrl || 'Theo thiết lập của bot khi khởi động';
    panel.querySelector('#image-service').textContent = 'Dịch vụ tạo ảnh vẫn là ' + state.imageProvider + '. Model mới cần hỗ trợ đọc ảnh để kiểm tra ảnh đã tạo.';
    reset.hidden = state.source === 'startup';
    reset.title = 'Dùng lại ' + readable(state.startup);
    provider.value = (activeProfile ?? state.profiles[0]).provider;
    fill();
    baseline = [provider.value, model.value, url.value];
    dirty = false;
    invalidate();
  }
  function invalidate() {
    clearTimeout(expiryTimer);
    receipt = undefined;
    message(defaultMessage);
    updateButtons();
  }
  function edited() {
    dirty = Boolean(key.value) || [provider.value, model.value, url.value].some((value, index) => value !== baseline[index]);
    invalidate();
  }
  provider.addEventListener('change', () => { fill(); edited(); });
  url.addEventListener('input', () => { key.value = ''; clearOptions(); keyHint(); edited(); });
  key.addEventListener('input', () => { clearOptions(); edited(); });
  model.addEventListener('input', () => { options.value = model.value; edited(); });
  options.addEventListener('change', () => {
    if (!options.value) return;
    model.value = options.value;
    edited();
  });
  discard.addEventListener('click', () => { renderState(); provider.focus(); });

  async function submit(action) {
    if (busy || (action === 'apply' && !receipt)) return;
    const payload = { action, revision: state.revision };
    if (action === 'test' || action === 'list') {
      if (!url.reportValidity() || !key.reportValidity()) return;
      payload.draft = { provider: provider.value, baseUrl: cleanRoot(url.value) };
      if (action === 'test') {
        if (!form.reportValidity()) return;
        invalidate();
        payload.draft.model = model.value.trim();
      }
      if (key.value.trim()) payload.draft.apiKey = key.value.trim();
    } else if (action === 'reset') {
      if (!confirm('Khôi phục ' + readable(state.startup) + '? Các cấu hình và khóa đã lưu tại đây sẽ bị xóa. Thiết lập riêng của từng nhóm sẽ hoạt động lại.')) return;
    } else {
      payload.receipt = receipt;
      if (!confirm('Áp dụng ' + model.value.trim() + ' cho tất cả nhóm, chat quản trị và tác vụ AI chạy nền? Dữ liệu dùng để trả lời sẽ được gửi tới ' + cleanRoot(url.value) + '.')) return;
    }
    busy = true;
    updateButtons();
    if (action === 'list') {
      clearOptions();
      tip.textContent = 'Đang tải danh sách model…';
    }
    else message(action === 'test' ? 'Đang chờ model trả lời…' : 'Đang lưu cấu hình…');
    try {
      const response = await fetch('/api/config/model', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify(payload), signal,
      });
      const result = await response.json();
      if (signal.aborted) return;
      if (!response.ok) {
        if (response.status === 409 || response.status === 401) invalidate();
        if (action === 'list') tip.textContent = result.error || 'Không tải được danh sách. Nhập mã model thủ công.';
        else message(result.error || 'Không thể cập nhật cấu hình.', 'error');
        return;
      }
      if (action === 'list') {
        options.replaceChildren(new Option('Chọn trong ' + result.models.length + ' model…', ''));
        for (const id of result.models) options.add(new Option(id, id));
        if (result.models.includes(model.value)) options.value = model.value;
        options.hidden = false;
        tip.textContent = 'Đã tải ' + result.models.length + ' model. Chọn trong danh sách hoặc nhập mã khác ở ô phía trên.';
      } else if (action === 'test') {
        receipt = result.receipt;
        message('Kết nối thành công · ' + result.durationMs.toLocaleString('vi-VN') + ' ms. Đã thử văn bản. Bấm Áp dụng để lưu trong vòng 5 phút.', 'ok');
        expiryTimer = setTimeout(() => { invalidate(); message('Kết quả đã hết hạn. Vui lòng kiểm tra lại kết nối.'); }, Math.max(0, result.expires - Date.now()));
      } else {
        state = result.settings;
        renderState();
        message(action === 'reset' ? 'Đã khôi phục cấu hình khởi động.' : 'Đã lưu. Lượt mới sẽ dùng ' + readable(state.active) + '.', 'ok');
      }
    } catch {
      if (action === 'list') tip.textContent = 'Không tải được danh sách. Nhập mã model thủ công.';
      else if (!signal.aborted) message('Mất kết nối với trang quản trị. Làm mới để kiểm tra cấu hình đang dùng.', 'error');
    } finally {
      busy = false;
      updateButtons();
      if (action === 'list' && !options.hidden) options.focus();
    }
  }
  list.addEventListener('click', () => void submit('list'));
  form.addEventListener('submit', event => { event.preventDefault(); void submit('test'); });
  apply.addEventListener('click', () => void submit('apply'));
  reset.addEventListener('click', () => void submit('reset'));
  renderState();
  const routingRoot = root.querySelector('#stage-routing');
  if (routingRoot) {
    void (async () => {
      try {
        const res = await fetch('/api/config/routing', { credentials: 'same-origin' });
        if (!res.ok) return;
        let routing = await res.json();
        const renderRouting = (msgText = '', msgKind = '') => {
          const cfg = routing.config;
          const opts = (selected, allowEmpty = false) => {
            const items = allowEmpty ? [`<option value="">-- Không dùng fallback --</option>`] : [];
            for (const p of routing.providers) {
              items.push(`<option value="${esc(p.id)}" ${p.id === selected ? 'selected' : ''}>${esc(p.label)} (${esc(p.id)})</option>`);
            }
            return items.join('');
          };
          routingRoot.innerHTML = `<div style="border:1px solid var(--line);border-radius:12px;padding:16px;background:var(--surface)">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:12px">
              <div><h2 style="margin:0">Điều phối đa Provider theo Khâu (Stage Routing)</h2><p class="note" style="margin:4px 0 0">Bật/tắt từng provider độc lập và chọn model riêng cho từng khâu xử lý (áp dụng ngay, không cần restart).</p></div>
              <label style="display:flex;align-items:center;gap:8px;font-weight:600"><input type="checkbox" id="sr-enabled" ${cfg.enabled ? 'checked' : ''}> Kích hoạt Stage Routing</label>
            </div>
            <h3 style="margin:12px 0 8px">1. Danh sách Provider (Pool)</h3>
            <div class="table-wrap"><table><thead><tr><th>Bật</th><th>Provider</th><th>Model mặc định</th><th>URL gốc (nếu cần)</th><th>Trạng thái</th><th>Thử</th></tr></thead><tbody>
              ${routing.providers.map((p, idx) => `<tr data-sr-provider="${esc(p.id)}">
                <td><input type="checkbox" data-sr-p-enabled="${idx}" ${p.enabled ? 'checked' : ''}></td>
                <td><strong>${esc(p.label)}</strong><br><small class="note">${esc(p.id)}</small></td>
                <td><input type="text" data-sr-p-model="${idx}" value="${esc(p.model)}" style="min-width:170px"></td>
                <td><input type="text" data-sr-p-url="${idx}" value="${esc(p.baseUrl)}" placeholder="Mặc định" style="min-width:200px"></td>
                <td><span class="note">${esc(p.sourceHint)}</span></td>
                <td><button type="button" class="btn" data-sr-test="${idx}">Test</button></td>
              </tr>`).join('')}
            </tbody></table></div>
            <h3 style="margin:16px 0 8px">2. Phân công Provider theo Khâu</h3>
            <div class="table-wrap"><table><thead><tr><th>Khâu xử lý</th><th>Provider chính (Primary)</th><th>Dự phòng (Fallback)</th></tr></thead><tbody>
              ${routing.stages.map(s => `<tr>
                <td><strong>${esc(s.title)}</strong><br><small class="note">${esc(s.desc)}</small></td>
                <td><select data-sr-s-primary="${esc(s.id)}">${opts(s.primaryId, false)}</select></td>
                <td><select data-sr-s-fallback="${esc(s.id)}">${opts(s.fallbackId, true)}</select></td>
              </tr>`).join('')}
            </tbody></table></div>
            <div style="display:flex;gap:10px;align-items:center;margin-top:12px">
              <button type="button" class="btn btn-primary" id="sr-save">Lưu điều phối đa Provider</button>
              <span id="sr-status" class="note" role="status" style="${msgKind === 'err' ? 'color:#d93025' : ''}">${esc(msgText)}</span>
            </div>
          </div>`;
          const collectConfig = () => {
            const providers = routing.providers.map((p, idx) => ({
              id: p.id,
              label: p.label,
              enabled: Boolean(routingRoot.querySelector(`[data-sr-p-enabled="${idx}"]`)?.checked),
              model: routingRoot.querySelector(`[data-sr-p-model="${idx}"]`)?.value.trim() || p.model,
              baseUrl: routingRoot.querySelector(`[data-sr-p-url="${idx}"]`)?.value.trim() || '',
            }));
            const stages = {};
            for (const s of routing.stages) {
              stages[s.id] = {
                primaryId: routingRoot.querySelector(`[data-sr-s-primary="${s.id}"]`)?.value || s.primaryId,
                fallbackId: routingRoot.querySelector(`[data-sr-s-fallback="${s.id}"]`)?.value || '',
              };
            }
            return {
              version: 1,
              enabled: Boolean(routingRoot.querySelector('#sr-enabled')?.checked),
              providers,
              stages,
            };
          };
          routingRoot.querySelector('#sr-save')?.addEventListener('click', async () => {
            const st = routingRoot.querySelector('#sr-status');
            if (st) st.textContent = 'Đang lưu...';
            try {
              const r = await fetch('/api/config/routing', {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ config: collectConfig() }),
              });
              const dataRes = await r.json();
              if (!r.ok) throw new Error(dataRes.error || 'Lưu thất bại');
              routing = dataRes;
              renderRouting('✅ Đã lưu & áp dụng ngay!');
            } catch (e) {
              if (st) st.textContent = '❌ ' + (e?.message || 'Lỗi lưu cấu hình');
            }
          });
          routingRoot.querySelectorAll('[data-sr-test]').forEach(btn => {
            btn.addEventListener('click', async () => {
              const idx = Number(btn.getAttribute('data-sr-test'));
              const cfgNow = collectConfig();
              const prov = cfgNow.providers[idx];
              const st = routingRoot.querySelector('#sr-status');
              if (st) st.textContent = `Đang kiểm tra ${prov.label}...`;
              btn.disabled = true;
              try {
                const r = await fetch('/api/config/routing', {
                  method: 'POST',
                  credentials: 'same-origin',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ action: 'test', provider: prov }),
                });
                const dataRes = await r.json();
                if (!r.ok) throw new Error(dataRes.error || 'Kiểm tra thất bại');
                if (st) st.textContent = `✅ ${prov.label} OK (${dataRes.durationMs} ms)`;
              } catch (e) {
                if (st) st.textContent = `❌ ${prov.label}: ${e?.message || 'Lỗi kết nối'}`;
              } finally {
                btn.disabled = false;
              }
            });
          });
        };
        renderRouting();
      } catch {
        // Ignore if endpoint unavailable
      }
    })();
  }
  window.addEventListener('beforeunload', event => {
    if (dirty || busy) { event.preventDefault(); event.returnValue = true; }
  }, { signal });
  const stop = () => { lifecycle.abort(); clearTimeout(expiryTimer); key.value = ''; };
  const chRoot = root.querySelector('#channels-overview');
  if (chRoot) {
    void (async () => {
      try {
        const res = await fetch('/api/config/channels', { credentials: 'same-origin' });
        if (!res.ok) return;
        const info = await res.json();
        const rows = (info.channels || []).map(c => `<tr>
          <td><strong>${esc(c.platform)}</strong></td>
          <td><code>${esc(c.accountId)}</code></td>
          <td>${c.mode === 'isolated' ? 'Cô lập (channels/)' : 'Tương thích cũ (legacy)'}</td>
          <td class="number">${esc(c.groupCount)}</td>
          <td class="number">${esc(c.memberCount)}</td>
        </tr>`).join('');
        chRoot.innerHTML = `<div style="border:1px solid var(--line);border-radius:12px;padding:16px;background:var(--surface)">
          <h2 style="margin:0 0 6px">Kênh &amp; Tài khoản (Multi-Channel Isolation)</h2>
          <p class="note" style="margin:0 0 10px">Mỗi cặp <code>(platform, accountId)</code> được cô lập dữ liệu riêng. Tri thức chung dùng tại <code>${esc(info.sharedDir || '')}</code>. Để chuyển dữ liệu cũ sang cấu trúc cô lập, chạy <code>npm run migrate:tenants</code> (preview) hoặc <code>npm run migrate:tenants -- --apply</code>.</p>
          <div class="table-wrap"><table><thead><tr><th>Nền tảng</th><th>Account / Bot ID</th><th>Chế độ lưu trữ</th><th>Số nhóm</th><th>Số thành viên</th></tr></thead><tbody>${rows || '<tr><td colspan="5" class="note">Chưa có kênh nào được phát hiện.</td></tr>'}</tbody></table></div>
        </div>`;
      } catch {
        // Ignore if endpoint unavailable
      }
    })();
  }
  const tgRoot = root.querySelector('#telegram-settings');
  if (tgRoot) {
    void (async () => {
      try {
        const res = await fetch('/api/config/telegram', { credentials: 'same-origin' });
        if (!res.ok) return;
        let tg = await res.json();
        const renderTg = (statusMsg = '', isErr = false) => {
          tgRoot.innerHTML = `<div style="border:1px solid var(--line);border-radius:12px;padding:16px;background:var(--surface)">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:12px">
              <div><h2 style="margin:0">Cấu hình Telegram (Bot & Tài khoản MTProto)</h2><p class="note" style="margin:4px 0 0">Lưu an toàn vào <code>${esc(tg.filePath)}</code> (để trống ô mật nếu muốn giữ nguyên khóa cũ). Cần restart container sau khi đổi Bot/Tài khoản.</p></div>
              ${tg.hasOverrideFile ? '<button type="button" class="btn btn-ghost" id="tg-reset">Khôi phục từ .env</button>' : ''}
            </div>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px;margin-bottom:12px">
              <div class="field"><label for="tg-token">Bot Token <span class="note">(${esc(tg.botTokenHint)})</span></label>
                <input id="tg-token" type="password" autocomplete="new-password" placeholder="Để trống để giữ nguyên token hiện tại">
              </div>
              <div class="field"><label for="tg-wake">Tên gọi Bot (BOT_WAKE_NAME)</label>
                <input id="tg-wake" type="text" value="${esc(tg.botWakeName)}">
              </div>
              <div class="field"><label for="tg-owners">Owner Telegram IDs (cách nhau dấu phẩy)</label>
                <input id="tg-owners" type="text" value="${esc(tg.ownerTelegramIds)}" placeholder="vd: 123456789">
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:8px;margin:10px 0 8px">
              <input id="tg-mtproto" type="checkbox" ${tg.mtprotoEnabled ? 'checked' : ''}>
              <label for="tg-mtproto"><strong>Bật tài khoản Telegram MTProto (Observer / Sync lịch sử / Tải Media)</strong></label>
            </div>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px;margin-bottom:12px">
              <div class="field"><label for="tg-api-id">TELEGRAM_API_ID</label>
                <input id="tg-api-id" type="text" value="${esc(tg.telegramApiId)}" placeholder="vd: 12345678">
              </div>
              <div class="field"><label for="tg-api-hash">TELEGRAM_API_HASH <span class="note">(${tg.hasApiHash ? 'Đã lưu' : 'Chưa có'})</span></label>
                <input id="tg-api-hash" type="password" autocomplete="new-password" placeholder="Để trống để giữ nguyên">
              </div>
              <div class="field"><label for="tg-session">TELEGRAM_SESSION_STRING <span class="note">(${tg.hasSessionString ? 'Đã lưu' : 'Chưa có'})</span></label>
                <input id="tg-session" type="password" autocomplete="new-password" placeholder="Để trống để giữ nguyên">
              </div>
            </div>
            <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
              <button type="button" class="btn" id="tg-test">Kiểm tra Bot Token</button>
              <button type="button" class="btn btn-primary" id="tg-save">Lưu cấu hình Telegram</button>
              <span id="tg-status" class="note" role="status" style="${isErr ? 'color:#d93025' : ''}">${esc(statusMsg)}</span>
            </div>
            <details style="margin-top:14px">
              <summary style="cursor:pointer;font-weight:600">📖 Hướng dẫn tạo Bot, lấy API ID/Hash và Session String</summary>
              <ol class="note" style="line-height:1.7;margin:8px 0 0;padding-left:20px">
                <li><strong>Tạo / đổi Bot Token:</strong> Mở Telegram tìm <code>@BotFather</code> → gõ <code>/newbot</code> (hoặc <code>/mybots</code> → chọn bot → <code>API Token</code> → <code>Revoke</code> để đổi token mới). Dán vào ô <em>Bot Token</em> rồi bấm <strong>Kiểm tra Bot Token</strong>.</li>
                <li><strong>Lấy Owner Telegram ID:</strong> Nhắn <code>/start</code> cho <code>@userinfobot</code> để lấy dãy số ID cá nhân, điền vào ô <em>Owner Telegram IDs</em>.</li>
                <li><strong>Lấy API_ID &amp; API_HASH:</strong> Truy cập <code>https://my.telegram.org</code> → đăng nhập số điện thoại tài khoản Telegram → chọn <em>API development tools</em> → tạo App mới để copy <code>App api_id</code> và <code>App api_hash</code>.</li>
                <li><strong>Tạo Session String (MTProto):</strong> Trên máy host (Windows PowerShell) tại thư mục dự án, chạy lệnh <code>npm run auth:observer</code> → nhập SĐT &amp; mã OTP Telegram để lấy chuỗi session rồi dán vào <em>TELEGRAM_SESSION_STRING</em>.</li>
                <li><strong>Áp dụng thay đổi:</strong> Sau khi bấm <em>Lưu cấu hình Telegram</em>, chạy <code>docker compose restart bot</code> để bot và MTProto khởi động lại bằng thông tin mới.</li>
              </ol>
            </details>
          </div>`;
          const getPayload = () => ({
            telegramBotToken: tgRoot.querySelector('#tg-token')?.value.trim() || undefined,
            botWakeName: tgRoot.querySelector('#tg-wake')?.value.trim() || undefined,
            ownerTelegramIds: tgRoot.querySelector('#tg-owners')?.value.trim() ?? '',
            mtprotoEnabled: Boolean(tgRoot.querySelector('#tg-mtproto')?.checked),
            telegramApiId: tgRoot.querySelector('#tg-api-id')?.value.trim() || undefined,
            telegramApiHash: tgRoot.querySelector('#tg-api-hash')?.value.trim() || undefined,
            telegramSessionString: tgRoot.querySelector('#tg-session')?.value.trim() || undefined,
          });
          tgRoot.querySelector('#tg-test')?.addEventListener('click', async () => {
            const st = tgRoot.querySelector('#tg-status');
            if (st) st.textContent = 'Đang kiểm tra Bot Token với Telegram API...';
            try {
              const r = await fetch('/api/config/telegram', {
                method: 'POST', credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'test', telegramBotToken: tgRoot.querySelector('#tg-token')?.value.trim() || undefined }),
              });
              const d = await r.json();
              if (!r.ok || !d.ok) throw new Error(d.error || 'Token không hợp lệ');
              if (st) st.textContent = `✅ Token hợp lệ: @${d.username} (${d.firstName}, ID ${d.botId})`;
            } catch (e) {
              if (st) st.textContent = '❌ ' + (e?.message || 'Lỗi kiểm tra token');
            }
          });
          tgRoot.querySelector('#tg-save')?.addEventListener('click', async () => {
            const st = tgRoot.querySelector('#tg-status');
            if (st) st.textContent = 'Đang lưu...';
            try {
              const r = await fetch('/api/config/telegram', {
                method: 'POST', credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(getPayload()),
              });
              const d = await r.json();
              if (!r.ok) throw new Error(d.error || 'Lưu thất bại');
              tg = d.settings;
              renderTg('✅ Đã lưu! Chạy `docker compose restart bot` để áp dụng Bot/Tài khoản mới.');
            } catch (e) {
              if (st) st.textContent = '❌ ' + (e?.message || 'Lỗi lưu cấu hình');
            }
          });
          tgRoot.querySelector('#tg-reset')?.addEventListener('click', async () => {
            try {
              const r = await fetch('/api/config/telegram', {
                method: 'POST', credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'reset' }),
              });
              const d = await r.json();
              if (!r.ok) throw new Error(d.error || 'Không thể khôi phục');
              tg = d.settings;
              renderTg('✅ Đã khôi phục dùng lại biến .env (cần restart container).');
            } catch (e) {
              renderTg('❌ ' + (e?.message || 'Lỗi khôi phục'), true);
            }
          });
        };
        renderTg();
      } catch {
        // Ignore if endpoint unavailable
      }
    })();
  }
  stop.hasChanges = () => dirty || busy;
  return stop;
}
