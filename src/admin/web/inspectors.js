import { renderMemberAnalysis } from './member-analysis.js';
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt = n => new Intl.NumberFormat('vi-VN').format(Number(n) || 0);
const date = value => value && Number.isFinite(new Date(value).getTime()) ? new Intl.DateTimeFormat('vi-VN', {dateStyle:'short',timeStyle:'short',timeZone:'Asia/Bangkok'}).format(new Date(value)) : 'Chưa phân tích';
const list = values => Array.isArray(values) ? values.filter(v=>typeof v==='string').join(' · ') : '';

export function memberLabel(identity, savedName = '') {
  const name = typeof identity?.displayName === 'string' ? identity.displayName.trim() : '';
  const username = typeof identity?.username === 'string' ? identity.username.trim().replace(/^@+/, '') : '';
  const handle = username ? '@' + username : '';
  if (!name || name === 'Chưa đồng bộ tên') return handle || savedName.trim() || 'Chưa đồng bộ tên';
  if (!handle || name.toLowerCase() === handle.toLowerCase() || name.toLowerCase().endsWith(' (' + handle.toLowerCase() + ')')) return name;
  return name + ' (' + handle + ')';
}

export function memberAvatarInitials(displayName, userId) {
  const name=String(displayName||'').replace(/\s*\(@[^)]*\)/gu,'').replace(/\[BOT\]/giu,'').trim();
  const words=/^(Chưa đồng bộ tên|Tài khoản thu thập|Tài khoản đã xóa)$/iu.test(name)?[]:(name.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu)||[]);
  return words.length?[...words[0]][0].toLocaleUpperCase('vi')+(words.length>1?[...words.at(-1)][0].toLocaleUpperCase('vi'):'')
    :String(userId||'').replace(/\D/g,'').slice(-2)||'•';
}

function avatarUrl(group,userId,messageId) {
  return '/api/avatar?'+new URLSearchParams({group,user:String(userId),...(messageId!==undefined?{message:String(messageId)}:{})});
}
export function renderMemberAvatar({group,userId,displayName='',messageId,size=48}) {
  const tone=Array.from(String(userId)).reduce((value,char)=>(value*31+char.charCodeAt(0))%6,0);
  const label=`Avatar chữ của ${displayName||`ID ${userId}`}`;
  return `<span class="member-avatar-wrap" data-avatar-user="${esc(userId)}"><span class="avatar-fallback avatar-tone-${tone}" role="img" aria-label="${esc(label)}" title="Avatar chữ từ tên hiển thị. Dùng khi ảnh Telegram chưa tải được.">${esc(memberAvatarInitials(displayName,userId))}</span><img class="member-avatar" loading="lazy" width="${size}" height="${size}" src="${esc(avatarUrl(group,userId,messageId))}" alt="Ảnh đại diện của ${esc(displayName||`ID ${userId}`)}"></span>`;
}

export function renderMemberRegistration(registration) {
  if (!registration || registration.state === 'unavailable') return '<span class="member-registration">Chưa đọc được trạng thái đăng ký khuôn mặt</span>';
  if (registration.state !== 'registered') return '<span class="face-enroll-hint">Chưa đăng ký khuôn mặt · Reply ảnh trên Telegram gõ /face add hoặc chọn ảnh đại diện</span>';
  return `<span class="member-registration registered">Đã đăng ký khuôn mặt · ${fmt(registration.sampleCount)} mẫu${registration.lastRegisteredAt?` · ${date(registration.lastRegisteredAt)}`:''}</span>`;
}

