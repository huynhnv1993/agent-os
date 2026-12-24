const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const SAMPLE_SANDBOX_CODE = `function run(input) {
  const revenue = Number(input.revenue || 0);
  const cost = Number(input.cost || 0);
  if (revenue <= 0) return 0;
  return Number((((revenue - cost) / revenue) * 100).toFixed(2));
}`;

const SAMPLE_SANDBOX_INPUT = JSON.stringify({ revenue: 100, cost: 60 }, null, 2);
const SAMPLE_SANDBOX_TESTS = JSON.stringify(
  [{ name: "Tinh bien loi nhuan %", input: { revenue: 100, cost: 60 }, expected: 40 }],
  null,
  2,
);

const SAMPLE_DSL_JSON = JSON.stringify(
  {
    mode: "formula_pipeline",
    steps: [{ output: "margin_pct", expr: "(revenue - cost) * 100 / revenue", unit: "%" }],
    primaryOutput: "margin_pct",
    testCases: [{ name: "co_ban", input: { revenue: 100, cost: 60 }, expected: 40, tolerance: 0.01 }],
  },
  null,
  2,
);

const STATUS_META = {
  active: { label: "Đang bật cho bot", cls: "fg-pill-ok" },
  tested: { label: "Đã qua kiểm thử", cls: "fg-pill-info" },
  draft: { label: "Bản nháp", cls: "fg-pill-muted" },
  disabled: { label: "Đã tắt", cls: "fg-pill-muted" },
  rejected: { label: "Đã từ chối", cls: "fg-pill-err" },
};