function memberProfile(m, group, preview) {
  const loading=preview&&!m.profile;
  const messageId=m.archive?.messageId;
  return `<details class="member-profile" data-profile-id="${esc(m.userId)}">
      <summary>${renderMemberAvatar({group,userId:m.userId,displayName:m.displayName,messageId})}
        <span class="member-identity"><strong data-member-name="${esc(m.userId)}"${messageId?` data-source-message="${esc(messageId)}"`:''}>${esc(memberLabel(m))}</strong>
          <small>ID ${esc(m.userId)} · ${fmt(m.interactions)} hội thoại bot · ${fmt(m.archive?.count)} tin đã lưu · ${fmt(m.totalAnalyzed)} tin đã phân tích</small>
          <small>${renderMemberRegistration(m.faceRegistration)}</small></span><span class="pill ${m.profile?'':'amber'}">${m.profile?'Có hồ sơ':loading?'Đang kiểm tra':'Chưa có hồ sơ'}</span></summary>
      <div class="member-photo-actions"><a class="btn" target="_blank" rel="noopener" hidden data-open-avatar aria-haspopup="dialog" href="${esc(avatarUrl(group,m.userId,messageId))}">Xem ảnh đại diện</a><button class="btn" type="button" data-retry-photo hidden>Thử tải lại ảnh</button><small role="status" data-photo-status>Đang tải ảnh đại diện…</small></div>
      <div class="member-actions-row">
        <button class="btn" type="button" data-member-tree="${esc(m.userId)}">Cây hồ sơ xuyên nhóm</button>
        <button class="btn" type="button" data-member-rules="${esc(m.userId)}">Rule riêng (RULES.md)</button>
        <button class="btn" type="button" data-member-mentions="${esc(m.userId)}" data-member-mentions-group="${esc(group)}">Quyền tag (@mention)</button>
        <button class="btn" type="button" data-member-sim="${esc(m.userId)}" data-member-sim-name="${esc(memberLabel(m))}" data-member-sim-group="${esc(group)}">Test giả lập vai trò</button>
        <button class="btn btn-ghost" type="button" data-avatar-picker="${esc(m.userId)}">Chọn / bổ sung ảnh khuôn mặt</button>
      </div>
      <div id="member-rules-${esc(m.userId)}" aria-live="polite"></div>
      <div id="member-mentions-${esc(m.userId)}" aria-live="polite"></div>
      <div id="member-sim-${esc(m.userId)}" aria-live="polite"></div>
      <div id="avatar-picker-${esc(m.userId)}" aria-live="polite"></div><div id="member-tree-${esc(m.userId)}" aria-live="polite"></div>
      <div class="member-facts">${m.accountOwner?'<p class="note">Tài khoản dùng để thu thập nhóm này. Dữ liệu đã lưu chưa xác nhận còn tham gia hiện tại.</p>':''}<p class="note">Lần phân tích gần nhất: ${date(m.lastAnalyzedAt)}</p>
        ${loading?'<p class="note">Đang kiểm tra hồ sơ đã lưu…</p>':m.profile?`<dl><dt>Giọng điệu</dt><dd>${esc(m.profile.communicationStyle?.tone||'Chưa ghi nhận')}</dd>
          <dt>Độ dài ưa thích</dt><dd>${esc(m.profile.communicationStyle?.preferredLength||'Chưa ghi nhận')}</dd>
          <dt>Cách xưng hô</dt><dd>${esc(m.profile.communicationStyle?.addressing||'Chưa ghi nhận')}</dd>
          <dt>Thói quen giao tiếp</dt><dd>${esc(list(m.profile.communicationStyle?.habits)||'Chưa ghi nhận')}</dd>
          <dt>Chủ đề quan tâm</dt><dd>${esc(list(m.profile.interests)||'Chưa ghi nhận')}</dd></dl>`:'<p class="note">Chưa có kết quả phân tích cho người này. Mở cây hồ sơ xuyên nhóm rồi chọn bổ sung hồ sơ để phân tích các tin đã lưu của thành viên.</p>'}</div>
    </details>`;
}

function memberCoverage(data) {
  if (data.preview) return `Đang tìm thêm thành viên… Kết quả tạm từ ${fmt(data.scanned)} tin gần nhất.`;
  if (!data.scanned && !data.unreadable) return 'Danh sách từ dữ liệu hồ sơ và hội thoại hiện có.';
  return `Đã xét ${fmt(data.scanned)} tin${data.limited?' gần nhất. Còn tin cũ hơn chưa xét.':'.'}${data.unreadable?' Chưa đọc được '+fmt(data.unreadable)+' bản ghi.':''}`;
}

export function renderMembers(data, after, group) {
  return `<div class="member-search">
      <div class="member-search-label"><label for="member-filter">Lọc trong trang</label>
        <span id="member-count" role="status">${fmt(data.items.length)} người</span>
      </div>
      <div class="member-query">
        <input type="search" id="member-filter" placeholder="Tên, @username hoặc ID" autocomplete="off" aria-describedby="member-count member-coverage member-name-status">
        <button class="btn btn-ghost" type="button" aria-label="Xóa lọc" title="Xóa lọc" data-clear-members hidden>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>
        </button>
      </div>
      <button type="button" class="btn btn-ghost panel-toggle" aria-expanded="false" aria-controls="member-source">Nguồn hồ sơ</button>
      <div id="member-source" class="member-help" hidden>
        <p class="note">${esc(data.note)}</p><p class="note">Tên và ảnh đến từ Telegram hoặc dữ liệu đã lưu. Khi chưa tải được ảnh, hệ thống hiện chữ cái hoặc số cuối của ID. Trạng thái đăng ký khuôn mặt chỉ phản ánh các mẫu đã lưu.</p>
      </div>
    </div>
    <div id="member-coverage" role="status" aria-atomic="true" class="note"${data.preview?' data-preview="true"':''}>${memberCoverage(data)}</div>
    <div class="member-name-feedback" hidden><span id="member-name-status" role="status"></span><button class="btn" type="button" data-retry-names hidden>Thử lại tên bị lỗi</button></div>
    <p id="member-no-match" class="note" role="status" hidden>Không có kết quả trong trang này. Thử tên khác, @username hoặc ID${data.next?' hoặc xem trang tiếp theo':''}.</p>
    <div id="member-list">${data.items.length?data.items.map(m=>memberProfile(m,group,data.preview)).join(''):data.preview?'':'<div class="empty"><h2>Chưa có thành viên phù hợp</h2><p>Hồ sơ cần dữ liệu hội thoại và quyền phân tích. Thành viên đã từ chối sẽ không xuất hiện.</p></div>'}</div>
    <div class="pagination">${data.next?`<button class="btn" data-members-after="${data.next}">Trang thành viên tiếp theo</button>`:''}${after&&!data.preview?'<button class="btn" data-members-reset="true">Về trang đầu</button>':''}</div>`;
}

// Apply the authoritative page without replacing the filter, open tree, avatar or focused controls.
export function updateMembers(root, data, after, group) {
  const template = document.createElement('template');
  template.innerHTML = renderMembers(data,after,group);
  const fresh = template.content;
  const list = root.querySelector('#member-list');
  const existing = new Map(Array.from(list.children,el=>[el.dataset.profileId,el]));
  let cursor = list.firstElementChild;
  for (const next of [...fresh.querySelector('#member-list').children]) {
    const id = next.dataset.profileId;
    const row = existing.get(id);
    if (!row) {
      list.insertBefore(next,cursor);
      continue;
    }
    existing.delete(id);
    if (row.querySelector('[data-open-avatar]').getAttribute('href')!==next.querySelector('[data-open-avatar]').getAttribute('href')) {
      // Never carry an old name request, photo or open tree across a change in sender evidence.
      next.open=row.open;
      list.insertBefore(next,cursor);
      if (cursor===row) cursor=row.nextElementSibling;
      row.remove();
      continue;
    }
    for (const selector of ['.member-identity small:first-of-type','.member-identity small:last-of-type','summary>.pill','.member-facts']) {
      row.querySelector(selector).replaceWith(next.querySelector(selector));
    }
    const registration = row.querySelector('.tree-root .member-registration');
    if (registration) registration.replaceWith(row.querySelector('.member-identity .member-registration').cloneNode(true));
    if (row !== cursor) {
      if (list.moveBefore) list.moveBefore(row,cursor);
      else list.insertBefore(row,cursor);
    }
    cursor = row.nextElementSibling;
  }
  for (const row of existing.values()) row.remove();
  const status = root.querySelector('#member-coverage');
  status.removeAttribute('data-preview');
  status.textContent = fresh.querySelector('#member-coverage').textContent;
  for (const selector of ['#member-no-match','.pagination']) {
    root.querySelector(selector).replaceWith(fresh.querySelector(selector));
  }
}