export async function mountForgeView(container) {
  container.innerHTML = `<div class="loading"><div class="skeleton wide"></div><div class="skeleton tall"></div></div>`;

  let overview = { tools: [], domains: [], cognitiveAssets: [], counts: { tools: 0, activeTools: 0, domains: 0, cognitiveAssets: 0 } };
  let selectedId = null;
  let newTier = "sandbox";
  let secReport = null;
  let tryResult = null;
  let lastNotice = null;
  let selectedDomainId = null;
  let domainDetail = null;
  let domainNotice = null;

  const postJson = async (url, body) => {
    const r = await fetch(url, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || "Thao tác thất bại.");
    return d;
  };

  const load = async () => {
    const r = await fetch("/api/forge/assets", { credentials: "same-origin" });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || "Không tải được danh sách công cụ.");
    overview = d;
    if (selectedId && selectedId !== "__new__" && !overview.tools.some((t) => t.id === selectedId)) {
      selectedId = null;
    }
    render();
  };

  const render = () => {
    const current = overview.tools.find((t) => t.id === selectedId) || null;
    const isNew = selectedId === "__new__";
    const activeTier = isNew ? newTier : (current?.tier || "sandbox");
    const parsedPayload = (() => {
      if (!current) return null;
      try { return JSON.parse(current.payloadJson); } catch { return null; }
    })();

    const defaultCode = isNew ? SAMPLE_SANDBOX_CODE : (parsedPayload?.code || SAMPLE_SANDBOX_CODE);
    const defaultDsl = isNew ? SAMPLE_DSL_JSON : (current?.payloadJson || SAMPLE_DSL_JSON);
    const defaultTests = isNew
      ? SAMPLE_SANDBOX_TESTS
      : JSON.stringify(parsedPayload?.testCases ?? [], null, 2);

    const securityHtml = secReport
      ? `<div class="fg-sec-grid">
          ${secReport
            .map(
              (c) => `<div class="fg-sec-item ${c.passed ? "is-pass" : "is-fail"}">
                <div class="fg-sec-top"><strong>${c.passed ? "✓ Đạt" : "✕ Lỗi"}</strong><span>${esc(c.durationMs)} ms</span></div>
                <div class="fg-sec-name">${esc(c.name)}</div>
                <div class="fg-sec-detail">${esc(c.detail)}</div>
              </div>`,
            )
            .join("")}
        </div>`
      : `<p class="fg-muted">Bấm nút bên cạnh để chạy trực tiếp 4 bài kiểm tra cô lập (tính toán thuần, chặn <code>process.env</code>, chặn đọc file, ngắt vòng lặp vô tận).</p>`;

    const toolsListHtml = overview.tools.length
      ? overview.tools
          .map((t) => {
            const st = STATUS_META[t.status] || { label: t.status, cls: "fg-pill-muted" };
            const active = selectedId === t.id;
            return `<button type="button" class="fg-tool-row ${active ? "is-active" : ""}" data-fg-select="${esc(t.id)}">
              <div class="fg-tool-main">
                <strong>${esc(t.name)}</strong>
                <small>${esc(t.description || t.id)}</small>
              </div>
              <div class="fg-tool-meta">
                <span class="fg-pill fg-pill-muted">${t.tier === "sandbox" ? "Hàm JS Sandbox" : "Công thức DSL"}</span>
                <span class="fg-pill ${st.cls}">${esc(st.label)}</span>
                <span class="fg-ver">v${esc(t.version)}</span>
              </div>
            </button>`;
          })
          .join("")
      : `<div class="fg-empty">
          <strong>Chưa có công cụ tự tạo nào</strong>
          <p>Bạn có thể bấm <b>+ Tạo công cụ mới</b> ở góc phải, hoặc nhắn trong Telegram để bot tự đề xuất (chỉ bật khi test đạt 100% và được bạn đồng ý).</p>
        </div>`;

    const editorHtml =
      current || isNew
        ? `<section class="fg-card fg-editor">
            <div class="fg-card-head">
              <div>
                <h2>${isNew ? "Tạo công cụ mới" : esc(current.name)}</h2>
                <p>${isNew ? "Làm theo 3 bước: Chọn loại → Viết hàm & test → Chạy thử và bật cho bot dùng." : `Phiên bản v${esc(current.version)} · Phạm vi: ${esc(current.scope)}`}</p>
              </div>
              <button type="button" class="btn btn-ghost" data-fg-close>Đóng</button>
            </div>

            <div class="fg-form-grid">
              <label class="fg-field">
                <span>Tên dễ hiểu</span>
                <input id="fg-name" type="text" value="${esc(isNew ? "Tính biên lợi nhuận (%)" : current.name)}" placeholder="Ví dụ: Tính biên lợi nhuận (%)" />
              </label>
              <label class="fg-field">
                <span>Mã định danh (không dấu)</span>
                <input id="fg-id" type="text" value="${esc(isNew ? "tinh_bien_loi_nhuan" : current.id)}" ${isNew ? "" : "readonly"} placeholder="vd: tinh_bien_loi_nhuan" />
              </label>
              <label class="fg-field">
                <span>Loại công cụ</span>
                <select id="fg-tier" ${isNew ? "" : "disabled"}>
                  <option value="sandbox" ${activeTier === "sandbox" ? "selected" : ""}>Hàm JS chạy trong Sandbox cô lập</option>
                  <option value="dsl" ${activeTier === "dsl" ? "selected" : ""}>Công thức tính toán (DSL JSON)</option>
                </select>
              </label>
              <label class="fg-field">
                <span>Khi nào bot nên dùng? (mô tả)</span>
                <input id="fg-desc" type="text" value="${esc(isNew ? "Tính phần trăm lợi nhuận gộp từ doanh thu và chi phí." : current.description)}" placeholder="Mô tả ngắn để bot biết lúc nào cần gọi" />
              </label>
            </div>

            <label class="fg-field" style="margin-top:12px">
              <span>Bước 1 · Ghi chú cách nghĩ / giả định (để sau này đọc lại vẫn hiểu)</span>
              <textarea id="fg-reasoning" rows="2" placeholder="Ví dụ: Công thức chuẩn = (doanh thu - chi phí) / doanh thu * 100. Nếu doanh thu <= 0 trả về 0.">${esc(isNew ? "Công thức chuẩn: (revenue - cost) / revenue * 100. Nếu revenue <= 0 trả về 0." : current.reasoningMd)}</textarea>
            </label>

            <div class="fg-split">
              <div class="fg-field">
                <span>Bước 2 · ${activeTier === "sandbox" ? "Mã hàm JavaScript thuần (phải có function run(input))" : "Cấu hình công thức DSL (JSON)"}</span>
                <textarea id="fg-code" class="fg-mono" rows="10">${esc(activeTier === "sandbox" ? defaultCode : defaultDsl)}</textarea>
              </div>
              <div class="fg-field">
                <span>Bước 3 · Dữ liệu chạy thử ngay (JSON input)</span>
                <textarea id="fg-try-input" class="fg-mono" rows="4">${esc(SAMPLE_SANDBOX_INPUT)}</textarea>
                <div class="fg-inline-actions">
                  <button type="button" class="btn" data-fg-try>▶ Chạy thử ngay</button>
                  <span class="fg-muted">Không lưu DB · chạy trực tiếp trong Sandbox</span>
                </div>
                <div id="fg-try-out" class="fg-try-out ${tryResult ? (tryResult.ok ? "is-ok" : "is-err") : ""}" ${tryResult ? "" : "hidden"}>
                  ${tryResult ? `<strong>${tryResult.ok ? "Kết quả trả về" : "Bị chặn / Lỗi"} (${esc(tryResult.durationMs)} ms):</strong><pre>${esc(tryResult.ok ? JSON.stringify(tryResult.output, null, 2) : tryResult.error)}</pre>` : ""}
                </div>
              </div>
            </div>

            ${activeTier === "sandbox" ? `<label class="fg-field" style="margin-top:12px">
              <span>Bài kiểm tra tự động (JSON — bắt buộc đạt 100% mới bật được cho bot)</span>
              <textarea id="fg-tests" class="fg-mono" rows="3">${esc(defaultTests)}</textarea>
            </label>` : ""}

            ${current?.lastTestReport ? `<div class="fg-test-summary ${current.lastTestReport.total > 0 && current.lastTestReport.passed === current.lastTestReport.total ? "is-ok" : "is-err"}">
              <strong>Kết quả kiểm thử tự động: ${esc(current.lastTestReport.passed)}/${esc(current.lastTestReport.total)} đạt</strong>
              <ul>${current.lastTestReport.details.map((d) => `<li>${d.passed ? "✓" : "✕"} <b>${esc(d.name)}</b>: kỳ vọng <code>${esc(d.expected)}</code>${d.actual !== undefined ? `, thực tế <code>${esc(d.actual)}</code>` : ""}${d.error ? ` — ${esc(d.error)}` : ""}</li>`).join("")}</ul>
            </div>` : ""}

            <div class="fg-footer-actions">
              <div class="fg-btn-group">
                <button type="button" class="btn btn-primary" data-fg-save>Lưu phiên bản</button>
                ${current ? `<button type="button" class="btn" data-fg-test="${esc(current.id)}">Chạy kiểm thử</button>
                  ${current.status === "active"
                    ? `<button type="button" class="btn" data-fg-toggle="${esc(current.id)}" data-target="disabled">Tắt công cụ</button>`
                    : `<button type="button" class="btn" data-fg-toggle="${esc(current.id)}" data-target="active">Bật cho bot dùng</button>`}
                  ${current.version > 1 ? `<button type="button" class="btn btn-ghost" data-fg-rollback="${esc(current.id)}" data-ver="${esc(current.version - 1)}">Quay về v${esc(current.version - 1)}</button>` : ""}` : ""}
              </div>
              <span id="fg-status" class="fg-status ${lastNotice?.cls || ""}" role="status">${esc(lastNotice?.text || "")}</span>
            </div>
          </section>`
        : "";

    const domainsHtml = overview.domains.length
      ? `<div class="fg-domain-grid">
          ${overview.domains
            .map(
              (d) => `<button type="button" class="fg-domain-card ${selectedDomainId === d.domainId ? "is-active" : ""}" data-fg-domain="${esc(d.domainId)}">
                <div class="fg-domain-top"><strong>${esc(d.domainId)}</strong><span class="fg-pill fg-pill-muted">${esc(d.computeMode)}</span></div>
                <p>${esc(d.title)}</p>
                <small>Nguồn cào: ${esc(d.collectorPlugin)} · Phạm vi: ${esc(d.scope)}</small>
                <span class="fg-domain-cta">Xem &amp; chỉnh sửa →</span>
              </button>`,
            )
            .join("")}
        </div>
        ${domainDetail ? `<div class="fg-domain-inspector">
          <div class="fg-card-head">
            <div>
              <h3>Chi tiết domain: <code>${esc(domainDetail.domain.domainId)}</code> (v${esc(domainDetail.domain.version)})</h3>
              <p>${domainDetail.domain.scope === "shared"
                ? `Đã lưu <b>${esc(domainDetail.stats.distinctDates)} kỳ duy nhất</b> (${esc(domainDetail.stats.totalRows)} dòng thô)${domainDetail.stats.minDate ? ` · từ <b>${esc(domainDetail.stats.minDate)}</b> đến <b>${esc(domainDetail.stats.maxDate)}</b>` : ""}.`
                : "Domain riêng từng nhóm (lưu trong memory.sqlite của từng nhóm)."}</p>
            </div>
            <button type="button" class="btn btn-ghost" data-fg-domain-close>Đóng</button>
          </div>
          <div class="fg-form-grid">
            <label class="fg-field">
              <span>Tên hiển thị</span>
              <input id="dm-title" type="text" value="${esc(domainDetail.domain.title)}" />
            </label>
            <label class="fg-field">
              <span>Nguồn cào (collector plugin)</span>
              <select id="dm-plugin">
                ${["manual", "xsmb_vn", "yahoo_finance"].map((p) => `<option value="${p}" ${domainDetail.domain.collectorPlugin === p ? "selected" : ""}>${p}</option>`).join("")}
                ${!["manual", "xsmb_vn", "yahoo_finance"].includes(domainDetail.domain.collectorPlugin) ? `<option value="${esc(domainDetail.domain.collectorPlugin)}" selected>${esc(domainDetail.domain.collectorPlugin)}</option>` : ""}
              </select>
            </label>
          </div>
          <label class="fg-field">
            <span>Mô tả ngắn</span>
            <input id="dm-desc" type="text" value="${esc(domainDetail.domain.description)}" />
          </label>
          <label class="fg-field">
            <span>Từ khóa nhận diện (phân cách bằng dấu phẩy — dùng để bot tự khớp domain khi chat)</span>
            <input id="dm-keywords" type="text" value="${esc(domainDetail.domain.keywords.join(", "))}" />
          </label>
          <div class="fg-split">
            <label class="fg-field">
              <span>Phương pháp chuẩn (hướng dẫn bot phân tích)</span>
              <textarea id="dm-method" rows="4">${esc(domainDetail.domain.methodologyMd)}</textarea>
            </label>
            <label class="fg-field">
              <span>Lưu ý tránh sai (mỗi dòng 1 ý)</span>
              <textarea id="dm-pitfalls" rows="4">${esc(domainDetail.domain.pitfalls.join("\n"))}</textarea>
            </label>
          </div>
          ${domainDetail.stats.recent.length ? `<div class="fg-recent-box">
            <strong>5 bản ghi dữ liệu gần nhất</strong>
            <ul>${domainDetail.stats.recent.map((r) => `<li><code>${esc(r.obsDate)}</code> · <b>${esc(r.entityKey)}</b> · <span class="fg-muted">${esc(r.summary)}${r.summary.length >= 140 ? "…" : ""}</span></li>`).join("")}</ul>
          </div>` : ""}
          <div class="fg-footer-actions">
            <button type="button" class="btn btn-primary" data-fg-domain-save="${esc(domainDetail.domain.domainId)}">Lưu cấu hình domain</button>
            <span class="fg-status ${domainNotice?.cls || ""}" role="status">${esc(domainNotice?.text || "")}</span>
          </div>
        </div>` : ""}`
      : `<p class="fg-muted">Chưa có domain nào.</p>`;

    const existingSubnav = container.querySelector("#view-subnav");
    container.innerHTML = `
      <div class="fg-page">
        <div class="fg-header">
          <div>
            <h1>Công cụ &amp; Công thức</h1>
            <p>Nơi tạo, chạy thử an toàn trong <b>Sandbox cô lập</b> và duyệt các công cụ bot có thể tự tái sử dụng.</p>
          </div>
          <button type="button" class="btn btn-primary" data-fg-new>+ Tạo công cụ mới</button>
        </div>

        <div class="fg-flow">
          <div><b>1. Đề xuất</b><span>Từ trang này hoặc chat Telegram</span></div>
          <div><b>2. Chạy thử Sandbox</b><span>Tách khỏi mạng, file &amp; khóa bí mật</span></div>
          <div><b>3. Duyệt &amp; Bật</b><span>Bot Owner đồng ý là dùng ngay</span></div>
        </div>

        <section class="fg-card">
          <div class="fg-card-head">
            <div>
              <h2>Kiểm chứng an toàn Sandbox trực tiếp</h2>
              <p>Xác nhận trực tiếp trên server <code>agent-os</code> rằng mã JS tự sinh không thể đọc mật khẩu hay làm treo bot.</p>
            </div>
            <button type="button" class="btn" data-fg-sec-check>Chạy kiểm tra bảo mật</button>
          </div>
          ${securityHtml}
        </section>

        <section class="fg-card">
          <div class="fg-card-head">
            <div>
              <h2>Danh sách công cụ (${esc(overview.counts.activeTools)}/${esc(overview.counts.tools)} đang bật)</h2>
              <p>Chọn một công cụ để xem code, chạy thử hoặc quay về phiên bản cũ.</p>
            </div>
          </div>
          <div class="fg-tool-list">${toolsListHtml}</div>
        </section>

        ${editorHtml}

        <section class="fg-card">
          <div class="fg-card-head">
            <div>
              <h2>Dữ liệu domain đang theo dõi (${esc(overview.counts.domains)})</h2>
              <p>Các kho dữ liệu riêng để bot phân tích (xsmb, vàng, chứng khoán…).</p>
            </div>
          </div>
          ${domainsHtml}
        </section>
      </div>
    `;
    if (existingSubnav) container.prepend(existingSubnav);

    container.querySelectorAll("[data-fg-domain]").forEach((btn) =>
      btn.addEventListener("click", async () => {
        const id = btn.getAttribute("data-fg-domain");
        if (!id) return;
        selectedDomainId = id;
        domainNotice = null;
        try {
          const r = await fetch(`/api/forge/domain?id=${encodeURIComponent(id)}`, { credentials: "same-origin" });
          const d = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(d.error || "Không tải được chi tiết domain.");
          domainDetail = d;
        } catch (err) {
          domainDetail = null;
          domainNotice = { cls: "is-err", text: err?.message || "Lỗi tải domain." };
        }
        render();
      }),
    );
    container.querySelector("[data-fg-domain-close]")?.addEventListener("click", () => {
      selectedDomainId = null;
      domainDetail = null;
      domainNotice = null;
      render();
    });
    container.querySelector("[data-fg-domain-save]")?.addEventListener("click", async (ev) => {
      const domainId = ev.currentTarget.getAttribute("data-fg-domain-save");
      try {
        const title = container.querySelector("#dm-title")?.value?.trim() || "";
        const description = container.querySelector("#dm-desc")?.value?.trim() || "";
        const collectorPlugin = container.querySelector("#dm-plugin")?.value || "manual";
        const keywords = (container.querySelector("#dm-keywords")?.value || "").split(",").map((s) => s.trim()).filter(Boolean);
        const methodologyMd = container.querySelector("#dm-method")?.value ?? "";
        const pitfalls = (container.querySelector("#dm-pitfalls")?.value || "").split("\n").map((s) => s.trim()).filter(Boolean);
        await postJson("/api/forge/domain/save", { domainId, title, description, collectorPlugin, keywords, methodologyMd, pitfalls });
        domainNotice = { cls: "is-ok", text: "Đã lưu cấu hình domain." };
        const r = await fetch(`/api/forge/domain?id=${encodeURIComponent(domainId)}`, { credentials: "same-origin" });
        if (r.ok) domainDetail = await r.json();
        await load();
      } catch (err) {
        domainNotice = { cls: "is-err", text: err?.message || "Lưu thất bại." };
        render();
      }
    });
    container.querySelector("[data-fg-new]")?.addEventListener("click", () => {
      selectedId = "__new__";
      newTier = "sandbox";
      tryResult = null;
      lastNotice = null;
      render();
    });
    container.querySelector("[data-fg-close]")?.addEventListener("click", () => {
      selectedId = null;
      tryResult = null;
      lastNotice = null;
      render();
    });
    container.querySelectorAll("[data-fg-select]").forEach((btn) =>
      btn.addEventListener("click", () => {
        selectedId = btn.getAttribute("data-fg-select");
        tryResult = null;
        lastNotice = null;
        render();
      }),
    );
    container.querySelector("#fg-tier")?.addEventListener("change", (ev) => {
      newTier = ev.currentTarget.value === "dsl" ? "dsl" : "sandbox";
      tryResult = null;
      render();
    });
    container.querySelector("[data-fg-sec-check]")?.addEventListener("click", async (ev) => {
      const btn = ev.currentTarget;
      btn.disabled = true;
      btn.textContent = "Đang kiểm tra...";
      try {
        const res = await postJson("/api/forge/security-check", {});
        secReport = res.checks;
      } catch (err) {
        secReport = [{ name: "Không gọi được API kiểm tra", passed: false, durationMs: 0, detail: err?.message || "Lỗi" }];
      }
      render();
    });
    container.querySelector("[data-fg-try]")?.addEventListener("click", async (ev) => {
      const btn = ev.currentTarget;
      btn.disabled = true;
      try {
        const input = JSON.parse(container.querySelector("#fg-try-input")?.value || "{}");
        const code = container.querySelector("#fg-code")?.value || "";
        const body = activeTier === "sandbox" ? { tier: "sandbox", code, input } : { tier: "dsl", payloadJson: code, input };
        const res = await postJson("/api/forge/try", body);
        tryResult = res.result;
      } catch (err) {
        tryResult = { ok: false, error: err?.message || "Input JSON không hợp lệ.", durationMs: 0 };
      }
      render();
    });
    container.querySelector("[data-fg-save]")?.addEventListener("click", async () => {
      try {
        const id = container.querySelector("#fg-id")?.value?.trim() || "";
        const name = container.querySelector("#fg-name")?.value?.trim() || "";
        const description = container.querySelector("#fg-desc")?.value?.trim() || "";
        const reasoningMd = container.querySelector("#fg-reasoning")?.value ?? "";
        const codeOrDsl = container.querySelector("#fg-code")?.value ?? "";
        let payloadJson = codeOrDsl;
        if (activeTier === "sandbox") {
          const testCases = JSON.parse(container.querySelector("#fg-tests")?.value || "[]");
          payloadJson = JSON.stringify({ code: codeOrDsl, testCases }, null, 2);
        }
        const saved = await postJson("/api/forge/save", { id, name, description, tier: activeTier, scope: "global", reasoningMd, payloadJson });
        selectedId = saved.tool.id;
        lastNotice = { cls: "is-ok", text: `Đã lưu v${saved.tool.version} (bản nháp). Bấm "Chạy kiểm thử" để đủ điều kiện bật.` };
        await load();
      } catch (err) {
        lastNotice = { cls: "is-err", text: err?.message || "Lưu thất bại." };
        const st = container.querySelector("#fg-status");
        if (st) { st.className = "fg-status is-err"; st.textContent = lastNotice.text; }
      }
    });
    container.querySelector("[data-fg-test]")?.addEventListener("click", async (ev) => {
      const id = ev.currentTarget.getAttribute("data-fg-test");
      try {
        const res = await postJson("/api/forge/test", { id });
        const ok = res.report.total > 0 && res.report.passed === res.report.total;
        lastNotice = { cls: ok ? "is-ok" : "is-err", text: `Kết quả kiểm thử: ${res.report.passed}/${res.report.total} đạt.` };
        await load();
      } catch (err) {
        lastNotice = { cls: "is-err", text: err?.message || "Chạy test thất bại." };
        render();
      }
    });
    container.querySelector("[data-fg-toggle]")?.addEventListener("click", async (ev) => {
      const id = ev.currentTarget.getAttribute("data-fg-toggle");
      const status = ev.currentTarget.getAttribute("data-target");
      try {
        await postJson("/api/forge/toggle", { id, status });
        lastNotice = { cls: "is-ok", text: status === "active" ? "Đã bật cho bot sử dụng." : "Đã tắt công cụ." };
        await load();
      } catch (err) {
        lastNotice = { cls: "is-err", text: err?.message || "Không đổi được trạng thái." };
        const st = container.querySelector("#fg-status");
        if (st) { st.className = "fg-status is-err"; st.textContent = lastNotice.text; }
      }
    });
    container.querySelector("[data-fg-rollback]")?.addEventListener("click", async (ev) => {
      const id = ev.currentTarget.getAttribute("data-fg-rollback");
      const version = Number(ev.currentTarget.getAttribute("data-ver"));
      try {
        await postJson("/api/forge/rollback", { id, version });
        lastNotice = { cls: "is-ok", text: `Đã khôi phục về nội dung v${version}.` };
        await load();
      } catch (err) {
        lastNotice = { cls: "is-err", text: err?.message || "Rollback thất bại." };
        render();
      }
    });
  };

  try {
    await load();
  } catch (err) {
    container.innerHTML = `<div class="banner error">${esc(err?.message || "Không tải được trang Công cụ & Công thức.")}</div>`;
  }
}