// Reuse an exact, visible source only within this page of the selected group.
export function senderMessageIds(messages) {
  const ids=new Map();
  for(const m of messages){
    const user=Number(m.senderId);
    if(Number.isSafeInteger(user)&&user>0&&!ids.has(user)&&!m.deleted&&!m.media?.protected&&Number.isSafeInteger(m.id)&&m.id>0)ids.set(user,m.id);
  }
  return ids;
}

export function renderMessageSender(message, group, sources) {
  const userId=Number(message.senderId);
  if(!Number.isSafeInteger(userId)||userId<=0){
    return `<div class="message-sender"><span class="avatar-fallback" aria-hidden="true">?</span><div><strong>${userId<0?'Gửi với danh nghĩa nhóm/kênh':'Chưa có thông tin người gửi'}</strong>${message.senderId?`<small>ID ${esc(message.senderId)}</small>`:''}</div></div>`;
  }
  const messageId=sources?sources.get(userId):message.id;
  if(message.deleted||message.media?.protected||!messageId){
    return `<div class="message-sender"><span class="avatar-fallback" aria-hidden="true">–</span><div><strong>Telegram ID ${userId}</strong><small>Tin này không dùng để tra hồ sơ.</small></div></div>`;
  }
  return `<button type="button" class="message-sender sender-profile" data-member-group="${esc(group)}" data-member-id="${userId}">${renderMemberAvatar({group,userId,messageId,size:36})}<span><strong data-member-name="${userId}" data-source-message="${esc(messageId)}">Đang lấy tên người gửi…</strong><small>Telegram ID ${userId}</small></span><span class="sender-link">Xem hồ sơ</span></button>`;
}

export function renderMemberTree(data, group, titles = new Map()) {
  const m=data.member;
  return `<section class="member-tree" aria-label="Cây hồ sơ xuyên nhóm"><div class="tree-root">${renderMemberAvatar({group,userId:m.userId,displayName:m.displayName})}<div><h3 data-member-name="${esc(m.userId)}">${esc(memberLabel(m))}</h3><small>Telegram ID ${esc(m.userId)} · ${data.branches.length} nhánh nhóm</small><small>${renderMemberRegistration(m.faceRegistration)}</small></div></div><p class="note">${esc(data.note)}</p><div class="action-bar"><button class="btn btn-primary" data-complete-profiles="${esc(m.userId)}">Bổ sung hồ sơ ở các nhóm còn thiếu</button></div><p class="note">Phân tích riêng từng nhóm từ tin archive của người này, tối đa 40 tin/nhóm và có thể gọi AI. Nhóm thiếu mẫu sẽ được báo rõ.</p><div id="member-profile-status-${esc(m.userId)}" role="status"></div><div class="result-meta"><span>${fmt(data.branches.filter(b=>b.accountOwner).length)} nhóm archive của tài khoản</span><span>${fmt(data.branches.filter(b=>b.archive).length)} nhóm có tin archive của người này</span><span>${fmt(data.branches.filter(b=>b.interactions>0).length)} nhóm có hội thoại bot</span><span>${fmt(data.branches.filter(b=>b.profile).length)} nhóm có hồ sơ phân tích</span></div>${renderMemberAnalysis(data)}<ul class="tree-branches">${data.branches.map(b=>`<li><button class="btn btn-ghost" data-member-group="${esc(b.key)}" data-member-id="${esc(m.userId)}">${esc(b.accountOwner||b.archive?b.title:titles.get(b.chatId)||b.title)} →</button><div class="result-meta">${b.accountOwner?'<span class="pill">Tài khoản thu thập</span>':''}${b.archive?'<span class="pill">Người gửi trong archive</span>':''}${b.interactions>0?'<span class="pill">Có hội thoại bot</span>':''}<span class="pill amber">Chưa xác nhận tham gia hiện tại</span></div><small><span>${esc(memberLabel(b))}</span> · ${fmt(b.interactions)} hội thoại bot · ${date(b.lastAnalyzedAt)}</small>${b.archive?`<p class="note">${fmt(b.archive.count)} tin archive đã thấy · từ ${date(b.archive.firstAt)} đến ${date(b.archive.lastAt)}</p>`:''}<p>${esc(list(b.profile?.interests)||'Chưa có chủ đề đã phân tích')}</p><p class="note">${esc(b.profile?.communicationStyle?.tone||(b.profile?'Đã có hồ sơ; chưa ghi nhận giọng điệu':'Chưa có hồ sơ giao tiếp'))} · ${fmt(b.analyzed)} tin đã phân tích</p>${!b.profile&&b.archive?`<button class="btn" data-profile-member="${esc(m.userId)}" data-profile-group="${esc(b.key)}">Tạo hồ sơ cho nhóm này</button>`:''}${b.profileStatus==='insufficient'?'<p class="note">Lượt trước chưa đủ dữ liệu/bằng chứng. Có thể thử lại sau khi thu thập thêm tin.</p>':''}${b.profileEvidence?.length?`<details><summary>Bằng chứng phân tích (${b.profileEvidence.length})</summary>${b.profileEvidence.map(o=>`<p>${esc(o.text)}</p>${o.evidence.map(e=>`<blockquote>${esc(e.quote)}<small>Tin #${e.id}</small></blockquote>`).join('')}`).join('')}</details>`:''}</li>`).join('')}</ul>${data.limited||data.unreadable?`<p class="note">Đã xét ${data.scanned} nhóm và ${fmt(data.messagesScanned)} tin archive; ${data.unreadable} nguồn chưa đọc được. Kết quả có thể chưa đầy đủ.</p>`:''}</section>`;
}

export function renderExtracted(data, query = '') {
  return `<section class="rail extracted-knowledge"><div class="section-title"><h2>Chắt lọc từ archive</h2><span>${fmt(data.items.length)} mục trong lượt xem</span></div><p class="note">${esc(data.note)}</p><form id="extracted-search" class="search-bar"><div class="field"><label for="extracted-query">Tìm thử tri thức đã chắt lọc</label><input id="extracted-query" value="${esc(query)}" placeholder="Cụm từ xuất hiện trong kết quả…" maxlength="500"></div><button class="btn">Tìm trong kho riêng</button></form>${data.items.length?data.items.map(item=>`<article class="result"><div class="eyebrow">CHẮT LỌC VĂN BẢN · ${date(item.at)}</div><h3>${esc(item.topic)}</h3><p>${esc(item.text)}</p><details><summary>Bằng chứng từ ${item.sources.length} tin nhắn</summary>${item.evidence.map(e=>`<blockquote><p>${esc(e.quote)}</p><small>Tin #${esc(e.id)} · phiên bản ${esc(item.sources.find(s=>s.id===e.id)?.revision?.slice(0,12))}</small></blockquote>`).join('')}<small>Mã lượt: ${esc(item.runId)} · độ tin cậy do model ước lượng: ${esc(item.confidence)}</small></details></article>`).join(''):'<p class="note">Chưa có kết quả phù hợp. Bấm “Chắt lọc văn bản archive” để xử lý một lượt; kết quả rỗng không đồng nghĩa lỗi.</p>'}${data.runs?.length?`<details><summary>Các lượt trích xuất gần đây</summary>${data.runs.map(r=>`<p class="note">${date(r.at)} · xét ${r.scanned} tin → phân tích ${r.analyzed} → ${r.count} mục · ${esc(r.id)}</p>`).join('')}</details>`:''}${data.limited?'<p class="note">Kết quả có giới hạn; không phải toàn bộ kho.</p>':''}</section>`;
}

// Keep the button, native disclosure and its summary connected between updates.
// Bot receipts can be visible under two archive accounts with the same chat ID.
const lastReceipt = new WeakMap();
export function updateJobRows(list, jobs, layout) {
  const existing = new Map(Array.from(list.children, item=>[item.dataset.receipt,item]));
  const scroll = list.scrollTop;
  let cursor = list.firstElementChild;
  for (const job of jobs) {
    const key = JSON.stringify([job.key ?? job.group,job.id]);
    let item = existing.get(key);
    if (item) existing.delete(key);
    else {
      item = document.createElement('article');
      item.dataset.receipt = key;
      item.className = layout==='group' ? 'job-item' : layout==='member' ? 'result' : '';
      item.innerHTML = '<div class="job-receipt">'+(layout==='bulk'
        ? '<button class="btn btn-ghost" data-group=""><span></span><small></small></button>' : '')+
        '<strong></strong><div class="job-outcome"></div></div>';
    }
    if (item !== cursor) {
      if (item.isConnected && list.moveBefore) list.moveBefore(item,cursor);
      else list.insertBefore(item,cursor);
    }
    cursor = item.nextElementSibling;
    const signature = JSON.stringify(job);
    if (lastReceipt.get(item) === signature) continue;
    const receipt = item.firstElementChild;
    const button = receipt.querySelector('[data-group]');
    if (button) {
      button.dataset.group = job.key;
      button.firstElementChild.textContent = job.title;
      button.lastElementChild.textContent = job.key;
    }
    receipt.querySelector('strong').textContent = layout==='member' ? job.title+' · '+job.key : job.label;
    const outcome = receipt.querySelector('.job-outcome');
    const template = document.createElement('template');
    template.innerHTML = renderJobProgress(job);
    const nextTrace = template.content.querySelector('.job-trace');
    const trace = receipt.querySelector('.job-trace');
    if (trace && nextTrace) {
      trace.firstElementChild.textContent = nextTrace.firstElementChild.textContent;
      trace.lastElementChild.replaceWith(nextTrace.lastElementChild);
      nextTrace.remove();
    } else if (nextTrace) receipt.append(nextTrace);
    else trace?.remove();
    outcome.replaceChildren(template.content);
    lastReceipt.set(item,signature);
  }
  for (const item of existing.values()) item.remove();
  if (scroll) list.scrollTop = scroll;
}

export function renderJobProgress(job) {
  const labels={queued:'Chờ bắt đầu',active:'Đang thực thi',waiting:'Chờ lượt tiếp theo',retrying:'Chờ thử lại',worker_unavailable:'Worker chưa phản hồi',completed:'Hoàn tất',failed:'Thất bại',running:'Chờ xác nhận worker'};
  const phase=job.phase||job.status;
  const note=phase==='waiting'?'Đã xử lý một phần; đang đợi worker quay lại nhóm này.':phase==='retrying'?`Được thử tiếp từ ${date(job.retryAt)}; còn phụ thuộc lượt worker.`:phase==='worker_unavailable'?'Chưa có heartbeat mới; trạng thái lưu không chứng minh tác vụ đang thực thi.':'';
  const steps={read:'Đọc nguồn',model:'Gọi AI',validate:'Kiểm tra trích dẫn',save:'Lưu kết quả'};
  const states={done:'Đã thực hiện',skipped:'Bỏ qua',error:'Lỗi'};
  const trace=job.trace?.length?`<details class="job-trace"><summary>Luồng xử lý thực tế (${job.trace.length} bước)</summary><ol>${job.trace.map(step=>`<li><strong>${esc(steps[step.id]||step.id)}</strong> · ${esc(states[step.status]||step.status)} · ${fmt(step.count)}<p class="note">${esc(step.detail)}</p></li>`).join('')}</ol></details>`:'';
  const updated = job.updatedAt ? 'Cập nhật lúc '+date(job.updatedAt) : phase==='queued' ? 'Chưa bắt đầu' : 'Chưa có mốc cập nhật';
  return `<span class="pill ${job.status==='failed'?'error':job.status==='completed'?'':'amber'}">${esc(labels[phase]||phase)}</span><p>${esc(job.detail)}</p>${note?`<p>${esc(note)}</p>`:''}${job.progress?`<p>Đã xử lý ${fmt(job.progress.messagesProcessed)} bản ghi · Đã tải ${fmt(job.progress.mediaSaved)} tệp</p>`:''}<p>Tạo lúc ${date(job.startedAt)} · ${updated}</p>${trace}`;
}
