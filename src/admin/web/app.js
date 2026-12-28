import { renderMembers, updateMembers, renderMemberTree, renderExtracted, updateJobRows, senderMessageIds, renderMessageSender, memberAvatarInitials, memberLabel } from "./inspectors.js";
import { renderDiagnostics } from "./diagnostics.js";
import { buildKnowledgeGraph } from "./knowledge-network.js";
import { mountKnowledgeNetwork } from "./knowledge-network-view.js";
import { loadKnowledgeOverview, combineKnowledgeGraphs } from "./knowledge-overview.js";
import { renderRagLab } from "./rag-lab.js";
import { mountTaskCenter } from "./task-center.js";
import { mountArchiveChat } from "./chat.js";
import { mountModelSettings } from "./model-settings.js";
import { mountForgeView } from "./forge-ui.js";
let stopModelSettings, stopArchiveChat, chatAll = false;
function selectGroup(key) { selected = key; chatAll = false; knowledgeAll = false; }
const $ = s => document.querySelector(s);
const content = $('#content');
function setTheme(dark) {
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  $('#theme').setAttribute('aria-pressed', String(dark));
  $('#theme').title = dark ? 'Chuyển sang giao diện sáng' : 'Chuyển sang giao diện tối';
}
try { setTheme(localStorage.getItem('console-theme') === 'dark'); } catch { setTheme(false); }
$('#theme').addEventListener('click', () => {
  setTheme(document.documentElement.dataset.theme !== 'dark');
  try { localStorage.setItem('console-theme', document.documentElement.dataset.theme); } catch {}
});
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt = n => new Intl.NumberFormat('vi-VN').format(Number(n) || 0);
const bytes = n => n >= 1073741824 ? `${(n / 1073741824).toFixed(1)} GiB` : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MiB` : `${fmt(Math.round((n || 0) / 1024))} KiB`;
const date = v => v && Number.isFinite(new Date(v).getTime()) ? new Intl.DateTimeFormat('vi-VN', {dateStyle:'short',timeStyle:'short',timeZone:'Asia/Bangkok'}).format(new Date(v)) : 'Chưa ghi nhận';
let jobTimer, profileTimer, stopTaskCenter, stopKnowledgeNetwork, stopWorkflows, memberAfter = 0, focusMember = null, memberRead;
let loadMemberNames;
let knowledgeAll=false;
const navToggle = $('#nav-toggle');
const navItems = [...document.querySelectorAll('#workspace-nav [data-view]')];
const SUB_ROUTES = new Set(['messages','media','rag','forge','jobs','workflows','diagnostics']);
const route = () => { const h = location.hash.slice(1); return navItems.find(item => item.dataset.view === h)?.dataset.view || (SUB_ROUTES.has(h) ? h : 'overview'); };
let snapshot, view = route(), selected = '', before = null, mediaAfter = null, search = '', generation = 0;
let overviewRequest = 0, jobRequest = 0, bulkPending = false;
let groupFilter = '', bulkRead, jobRead, directoryProblem = '', refreshing = false;
const hasSelection = () => snapshot.groups.some(g => g.key === selected);
function restoreScope(state) {
  if (state?.view !== view) return;
  selected = typeof state.selected === 'string' ? state.selected : '';
  chatAll = state.chatAll === true;
  knowledgeAll = state.knowledgeAll === true;
}
restoreScope(history.state);
const pageUrl = () => view === 'overview' ? location.pathname : '#' + view;
const navigationState = () => ({ view, selected, chatAll, knowledgeAll });
function saveLocation() {
  history.replaceState(navigationState(), '', pageUrl());
}
function toggleMenu(open) {
  navToggle.setAttribute('aria-expanded', String(open));
  navToggle.querySelector('span').textContent = open ? 'Đóng' : 'Danh mục';
}
navToggle.addEventListener('click', () => toggleMenu(navToggle.getAttribute('aria-expanded') !== 'true'));
$('.skip').addEventListener('click', event => {
  event.preventDefault();
  toggleMenu(false);
  content.focus();
});
$('.brand').addEventListener('click', event => {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  navigate('overview');
});
document.addEventListener('focusin', event => {
  if (!event.target.closest('.sidebar') && navToggle.getAttribute('aria-expanded') === 'true') toggleMenu(false);
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && navToggle.getAttribute('aria-expanded') === 'true') {
    toggleMenu(false);
    navToggle.focus();
  }
});
document.addEventListener('click', event => {
  if (!event.target.closest('.sidebar') && navToggle.getAttribute('aria-expanded') === 'true') toggleMenu(false);
});
const mayLeave = () => {
  if (stopModelSettings?.hasChanges()) return confirm('Cấu hình model chưa được xác nhận. Rời trang và bỏ bản nháp?');
  return !stopWorkflows?.hasChanges?.() || confirm('Quy trình có thay đổi chưa lưu. Bỏ thay đổi và tiếp tục?');
};
function navigate(next, group, memberId) {
  if (!navItems.some(item => item.dataset.view === next)) return;
  if (view === next && !group) {
    toggleMenu(false);
    content.focus({preventScroll:true});
    window.scrollTo(0,0);
    return;
  }
  if (!mayLeave()) return;
  saveLocation();
  if (group) selectGroup(group);
  view = next;
  search = '';
  before = mediaAfter = null;
  focusMember = memberId || null;
  memberAfter = focusMember ? Math.max(0,focusMember-1) : 0;
  history.pushState(navigationState(), '', pageUrl());
  toggleMenu(false);
  window.scrollTo(0,0);
  content.focus({preventScroll:true});
  void render();
}
window.addEventListener('popstate', event => {
  if (location.hash === '#content') return;
  if (!mayLeave()) { history.pushState(navigationState(), '', pageUrl()); return; }
  view = route();
  restoreScope(event.state);
  search = '';
  before = mediaAfter = focusMember = null;
  memberAfter = 0;
  toggleMenu(false);
  void render();
});
async function api(route, values = {}, signal) {
  const response = await fetch(`/api/${route}?${new URLSearchParams(values)}`, {credentials:'same-origin', signal});
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error || 'Không đọc được dữ liệu.'), {status:response.status});
  return data;
}
const pill = (text, type = '') => `<span class="pill ${type}">${esc(text)}</span>`;
const empty = (title, note) => `<div class="empty"><h2>${esc(title)}</h2><p>${esc(note)}</p></div>`;
const titles = {
  overview: ['Tổng quan dữ liệu','Chọn một nhóm để đọc tin nhắn hoặc hỏi kho dữ liệu.'],
  groups: ['Dữ liệu từng nhóm','Chọn tên nhóm để đọc tin. Hỏi nhóm chỉ trả lời trong trang quản trị.'],
  messages: ['Tin nhắn đã lưu','Tra cứu nội dung và xem người gửi, thời gian, nguồn tin.'],
  media: ['Thư viện media','Xem ảnh, tài liệu và trạng thái tải của từng tệp.'],
  members: ['Hồ sơ thành viên','Chọn một người để xem ảnh và hồ sơ.'],
  rag: ['Kiểm tra RAG','Thử tìm nguồn để biết AI có thể dùng dữ liệu nào khi trả lời.'],
  knowledge: ['Kho tri thức','Khám phá các chủ đề và lần theo liên kết đến bằng chứng.'],
  forge: ['Công cụ & Công thức','Tạo, chạy thử an toàn (Sandbox) và bật/tắt công cụ cho bot tái sử dụng.'],
  jobs: ['Tiến độ thu thập','Kiểm tra lịch sử, tin mới và các tệp đang chờ.'],
  workflows: ['Quy trình','Kiểm tra dữ liệu của nhóm và thiết lập cách bot trả lời trên Telegram.'],
  diagnostics: ['Chẩn đoán hệ thống','Kiểm tra kết nối và xem dữ liệu dừng ở bước nào.'],
  config: ['Cấu hình','Đổi model cho bot và chat quản trị mà không cần khởi động lại.'],
};
function heading(title, note) {
  return `<div class="heading"><div><h1>${esc(title)}</h1><p>${esc(note)}</p></div></div>`;
}
async function postAction(action, all = false) {
  const response = await fetch('/api/action', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ group: selected, action, all, ...(all ? { targets: [...stats.keys()].slice(0,100) } : {}) }),
  });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error || 'Không thể kích hoạt tác vụ.'), {status:response.status});
  return all ? data : data.job;
}
function context() {
  const all=view==='knowledge'&&knowledgeAll;
  const picker=`<div class="field"><label for="group-select">Phạm vi dữ liệu</label><select id="group-select">${!all&&!hasSelection()?'<option value="" selected disabled>Nhóm không khả dụng · Chọn lại nhóm</option>':''}${view==='knowledge'?`<option value="__all_knowledge__" ${all?'selected':''}>Tất cả nhóm · Toàn cảnh tri thức</option>`:''}${snapshot.groups.map(g=>`<option value="${esc(g.key)}" ${!all&&g.key===selected?'selected':''}>${esc(g.title)} · ${esc(g.chatId)} · ${g.account==='bot'?'Kho bot':'Tài khoản '+esc(g.account)}</option>`).join('')}</select></div>`;
  if(view==='workflows'||(!all&&!hasSelection()))return `<div class="group-context">${picker}</div>`;
  if(all)return `<div class="group-context">${picker}<p class="note">Toàn cảnh các nhóm đã có trong kho. Chọn một nhóm cụ thể để đồng bộ, phân tích hoặc thử RAG của nhóm đó.</p></div>`;
  const actions = `<button type="button" class="btn panel-toggle" aria-expanded="false" aria-controls="group-actions">Thao tác nhóm</button>
  <div id="group-actions" class="group-tools" hidden>
    <div class="action-bar">
      <button class="btn btn-primary" data-action="pull_all" ${!snapshot.runtime?.mtprotoOk?'disabled':''}>Đồng bộ tin và media</button>
      <button class="btn" data-action="index_rag">Lập chỉ mục RAG</button>
      <button class="btn" data-action="analyze_members">Phân tích hồ sơ</button>
      <button class="btn" data-action="extract_domains">Chắt lọc văn bản</button>
    </div>
    <p class="note">Phân tích và chắt lọc có thể gọi AI. Mỗi lượt chắt lọc xử lý tối đa 40 tin của nhóm này.</p>
    ${!snapshot.runtime?.mtprotoOk?'<p class="note">Telegram chưa kết nối. Bạn vẫn có thể xem dữ liệu đã lưu.</p>':''}
  </div>`;
  return `<div class="group-context">${picker}${actions}
    <details class="context-jobs" hidden><summary>Tiến độ tác vụ của nhóm</summary>
      <div id="job-feed" class="job-feed" hidden>
        <div id="job-submit-status" role="status"></div>
        <div id="job-read-status" role="status"></div>
        <div class="job-list"></div>
        <details id="job-history" hidden><summary></summary><div class="job-list"></div></details>
      </div>
    </details>
  </div>`;
}
function bulkControls() {
  if (!snapshot.groups.length) return '';
  const total = snapshot.groups.length;
  const scope = total > 100 ? `100 / ${fmt(total)} nhóm có nhiều tin nhất` : `${fmt(total)} nhóm`;
  const explanation = total > 100 ? 'Mỗi lượt chỉ áp dụng cho 100 nhóm có nhiều tin nhất.' : 'Áp dụng cho toàn bộ nhóm.';
  return `<section class="bulk-controls"><details>
    <summary>Thao tác hàng loạt · ${scope}</summary>
    <p class="note">${explanation} Bộ lọc chỉ thay đổi danh sách hiển thị. Tác vụ tiếp tục khi đóng trang. Mỗi lượt chắt lọc có thể gọi AI cho tối đa 40 tin mỗi nhóm.</p>
    <div id="bulk-targets">${bulkTargets()}</div>
    <div class="action-bar">${[
      ['pull_all','Đồng bộ tin và media'],['extract_domains','Chắt lọc văn bản'],
      ['index_rag','Lập chỉ mục RAG'],['analyze_members','Phân tích hồ sơ']
    ].map(([key,label])=>`<button class="btn ${key==='pull_all'?'btn-primary':''}" data-bulk="${key}" ${refreshing || bulkPending || !bulkReady()?'disabled':''}>${label}</button>`).join('')}</div>
    <div id="bulk-feedback" role="status"></div>
    <div id="bulk-progress">
      <div id="bulk-read-status" role="status"></div>
      <details id="bulk-current" hidden><summary></summary>
        <p class="note">Mỗi dòng là yêu cầu gần nhất của từng loại tác vụ. Nhóm lớn có thể cần nhiều lượt.</p>
        <div class="bulk-job-list"></div>
      </details>
      <details id="bulk-history" hidden><summary></summary>
        <p class="note">Lỗi cũ được giữ để đối chiếu. Mỗi nhóm hiển thị tối đa 20 tác vụ gần nhất.</p>
        <div class="bulk-job-list"></div>
      </details>
    </div>
  </details></section>`;
}
function bulkTargets() {
  if (snapshot.groups.length <= 100 || !bulkReady()) return '';
  const items = [...stats.values()].slice(0,100).map(g =>
    `<li>${esc(g.title)} <span class="secondary">${esc(g.key)} · ${fmt(g.messages)} tin</span></li>`);
  return `<details><summary>Xem 100 nhóm sẽ xử lý</summary><ol tabindex="0" aria-label="Danh sách nhóm sẽ xử lý">${items.join('')}</ol></details>`;
}
async function runBulk(button) {
  if (bulkPending || refreshing || !bulkReady()) return;
  const total = snapshot.groups.length;
  const scope = total > 100 ? `100 nhóm có nhiều tin nhất trong ${total} nhóm` : `${total} nhóm`;
  if (!confirm(`${button.textContent.trim()} cho ${scope}, kể cả nhóm bị ẩn bởi bộ lọc?`)) return;
  const ticket=generation;
  bulkPending=true;
  $('#bulk-feedback').textContent='Đang gửi yêu cầu…';
  document.querySelectorAll('[data-bulk]').forEach(b=>b.disabled=true);
  try {
    const result=await postAction(button.dataset.bulk,true);
    if(ticket!==generation)return;
    $('#bulk-feedback').innerHTML=`<p>Đã tiếp nhận ${result.results.filter(r=>r.status==='queued'||r.status==='running').length} nhóm. ${result.limited?'Giới hạn 100 nhóm mỗi lượt.':''}</p>${result.results.filter(r=>r.status==='failed'||r.status==='skipped').map(r=>`<p class="note">${esc(r.title)}: ${esc(r.detail)}</p>`).join('')}`;
    if ($('.bulk-controls > details')?.open) await pollBulk(ticket);
  } catch(error) {
    if (ticket !== generation) return;
    if (error.status === 409 || error.status === 401) {
      $('#bulk-feedback').replaceChildren();
      if (error.status === 401) expireBulkSession(error);
      else invalidateBulkScope('Danh sách nhóm đã thay đổi. Kiểm tra lại phạm vi trước khi chạy.');
      const recovery = $('.stats-note button');
      recovery?.focus({preventScroll:true});
      recovery?.scrollIntoView({block:'center'});
    } else $('#bulk-feedback').textContent = error.message;
  }
  finally {bulkPending=false;updateBulkButtons();}
}
function stopBulkRead() {
  clearTimeout(jobTimer);
  bulkRead?.abort();
  bulkRead = undefined;
}
function invalidateBulkScope(message) {
  directoryProblem = message;
  $('#bulk-targets')?.replaceChildren();
  updateStatsNote();
  updateBulkButtons();
}
function expireBulkSession(error) {
  statsError = error;
  stopBulkRead();
  for (const el of document.querySelectorAll('#bulk-current,#bulk-history')) el.hidden = true;
  $('#bulk-read-status')?.replaceChildren();
  $('#bulk-targets')?.replaceChildren();
  updateStatsNote();
  updateBulkButtons();
}
async function pollBulk(ticket) {
  if (ticket !== generation || statsError?.status === 401 || !$('.bulk-controls > details')?.open) return;
  stopBulkRead();
  const controller = bulkRead = new AbortController();
  const status = $('#bulk-read-status');
  const current = $('#bulk-current'), history = $('#bulk-history');
  const retry = status.querySelector('[data-retry-bulk]');
  if (retry) retry.disabled = true;
  else if (current.hidden && history.hidden) status.textContent = 'Đang đọc tiến độ tác vụ…';
  try {
    const data = await api('bulk-status',{compact:1},controller.signal);
    if (controller.signal.aborted || ticket !== generation || !$('.bulk-controls > details')?.open) return;
    if (data.issues?.length) {
      invalidateBulkScope('Chưa đọc đủ nhóm để xác nhận phạm vi thao tác.');
      status.textContent = current.hidden && history.hidden ? '' : 'Bên dưới là kết quả lần trước.';
      return;
    }
    const collect = field => data.groups.flatMap(g=>(g[field]||[]).map(j=>({...j,title:g.title,key:g.key})));
    const rows = collect('jobs'), past = collect('history');
    const active = rows.filter(r=>r.phase==='active').length;
    const waiting = rows.filter(r=>r.phase!=='active' && ['queued','running'].includes(r.status)).length;
    const done = rows.filter(r=>r.status==='completed').length;
    const failures = items => items.filter(r=>r.status==='failed').length;
    current.hidden = !rows.length;
    history.hidden = !past.length;
    const counts = [[active,'đang thực thi'],[waiting,'đang chờ'],[done,'hoàn tất'],[failures(rows),'thất bại']];
    current.firstElementChild.textContent = ['Tiến độ hiện tại',...counts.filter(([n])=>n).map(([n,label])=>fmt(n)+' '+label)].join(' · ');
    history.firstElementChild.textContent = `Lịch sử các lượt trước · ${failures(past)} lỗi cũ · ${past.length} tác vụ`;
    updateJobRows(current.querySelector('.bulk-job-list'),rows,'bulk');
    updateJobRows(history.querySelector('.bulk-job-list'),past,'bulk');
    status.textContent = rows.length || past.length ? '' : 'Chưa có tác vụ. Chọn thao tác phía trên để bắt đầu.';
    if (retry) (current.hidden ? $('.bulk-controls > details > summary') : current.firstElementChild).focus();
    if (active || waiting) jobTimer = setTimeout(()=>void pollBulk(ticket),4000);
  } catch (error) {
    if (controller.signal.aborted || ticket !== generation) return;
    if (error.status === 401) {
      expireBulkSession(error);
      return;
    }
    const note = current.hidden && history.hidden ? 'Các tác vụ đã xếp hàng vẫn tiếp tục.' : 'Bên dưới là kết quả lần trước.';
    status.innerHTML = `<p>Chưa đọc được tiến độ. ${note}</p><button class="btn" data-retry-bulk>Thử lại tiến độ</button>`;
  } finally {
    if (retry) retry.disabled = false;
    if (bulkRead === controller) bulkRead = undefined;
  }
}
async function openMemberTree(user,button) {
  const ticket=generation, group=selected, slot=$(`#member-tree-${user}`);
  if(!slot)return;
  const profile=button.closest('.member-profile');
  const registration=profile.querySelector('.member-identity .member-registration');
  const previousStatus=$(`#member-profile-status-${user}`)?.innerHTML;
  button.disabled=true;slot.textContent='Đang đối chiếu Telegram ID trong các nhóm…';
  try {
    const data=await api('member-tree',{group,user},memberRead?.signal);
    if(ticket===generation&&group===selected&&slot.isConnected){
      slot.innerHTML=renderMemberTree(data,group,new Map(snapshot.groups.map(g=>[g.chatId,g.title])));
      const treeStatus=slot.querySelector('.tree-root .member-registration');
      if (registration.isConnected) registration.replaceWith(treeStatus.cloneNode(true));
      else treeStatus.replaceWith(profile.querySelector('.member-identity .member-registration').cloneNode(true));
      if(previousStatus)$(`#member-profile-status-${user}`).innerHTML=previousStatus;
      const label=profile.querySelector('summary [data-member-name]');
      if(label?.title)showMemberName(slot,user,label.textContent,label.title);
    }
  }catch(e){
    if(ticket!==generation||!slot.isConnected)return;
    if([401,403].includes(e.status))memberAccessLost(e.status);
    else slot.textContent=e.message;
  }
  finally{button.disabled=false;}
}
function showMemberName(root,user,name,title) {
  root.querySelectorAll(`[data-member-name="${user}"]`).forEach(el=>{
    el.textContent=name;
    el.title=title;
  });
  root.querySelectorAll(`[data-avatar-user="${user}"]`).forEach(wrap=>{
    const label=wrap.querySelector('.avatar-fallback');
    if(label){
      label.textContent=memberAvatarInitials(name,user);
      label.setAttribute('aria-label',`Avatar chữ của ${name}`);
    }
    const image=wrap.querySelector('.member-avatar');
    if(image)image.alt=`Ảnh đại diện của ${name}`;
  });
}
// One queue per view. A slow name must not delay matching other rows, even as a full page replaces a preview.
function memberNameLoader(group,ticket,signal) {
  const queue=[];
  const current=()=>ticket===generation&&group===selected&&!signal?.aborted;
  let active=0;
  async function resolveName(el) {
    const {memberName:user,sourceMessage:message}=el.dataset;
    const profile=el.closest('.member-profile');
    const stored=profile?el.textContent:'';
    let identity;
    try {
      const result=await api('member-name',{group,user,...(message?{message}:{})},signal);
      if(String(result.userId)===user)identity=result;
    } catch (error) {
      if(!current()||!el.isConnected)return;
      if(profile&&[401,403].includes(error.status)){
        memberAccessLost(error.status);
        return;
      }
      if(profile&&error.status===404){
        const watching=viewer.open&&viewer.querySelector('a').href===profile.querySelector('[data-open-avatar]').href;
        const focused=profile.contains(document.activeElement);
        if(watching)closePreview();
        profile.remove();
        if(watching||focused)$('#member-filter').focus({preventScroll:true});
        if(!$('#member-list .member-profile')&&!$('#member-coverage[data-preview]')){
          $('#member-list').innerHTML='<div class="empty"><h2>Hồ sơ không còn khả dụng</h2><button class="btn" data-retry="true">Làm mới danh sách</button></div>';
        }
        filterMembers();
        return;
      }
    }
    if(!current()||!el.isConnected)return;
    const name=memberLabel(identity,stored);
    const title=name==='Chưa đồng bộ tên'?'Chưa có tên. Dùng Telegram ID để đối chiếu.'
      :identity?.source==='telegram'?'Tên Telegram hiện tại':'Tên trong dữ liệu đã lưu';
    el.dataset.nameState=identity&&name!=='Chưa đồng bộ tên'?'ready':'failed';
    showMemberName(document,user,name,title);
    if(profile)filterMembers();
  }
  function pump() {
    while(current()&&active<4&&queue.length){
      const el=queue.shift();
      if(!el.isConnected)continue;
      active++;
      void resolveName(el).finally(()=>{active--;pump();});
    }
  }
  return ()=>{
    if(!current())return;
    const seen=new Set();
    for(const el of document.querySelectorAll('.member-profile>summary [data-member-name],.message-sender [data-member-name]')){
      const user=el.dataset.memberName;
      if(seen.has(user)||el.dataset.nameState)continue;
      seen.add(user);
      el.dataset.nameState='pending';
      queue.push(el);
    }
    if($('#member-filter'))filterMembers();
    pump();
  };
}
function memberAccessLost(status) {
  if(viewer.open)closePreview();
  memberRead.abort();
  focusMember=null;
  $('#view-body').innerHTML=status===401 ? `<div class="stats-note" role="alert">${sessionNotice}</div>`
    : '<div class="stats-note" role="alert"><span>Nhóm không còn khả dụng.</span><button class="btn" data-retry="true">Làm mới danh sách</button></div>';
}
function revealMember(body, partial) {
  if (!focusMember) return;
  const button=body.querySelector(`[data-member-tree="${focusMember}"]`);
  if (button) {
    const profile=button.closest('.member-profile');
    profile.open=true;
    if(!profile.hidden&&!body.contains(document.activeElement)&&!viewer.open){
      profile.querySelector('summary').focus({preventScroll:true});
      profile.scrollIntoView({block:'start'});
    }
  } else if (partial) return;
  else body.insertAdjacentHTML('afterbegin',empty('Chưa tìm thấy hồ sơ người gửi','Thành viên có thể nằm ngoài phần lịch sử đã xét hoặc hồ sơ không khả dụng. Hãy quay lại Tin nhắn để xem nguồn.'));
  focusMember=null;
}
async function completeMemberList(group, ticket, signal) {
  const body=$('#view-body'), status=$('#member-coverage');
  const retry=status?.querySelector('[data-retry-members]');
  if (!status || signal.aborted || ticket!==generation || group!==selected) return;
  if (retry) {
    if (document.activeElement===retry) $('#member-filter').focus({preventScroll:true});
    retry.disabled=true;
    status.querySelector('span').textContent='Đang đọc thêm hồ sơ…';
  }
  try {
    const data=await api('members',{group,after:memberAfter},signal);
    if (signal.aborted || ticket!==generation || group!==selected) return;
    const focused=document.activeElement;
    updateMembers(body,data,memberAfter,group);
    const closed=viewer.open&&![...body.querySelectorAll('[data-open-avatar]')].some(link=>link.href===viewer.querySelector('a').href);
    if(closed)closePreview();
    loadMemberNames();
    if (!focused.isConnected || closed) $('#member-filter').focus({preventScroll:true});
    revealMember(body,false);
  } catch(error) {
    if (signal.aborted || ticket!==generation || group!==selected) return;
    if ([401,403,404,409].includes(error.status)) {
      memberAccessLost(error.status);
      return;
    }
    status.innerHTML='<span>Chưa tải hết danh sách. Bạn vẫn có thể xem kết quả tạm.</span><button class="btn" data-retry-members>Thử đọc tiếp</button>';
  }
}
async function pollMemberProfiles(user,group,ticket) {
  clearTimeout(profileTimer);
  try {
    const data=await api('bulk-status',{compact:1});if(ticket!==generation||selected!==group)return;
    const rows=data.groups.flatMap(g=>g.jobs.filter(j=>j.action==='analyze_archive_member'&&String(j.userId)===user).map(j=>({...j,title:g.title,key:g.key})));
    const slot=$(`#member-profile-status-${user}`);if(!slot)return;
    if (!slot.childElementCount) slot.replaceChildren();
    updateJobRows(slot,rows,'member');
    if(rows.some(j=>['queued','running'].includes(j.status)))profileTimer=setTimeout(()=>void pollMemberProfiles(user,group,ticket),4000);
    else if(rows.length){const button=document.querySelector(`[data-member-tree="${user}"]`);if(button)await openMemberTree(user,button);}
  }catch(e){const slot=$(`#member-profile-status-${user}`);if(ticket===generation&&slot)slot.textContent=e.message;}
}
async function completeMemberProfiles(button) {
  const user=button.dataset.completeProfiles||button.dataset.profileMember,group=selected,ticket=generation;
  const slot=$(`#member-profile-status-${user}`);if(!slot)return;
  button.disabled=true;slot.textContent='Đang kiểm tra nguồn và xếp hàng phân tích…';
  try {
    const response=await fetch('/api/action',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({action:button.dataset.completeProfiles?'analyze_missing_member_profiles':'analyze_archive_member',group:button.dataset.profileGroup||group,user:Number(user)})});
    const result=await response.json();if(!response.ok)throw new Error(result.error||'Chưa thể tạo hồ sơ.');
    if(ticket!==generation)return;
    if(result.results&&!result.results.some(r=>['queued','running'].includes(r.status))){slot.textContent=result.results.map(r=>`${r.title}: ${r.detail}`).join(' · ');return;}
    await pollMemberProfiles(user,group,ticket);
  }catch(e){if(ticket===generation)slot.textContent=e.message;}
  finally{button.disabled=false;}
}
async function openAvatarPicker(user,button) {
  const ticket=generation,group=selected,slot=$(`#avatar-picker-${user}`);if(!slot)return;
  button.disabled=true;slot.textContent='Đang đọc ảnh trong nhóm…';
  try {
    const data=await api('media',{group});if(ticket!==generation)return;
    const photos=data.items.filter(m=>m.preview);
    slot.innerHTML=`<p class="note">Chọn ảnh bạn đã xác nhận thuộc thành viên này. Ưu tiên ảnh được chọn → avatar Telegram → ảnh dự phòng. Chỉ hiển thị ảnh xem được trong trang media đầu tiên; không tự nhận dạng danh tính.</p><div class="avatar-choices">${photos.map(m=>`<button class="avatar-choice" data-confirm-avatar="${esc(user)}" data-media-id="${esc(m.id)}" aria-label="Dùng ảnh từ tin ${m.messageId} làm avatar"><img loading="lazy" alt="Ảnh từ tin ${m.messageId}" src="/api/preview?${esc(new URLSearchParams({group,id:m.id}).toString())}"><span>Tin #${m.messageId}</span></button>`).join('')}</div>${photos.length?'':'<p class="note">Chưa có ảnh đã tải phù hợp trong trang này; hiện dùng avatar Telegram.</p>'}`;
  }catch(e){if(ticket===generation)slot.textContent=e.message;}finally{button.disabled=false;}
}
async function confirmAvatar(button) {
  const ticket=generation;button.disabled=true;
  try {
    const response=await fetch('/api/action',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'same-origin',
      body:JSON.stringify({action:'set_member_avatar',group:selected,user:Number(button.dataset.confirmAvatar),mediaId:button.dataset.mediaId})});
    const data=await response.json();if(!response.ok)throw new Error(data.error||'Không lưu được ảnh.');
    if(ticket===generation){focusMember=Number(button.dataset.confirmAvatar);await render();}
  }catch(e){if(ticket===generation){const note=document.createElement('p');note.textContent=e.message;button.after(note);}}finally{button.disabled=false;}
}
const sessionNotice = '<span>Phiên quản trị đã hết hạn.</span><button class="btn" data-reload-session="true">Tải lại trang</button>';
function statsNote() {
  if (statsError?.status === 401) return sessionNotice;
  if (directoryProblem) return `<span>${esc(directoryProblem)}</span><button class="btn" data-retry="true">Làm mới danh sách</button>`;
  if (snapshot.issues.length) return `<span>Chưa đọc được ${fmt(snapshot.issues.length)} nhóm. Danh sách có thể chưa đầy đủ.</span><button class="btn" data-retry="true">Làm mới danh sách</button>`;
  if (!snapshot.groups.length) return '';
  if (statsError) return '<span>Chưa đọc được thống kê. Bạn vẫn có thể mở nhóm.</span><button class="btn" data-retry-stats>Thử lại thống kê</button>';
  if (!stats) return view === 'jobs' ? '<span>Đang đọc tiến độ của nhóm đã chọn…</span>' : '<span>Đang tính số liệu. Bạn có thể mở nhóm ngay.</span>';
  if (!bulkReady()) {
    const matched = snapshot.groups.filter(g => stats.has(g.key)).length;
    const detail = matched < snapshot.groups.length ? `Đã đọc số liệu của ${fmt(matched)} / ${fmt(snapshot.groups.length)} nhóm.` : 'Danh sách nhóm đã thay đổi hoặc thiếu dữ liệu.';
    return `<span>${detail} Hãy làm mới trước khi thao tác hàng loạt.</span><button class="btn" data-retry="true">Làm mới</button>`;
  }
  if ([...stats.values()].some(g => g.mediaLimited)) return '<span>Thống kê media chỉ tính tối đa 2.000 tệp trạng thái mỗi nhóm.</span>';
  return '';
}
function updateStatsNote() {
  const note = $('.stats-note');
  const html = statsNote();
  if (note && note.innerHTML !== html) note.innerHTML = html;
}

function groupStats(group) {
  const g = stats?.get(group.key);
  if (!g) {
    const placeholder = stats || statsError ? '<span aria-label="Chưa có số liệu">—</span>' : '<span class="count-placeholder" aria-label="Đang tính"></span>';
    return [placeholder, placeholder, placeholder, placeholder];
  }
  const archive = g.archiveRag?.available
    ? `${pill(`${fmt(g.archiveRag.sources)} nguồn`)}<small class="secondary">${g.archiveRag.complete?'Đã hết lượt nhập':'Đang nhập'} · từ khóa</small>`
    : group.archived ? pill(g.archiveRag?.blocked?'Kho bị hạn chế':'Chưa lập chỉ mục','neutral') : '';
  const bot = g.rag && !g.rag.unavailable
    ? `<small class="secondary">Kho bot: ${fmt(g.rag.totalEmbeddings)} vector</small>`
    : !group.archived ? pill('Chưa có chỉ mục','neutral') : '';
  return [fmt(g.messages),
    `<span class="number">${fmt(g.media.saved)}</span><small class="secondary">${bytes(g.mediaBytes)}${g.mediaLimited?' · một phần':''}</small>`,
    archive + bot, date(g.latestAt)];
}

function groupTable(groups) {
  if (!groups.length) {
    if (view === 'groups' && groupFilter.trim()) return `<div class="empty"><h2>Không tìm thấy nhóm</h2><p>Thử tìm theo tên khác, ID nhóm hoặc tài khoản.</p><button class="btn" data-clear-groups>Xóa bộ lọc</button></div>`;
    return empty('Chưa có dữ liệu nhóm','Làm mới sau một chu kỳ thu thập để kiểm tra lại.');
  }
  const rows = groups.map(g => {
    const source = g.archived ? 'Tài khoản ' + g.account : 'Kho bot';
    const [messages, media, index, latest] = groupStats(g);
    return `<tr data-scope="${esc(g.key)}">
      <td><button class="group-name" data-group="${esc(g.key)}"><span class="avatar" aria-hidden="true">${esc(Array.from(g.title)[0]?.toUpperCase())}</span><span><strong>${esc(g.title)}</strong><small>${esc(source)} · ${esc(g.chatId)}</small></span></button></td>
      <td class="number">${messages}</td><td>${media}</td><td class="optional">${index}</td><td class="optional number">${latest}</td>
      <td><div class="group-row-actions"><button class="btn" data-config-group="${esc(g.key)}">Cấu hình</button><button class="btn group-chat" data-chat-group="${esc(g.key)}" aria-label="Hỏi kho dữ liệu của ${esc(g.title)} · ${esc(source)}">Hỏi nhóm <span aria-hidden="true">↗</span></button></div></td>
    </tr>`;
  });
  return `<div class="table-wrap group-list"><table><thead><tr><th>Nhóm / nguồn</th><th>Tin nhắn</th><th>Media đã lưu</th><th class="optional">Chỉ mục</th><th class="optional">Tin mới nhất</th><th>Hỏi đáp</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}

function overviewMetrics() {
  const known = snapshot.groups.map(g => stats?.get(g.key)).filter(Boolean);
  const totals = known.reduce((a,g)=>({messages:a.messages+g.messages,media:a.media+(g.media.saved||0),pending:a.pending+(g.media.pending||0)+(g.media.deferred||0),bytes:a.bytes+g.mediaBytes}),{messages:0,media:0,pending:0,bytes:0});
  const complete = known.length === snapshot.groups.length && !snapshot.issues.length && !statsIncomplete;
  const available = known.length > 0 || !snapshot.groups.length && !snapshot.issues.length;
  const total = totals.media + totals.pending;
  const pct = total && complete ? Math.round(totals.media / total * 100) : null;
  const scope = complete ? 'Theo dữ liệu hiện có' : `Trong ${fmt(known.length)} nhóm đã đọc`;
  const cells = [
    [snapshot.groups.length,'Nhóm có dữ liệu','Theo từng tài khoản'],
    [totals.messages,'Tin nhắn',scope],
    [totals.media,'Media đã lưu',complete ? (total ? `${bytes(totals.bytes)} · ${pct}% đã tải` : 'Chưa có tệp') : scope,pct],
    [totals.pending,'Media đang chờ',complete ? 'Bao gồm các lượt thử lại' : scope,pct === null ? null : 100-pct],
  ].map(([value,label,note,progress],i) => {
    const missing = i > 0 && !available;
    const waiting = missing && snapshot.groups.length > 0 && !stats && !statsError;
    return `<div class="metric"><div class="metric-label">${label}</div>
      <strong>${waiting ? '<span class="count-placeholder"></span>' : missing ? '—' : fmt(value)}</strong>
      <small>${waiting?'Đang tính…':missing?'Chưa có số liệu':note}</small>
      ${progress!=null?`<progress aria-label="${label}" class="progress${i===3?' amber':''}" value="${progress}" max="100"></progress>`:''}</div>`;
  });
  return `<div class="metrics">${cells.join('')}</div>`;
}

function overview() {
  return `${heading(...titles.overview)}
    <div id="overview-metrics">${overviewMetrics()}</div>
    <div class="section-title"><h2>Dữ liệu theo nhóm</h2><button class="btn btn-ghost" data-view="groups">Xem tất cả <span aria-hidden="true">↗</span></button></div>
    <div class="stats-note" role="status">${statsNote()}</div>
    ${groupTable(snapshot.groups.slice(0,7))}
    <div class="split"><section class="rail"><h3>Mỗi bước có một trạng thái riêng</h3><div class="flow"><b>01. Thu thập</b><span>→</span><span>02. Phân tích</span><span>→</span><span>03. Lập chỉ mục</span><span>→</span><span>04. Sử dụng</span></div><p class="note">Dữ liệu đã lưu cần được lập chỉ mục trước khi có thể tìm kiếm bằng RAG.</p></section><section class="rail"><h3>Phạm vi được bảo vệ</h3>${snapshot.excluded.length?snapshot.excluded.map(g=>`<div class="exclusion"><span>${esc(g.title)}</span>${pill('Đã loại trừ','amber')}</div>`).join(''):'<p class="note">Không có nhóm trong danh sách tắt.</p>'}<p class="note">Trang quản trị không thay đổi chính sách thu thập của các nhóm.</p></section></div>`;
}
function progress() {
  if (!stats) return `<div class="stats-note" role="status">${statsNote()}</div>${statsError?'':'<div class="loading"><div class="skeleton tall"></div></div>'}`;
  const g = stats.get(selected);
  if (!g) return '<div class="empty"><h2>Chưa có thống kê cho nhóm này</h2><button class="btn" data-retry="true">Làm mới</button></div>';
  const cp=g.checkpoint;
  return `<div class="metrics"><div class="metric"><div class="metric-label">Lịch sử cũ</div><strong>${!g.archived?'Chưa có kho':cp?.historyComplete?'Đã quét':'Đang bổ sung'}</strong><small>${cp?`Mốc tin ${fmt(cp.historyOffset)}`:'Chưa có checkpoint'}</small></div><div class="metric"><div class="metric-label">Mốc bắt kịp tin mới</div><strong>${fmt(cp?.caughtUpThrough)}</strong><small>ID tin đã xác nhận</small></div><div class="metric"><div class="metric-label">Media đã tải</div><strong>${fmt(g.media.saved)}</strong><small>${bytes(g.mediaBytes)}</small></div><div class="metric"><div class="metric-label">Media cần thử lại</div><strong>${fmt(g.media.deferred)}</strong><small>Giữ nguyên trạng thái chờ</small></div></div><section class="rail"><h3>Giới hạn cần biết</h3><p class="note">“Đã quét” nghĩa là đã tới trang lịch sử rỗng mà Telegram trả về. Tin đã xoá trước khi thu thập, lịch sử bị ẩn hoặc tệp hết hạn có thể không lấy lại được.</p><p class="note">${fmt(g.media.unavailable)} media chỉ có metadata hoặc bị bảo vệ. ${fmt(g.media.pending)} media đang chờ tải. ${g.mediaLimited?'Số đếm media được giới hạn theo lượt đọc.':''}</p><p class="note">Cập nhật coverage: ${date(g.coverage?.at)}. ${g.coverage?'Coverage mô tả phần được quét trong chu kỳ, không phải toàn bộ lịch sử.':'Chu kỳ đầu có thể đang chạy; chưa có báo cáo hoàn tất.'}</p></section>`;
}
async function render() {
  if(viewer.open)closePreview();
  stopBulkRead();
  jobRead?.abort();
  memberRead?.abort();
  loadMemberNames=undefined;
  clearTimeout(profileTimer);
  stopTaskCenter?.();stopTaskCenter=undefined;
  stopKnowledgeNetwork?.();stopKnowledgeNetwork=undefined;
  stopWorkflows?.();stopWorkflows=undefined;
  stopModelSettings?.();stopModelSettings=undefined;
  stopArchiveChat?.();stopArchiveChat=undefined;
  const ticket=++generation;
  saveLocation();
  const VIEW_PARENT = {
    groups: 'groups', messages: 'groups', media: 'groups',
    knowledge: 'knowledge', rag: 'knowledge',
    knowledge: 'knowledge', rag: 'knowledge', forge: 'knowledge',
    tasks: 'tasks', jobs: 'tasks', workflows: 'tasks', diagnostics: 'tasks',
  };
  const SUBNAV_GROUPS = {
    groups: [
      ['groups', 'Danh sách nhóm'],
      ['messages', 'Tin nhắn'],
      ['media', 'Thư viện media'],
    ],
    knowledge: [
      ['knowledge', 'Kho tri thức'],
      ['rag', 'Kiểm tra RAG'],
      ['forge', 'Công cụ & DSL'],
    ],
    tasks: [
      ['tasks', 'Trung tâm tác vụ'],
      ['jobs', 'Tiến độ thu thập'],
      ['workflows', 'Quy trình'],
      ['diagnostics', 'Chẩn đoán'],
    ],
  };
  const activeParent = VIEW_PARENT[view] || view;
  const active = navItems.find(item => item.dataset.view === activeParent) || navItems[0];
  const label = active ? active.querySelector('span').textContent : view;
  const ensureSubnav = () => {
    const existing = content.querySelector('#view-subnav');
    const groupTabs = SUBNAV_GROUPS[activeParent];
    if (!groupTabs) { existing?.remove(); return; }
    const bar = document.createElement('nav');
    bar.id = 'view-subnav';
    bar.className = 'subnav-strip';
    bar.setAttribute('aria-label', 'Phân mục');
    bar.innerHTML = groupTabs.map(([id, text]) => `<a class="subnav-tab ${view===id?'active':''}" href="#${id}">${esc(text)}</a>`).join('');
    if (existing) existing.replaceWith(bar);
    else content.prepend(bar);
  };
  for (const item of navItems) {
    item.classList.toggle('active', item === active);
    if (item === active) item.setAttribute('aria-current','page');
    else item.removeAttribute('aria-current');
  }
  document.title = label + ' · Agent OS';
  $('.crumb-active').textContent = label;
  $('#nav-section').textContent = ['chat','overview'].includes(view) ? 'Không gian làm việc'
    : ['config','jobs','tasks','workflows','diagnostics'].includes(view) ? 'Vận hành' : 'Kho dữ liệu';
  content.dataset.page = view;
  const conn = $('#connection');
  let cachedAccounts = [];
  const renderChannelPopover = () => {
    let pop = $('#ch-popover');
    if (pop) { pop.remove(); return; }
    const wrap = conn?.closest('.top-actions');
    if (!wrap) return;
    pop = document.createElement('div');
    pop.id = 'ch-popover';
    pop.className = 'ch-popover';
    const items = cachedAccounts.map(a => `<div class="ch-popover-item">
      <div><span class="ch-popover-dot ${a.enabled?'on':'off'}"></span><strong>${esc(a.displayName)}</strong><small>${esc(a.platform)} · ${esc(a.accountId)} · ${a.mode==='isolated'?'Cô lập':'Legacy'}</small></div>
      <span>${a.enabled?'Bật':'Tắt'}</span>
    </div>`).join('');
    pop.innerHTML = `<div class="ch-popover-head"><span>Trạng thái tài khoản kênh</span><span class="note">${cachedAccounts.length} kênh</span></div>
      ${items || '<p class="note" style="margin:6px 0">Chưa có tài khoản nào.</p>'}
      <div class="ch-popover-foot"><button type="button" class="btn btn-primary" id="ch-pop-manage">Quản lý kênh →</button></div>`;
    wrap.appendChild(pop);
    pop.querySelector('#ch-pop-manage')?.addEventListener('click', () => {
      pop.remove();
      location.hash = 'config';
      setTimeout(() => document.querySelector('[data-cfg-tab="channels"]')?.click(), 60);
    });
    const onOutside = (ev) => {
      if (!pop.contains(ev.target) && ev.target !== conn) {
        pop.remove();
        document.removeEventListener('click', onOutside);
      }
    };
    setTimeout(() => document.addEventListener('click', onOutside), 0);
  };
  if (conn && !conn.dataset.boundChannelsClick) {
    conn.dataset.boundChannelsClick = '1';
    conn.addEventListener('click', () => renderChannelPopover());
  }
  const updateChannelBadge = () => {
    if (!conn) return;
    fetch('/api/config/channels', { credentials: 'same-origin', signal: AbortSignal.timeout(8000) })
      .then(r => (r.ok ? r.json() : null))
      .then(info => {
        cachedAccounts = info?.accounts || [];
        if (!cachedAccounts.length) {
          conn.textContent = 'Chưa có kênh';
          conn.className = 'status-pill';
          return;
        }
        const activeCount = cachedAccounts.filter(a => a.enabled).length;
        conn.textContent = `${activeCount}/${cachedAccounts.length} kênh bật`;
        conn.className = activeCount > 0 ? 'status-pill ok' : 'status-pill';
      })
      .catch(() => {
        conn.textContent = 'Xem kênh';
      });
  };
  updateChannelBadge();
  setTimeout(ensureSubnav, 0);
  if (view === 'config') {
    conn.textContent = 'Quản trị cục bộ';
    conn.className = 'status-pill';
    content.innerHTML = `${heading(...titles.config)}<div id="view-body" aria-busy="true"><div class="loading"><div class="skeleton"></div><div class="skeleton tall"></div></div></div>`;
    const body = $('#view-body');
    try {
      const config = await api('config');
      if (ticket !== generation) return;
      stopModelSettings = mountModelSettings(body, config, esc);
    } catch (error) {
      if (ticket !== generation) return;
      body.innerHTML = `<div class="empty error-box" role="alert"><h2>Chưa tải được cấu hình</h2><p>${esc(error.message)}</p>
        <button class="btn" ${error.status === 401 ? 'data-reload-session' : 'data-retry'}="true">Tải lại</button></div>`;
    } finally { body.removeAttribute('aria-busy'); }
    return;
  }
  if (!snapshot && view !== 'chat') {
    updateChannelBadge();
    content.innerHTML = `${heading(view==='tasks'?'Trung tâm tác vụ':titles[view][0],'Đang đọc danh sách nhóm…')}
      <div class="loading" aria-busy="true"><div class="skeleton wide"></div><div class="skeleton tall"></div></div>`;
    await load();
    return;
  }
  const online = snapshot?.runtime?.mtprotoOk && Date.now()-Date.parse(snapshot.runtime.updatedAt)<180000;
  conn.textContent = view==='chat' ? 'Chat nội bộ' : online ? 'Telegram đã kết nối' : 'Telegram ngoại tuyến';
  conn.className = 'status-pill' + (view==='chat'||online?'':' warn');
  if (view==='chat') {
    content.innerHTML=`${heading('Chat kho dữ liệu','Chọn phạm vi để hỏi về tin nhắn, tài liệu hoặc ảnh đại diện.')}<div id="archive-chat"></div>`;
    stopArchiveChat=mountArchiveChat($('#archive-chat'),chatAll ? 'all' : selected, key => {
      if (key === 'all') chatAll = true;
      else selectGroup(key);
      saveLocation();
    });return;
  }
  if (view==='overview') {
    content.innerHTML=`<div id="setup-wizard-slot"></div>` + overview();
    requestStats(ticket);
    void (async () => {
      try {
        const sr = await fetch('/api/setup-status', { credentials: 'same-origin' });
        if (!sr.ok || ticket !== generation) return;
        const s = await sr.json();
        const slot = document.getElementById('setup-wizard-slot');
        if (!slot || !s?.needsSetup) return;
        const steps = Object.values(s.steps || {});
        slot.innerHTML = `<section class="fg-card" style="margin-bottom:16px;border-color:rgba(245,158,11,.45);background:rgba(245,158,11,.06)">
          <div class="fg-card-head">
            <div>
              <h2>Thiết lập ban đầu (Setup Wizard)</h2>
              <p>Hệ thống chưa có đủ cấu hình AI Provider hoặc Telegram Bot. Hoàn thành từng bước trong màn <b>Cấu hình</b>:</p>
            </div>
            <a class="btn btn-primary" href="#config">Mở Cấu hình →</a>
          </div>
          <div class="fg-flow">${steps.map((st, i) => `<div><b>${st.ready ? '✓' : (i + 1) + '.'} ${esc(st.label)}</b><span>${st.ready ? 'Đã sẵn sàng' : 'Cần cấu hình'}</span></div>`).join('')}</div>
        </section>`;
      } catch { /* non-fatal */ }
    })();
    return;
  }
  if (view==='tasks') {
    content.innerHTML=`${heading('Trung tâm tác vụ','Xem việc đang chạy, việc chờ xử lý và kết quả gần nhất.')}<div id="task-center"></div>`;
    stopTaskCenter=mountTaskCenter($('#task-center'),api);return;
  }
  if (view==='forge') {
    await mountForgeView(content);
    ensureSubnav();
    return;
  }
  if (view==='groups') {
    content.innerHTML=`${heading(...titles.groups)}
      <div class="search-bar group-search"><div class="field"><label for="group-filter">Tìm theo tên nhóm, ID hoặc tài khoản</label>
        <input id="group-filter" type="search" placeholder="Nhập tên hoặc ID…" value="${esc(groupFilter)}">
      </div><span id="group-count" class="note" role="status"></span></div>
      ${bulkControls()}<div class="stats-note" role="status">${statsNote()}</div><div id="group-table"></div><div id="group-config-panel" style="margin-top:16px"></div>`;
    filterGroups();
    const bulk = $('.bulk-controls > details');
    bulk?.addEventListener('toggle', () => {
      if (ticket !== generation) return;
      if (bulk.open && !bulkRead && statsError?.status !== 401) void pollBulk(ticket);
      else if (!bulk.open) stopBulkRead();
    });
    requestStats(ticket);
    return;
  }
  content.innerHTML=`${heading(...titles[view])}${snapshot.groups.length?context():''}<div id="view-body"><div class="loading"><div class="skeleton"></div><div class="skeleton tall"></div></div></div>`;
  const body=$('#view-body');
  if(!(view==='knowledge'&&knowledgeAll)&&!hasSelection()){
    body.innerHTML=snapshot.groups.length
      ? empty('Nhóm đã chọn không còn khả dụng','Chọn một nhóm khác ở phần Phạm vi dữ liệu để tiếp tục.')
      : empty('Chưa có dữ liệu nhóm','Kho lưu trữ sẽ bổ sung dữ liệu theo từng chu kỳ.');
    return;
  }
  if(view==='workflows'){
    try {
      const {mountWorkflows}=await import('./workflows.js');
      if(ticket!==generation)return;
      if(!document.querySelector('link[data-workflows]')){const css=document.createElement('link');css.rel='stylesheet';css.href='/workflows.css';css.dataset.workflows='';document.head.append(css);}
      stopWorkflows=mountWorkflows(body,selected,snapshot.groups.find(item=>item.key===selected)?.title);
    } catch {if(ticket===generation)body.innerHTML=empty('Máy chủ quản trị cần được cập nhật','Khởi động lại console bằng bản build mới để mở trình sửa quy trình. Các trang dữ liệu hiện có vẫn sử dụng được.');}
    return;
  }
  try {
    let html='', knowledgeGraph, memberPage;
    if(view==='messages') {
      const data=await api('messages',{group:selected,...(before?{before}:{}),...(search?{q:search}:{})});
      const senderSources=senderMessageIds(data.items);
      html=`<form id="message-search" class="search-bar"><div class="field"><label for="message-query">Tìm trong lịch sử đã lưu của nhóm</label><input id="message-query" value="${esc(search)}" placeholder="Từ khoá cần tìm…"></div><button class="btn btn-primary">Tìm tin</button></form>${data.items.length?`<div class="messages">${data.items.map(m=>`<article class="message"><div><time>${date(m.date)}</time><div class="source-id">Tin #${m.id}${m.topicId?` · chủ đề ${m.topicId}`:''}</div></div><div>${renderMessageSender(m,selected,senderSources)}<div class="message-head">${pill(m.outgoing?'Tài khoản của bạn':'Tin trong nhóm','neutral')}${m.deleted?pill('Đã nhận dấu xoá','amber'):''}${m.editedAt?pill('Có chỉnh sửa','amber'):''}${m.media?pill(m.media.kind,'neutral'):''}</div><p>${esc(m.text||'Tin này không có phần văn bản.')}</p><small class="secondary">${fmt(m.revisions)} phiên bản${m.replyToMessageId?` · Trả lời tin #${m.replyToMessageId}`:''}</small><details><summary>Phân tích cục bộ & nguồn</summary><p>${fmt(m.analysis?.words)} từ · ${fmt(m.analysis?.characters)} ký tự<br>Từ khoá: ${esc((m.analysis?.keywords||[]).slice(0,8).map(x=>x.term).join(', '))}<br>Chưa phân tích ngữ nghĩa media. Nguồn: tin #${m.id} trong nhóm đang chọn.</p></details></div></article>`).join('')}</div>`:empty('Chưa có tin phù hợp',data.note||'Không tìm thấy trong phần lịch sử vừa quét. Có thể tiếp tục trang sau.')}<div class="pagination">${data.next?`<button class="btn" data-before="${data.next}">Xem tin cũ hơn</button>`:''}${before?'<button class="btn btn-ghost" data-latest="true">Về tin mới nhất</button>':''}<span>Đã xét ${fmt(data.scanned)} bản ghi trong lượt này.</span></div>`;
    } else if(view==='media') {
      const data=await api('media',{group:selected,...(mediaAfter?{after:mediaAfter}:{})});
      const labels={saved:'Đã lưu',pending:'Đang chờ',deferred:'Thử lại sau',unavailable:'Chỉ metadata'};
      html=data.items.length?`<div class="gallery">${data.items.map(m=>`<article class="media-card">${m.preview?`<a class="media-preview" aria-label="Xem ảnh từ tin ${esc(m.messageId)}" aria-haspopup="dialog" href="/api/preview?${new URLSearchParams({group:selected,id:m.id})}" target="_blank" rel="noopener"><img loading="lazy" alt="Ảnh từ tin ${m.messageId}" src="/api/preview?${new URLSearchParams({group:selected,id:m.id})}"></a>`:`<div class="media-placeholder"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 2h8l4 4v16H6zM14 2v5h4M9 12h6M9 16h6"/></svg><span>${m.status==='saved'?'Chưa hỗ trợ xem trước':m.status==='unavailable'?'Chỉ có thông tin tệp':'Chưa tải nội dung tệp'}</span></div>`}<div class="caption"><strong>${esc(m.media.fileName||`Media của tin #${m.messageId}`)}</strong>${pill(labels[m.status]||m.status,m.status==='saved'?'':'amber')}<small class="secondary">Tin #${m.messageId} · ${bytes(m.bytes||m.media.sizeBytes)}${m.attempts?` · ${m.attempts} lượt thử`:''}</small>${m.reason?`<small>Lý do: ${esc(m.reason)}</small>`:''}${m.retryAt?`<small>Thử lại sau ${date(m.retryAt)}</small>`:''}</div></article>`).join('')}</div>`:empty('Chưa có media','Kiểm tra tiến độ thu thập hoặc mở Thao tác nhóm để đồng bộ tệp.') + '<button class="btn empty-next" data-view="jobs">Xem tiến độ thu thập</button>';
      html+=`<div class="pagination">${data.next?`<button class="btn" data-media-after="${esc(data.next)}">Xem thêm media</button>`:''}${mediaAfter?'<button class="btn btn-ghost" data-media-reset="true">Về trang đầu</button>':''}</div>`;
    } else if(view==='rag') {
      const data=await api('rag',{group:selected,q:search});
      html=renderRagLab(data,search);
    } else if(view==='diagnostics') {
      html=renderDiagnostics(await api('diagnostics',{group:selected}));
    } else if(view==='knowledge'&&knowledgeAll) {
      const sources=await loadKnowledgeOverview(snapshot.groups,api,()=>ticket===generation,(done,total)=>{
        if(ticket===generation)body.textContent=`Đang đọc tri thức ${done} / ${total} nhóm…`;
      });
      if(ticket!==generation)return;
      knowledgeGraph=combineKnowledgeGraphs(sources);
      html=`<div id="knowledge-explorer"></div><details class="network-catalog"><summary>Nguồn dữ liệu của ${sources.length} nhóm</summary><div class="table-wrap"><table><thead><tr><th>Nhóm</th><th>Tài sản</th><th>Bản chắt lọc</th><th>Trạng thái</th></tr></thead><tbody>${sources.map(({group,graph,errors})=>`<tr><td><button class="btn btn-ghost" data-knowledge-group="${esc(group.key)}">${esc(group.title)}</button></td><td>${graph.totals.assets}</td><td>${graph.totals.extractions}</td><td>${esc(errors.length?errors.join(' · '):graph.nodes.length?'Đã đọc': 'Chưa có tri thức / chắt lọc')}</td></tr>`).join('')}</tbody></table></div></details>`;
    } else if(view==='knowledge') {
      const [knowledge,extracted]=await Promise.all([api('knowledge',{group:selected}),api('extracted',{group:selected})]);
      knowledgeGraph=buildKnowledgeGraph(knowledge,extracted);
      const catalog=search?await api('extracted',{group:selected,q:search}):extracted;
      html=`<div id="knowledge-explorer"></div><details class="network-catalog" ${search?'open':''}><summary>Danh mục bản chắt lọc &amp; bằng chứng archive</summary>${renderExtracted(catalog,search)}</details>`;
    } else if(view==='members') {
      memberRead=new AbortController();
      const quick=!memberAfter||focusMember;
      body.insertAdjacentHTML('afterbegin','<p class="note" role="status">Đang đọc hồ sơ trong nhóm đã chọn…</p>');
      memberPage=await api('members',{group:selected,after:memberAfter,...(quick?{preview:1}:{})},memberRead.signal);
      if(ticket!==generation)return;
      html=renderMembers(memberPage,memberAfter,selected);
    } else if(view==='jobs') {html=progress();requestStats(ticket);}
    if(ticket===generation) { body.innerHTML=html;
      if(knowledgeGraph)stopKnowledgeNetwork=mountKnowledgeNetwork($('#knowledge-explorer'),knowledgeGraph,{scope:knowledgeAll?'all-groups':selected});
      if(memberPage){
        revealMember(body,memberPage.preview);
        loadMemberNames=memberNameLoader(selected,ticket,memberRead.signal);
        loadMemberNames();
        if(memberPage.preview)void completeMemberList(selected,ticket,memberRead.signal);
      }
      if(view==='messages'){
        memberRead=new AbortController();
        memberNameLoader(selected,ticket,memberRead.signal)();
      }
      if(!(view==='knowledge'&&knowledgeAll))void pollJobs(selected,ticket); }
  } catch(error) {if(ticket===generation) body.innerHTML=`<div class="empty error-box"><h2>Chưa đọc được dữ liệu</h2><p>${esc(error.message)}</p><button class="btn btn-primary" data-retry="true">Thử lại</button></div>`;}
}
// Cache only the statistics for the current directory. Never switch scope on their arrival.
let stats, statsError = '', statsRequest, statsIncomplete = false;
const bulkReady = () => stats && !directoryProblem && !statsError && !statsIncomplete && !snapshot.issues.length && stats.size === snapshot.groups.length && snapshot.groups.every(g=>stats.has(g.key));
function requestStats(ticket) {
  if (stats || statsError || !snapshot.groups.length) return;
  const directory = snapshot;
  if (!statsRequest) {
    statsError = '';
    statsRequest = api('overview').then(response => {
      if (directory !== snapshot || statsError?.status === 401) return;
      stats = new Map(response.groups.map(g => [g.key,g]));
      statsIncomplete = Boolean(response.issues?.length) || stats.size !== response.groups.length;
      $('#updated').textContent = `Thống kê lúc ${date(response.at)}`;
    }).catch(error => {
      if (directory === snapshot && statsError?.status !== 401) statsError = error;
    });
  }
  void statsRequest.then(() => {
    if (ticket !== generation || directory !== snapshot) return;
    if (view === 'jobs') {
      $('#view-body').innerHTML = progress();
      return;
    }
    const note = $('.stats-note');
    if (!note) return;
    updateStatsNote();
    if (view === 'overview') $('#overview-metrics').innerHTML = overviewMetrics();
    if (view === 'groups') {
      if (statsError?.status === 401) expireBulkSession(statsError);
      updateBulkButtons();
      if ($('#bulk-targets')) $('#bulk-targets').innerHTML = bulkTargets();
    }
    // Keep the filter, selected button, open disclosure and scroll position intact.
    const byKey = new Map(snapshot.groups.map(g=>[g.key,g]));
    for (const row of document.querySelectorAll('.group-list tr[data-scope]')) {
      const group = byKey.get(row.dataset.scope);
      if (group) groupStats(group).forEach((html,i) => { row.cells[i+1].innerHTML = html; });
    }
  });
}

function updateBulkButtons() {
  const disabled = refreshing || bulkPending || !snapshot || !bulkReady();
  document.querySelectorAll('[data-bulk]').forEach(button => { button.disabled = disabled; });
}

async function load() {
  if (view === 'chat' || view === 'config') { await render(); return; }
  const request = ++overviewRequest;
  const startGeneration = generation;
  refreshing = $('#refresh').disabled = true;
  updateBulkButtons();
  try {
    const response = await api('groups');
    if (request !== overviewRequest || generation !== startGeneration) return;
    snapshot = response;
    directoryProblem = '';
    snapshot.groups.sort((a,b)=>a.title.localeCompare(b.title,'vi') || a.key.localeCompare(b.key));
    stats = statsRequest = undefined;
    statsError = '';
    statsIncomplete = false;
    if (!selected) selected = snapshot.groups[0]?.key || '';
    $('#updated').textContent = `Danh sách lúc ${date(snapshot.at)}`;
    await render();
  } catch (error) {
    if (request !== overviewRequest || generation !== startGeneration || view === 'chat') return;
    if (snapshot && error.status !== 401) {
      directoryProblem = 'Chưa làm mới được. Vẫn hiển thị dữ liệu lần trước.';
      if (view === 'groups' || view === 'overview') {
        updateBulkButtons();
        $('#bulk-targets')?.replaceChildren();
        updateStatsNote();
        return;
      }
      const warning = document.createElement('p');
      warning.className = 'directory-warning';
      warning.setAttribute('role','alert');
      warning.textContent = directoryProblem;
      content.querySelector('[data-refresh-error]')?.remove();
      warning.dataset.refreshError = '';
      content.prepend(warning);
      return;
    }
    stopBulkRead();
    jobRead?.abort();
    memberRead?.abort();
    if (viewer.open) closePreview();
    clearTimeout(profileTimer);
    generation++;
    snapshot = undefined;
    const auth = error.status === 401;
    const conn = $('#connection');
    conn.textContent = auth ? 'Chưa xác thực' : 'Lỗi tải dữ liệu';
    conn.className = 'status-pill err';
    content.innerHTML = auth
      ? `${heading('Kết nối quản trị cục bộ','Mở trực tiếp địa chỉ admin trên trình duyệt của máy này.')}<div class="empty error-box auth-gate"><h2>Cần mở lại trang cục bộ</h2><p>${esc(error.message)}</p><p>Nhập <code>${esc(location.origin)}/</code> vào thanh địa chỉ hoặc tải lại trang để tạo phiên.</p><button class="btn btn-primary" data-reload-session="true">Tải lại trang</button></div>`
      : `${heading('Chưa tải được danh sách nhóm','Kiểm tra kết nối và thử lại.')}<div class="empty error-box" role="alert"><p>${esc(error.message)}</p><button class="btn btn-primary" data-retry="true">Thử lại</button></div>`;
  }
  finally {
    if (request === overviewRequest) {
      refreshing = $('#refresh').disabled = false;
      updateBulkButtons();
    }
  }
}
async function pollJobs(group,ticket) {
  if (ticket!==generation || group!==selected) return;
  const feed=$('#job-feed');
  if (!feed) return;
  const status=$('#job-read-status'), previous=$('#job-history');
  const retry=status.querySelector('[data-retry-jobs]');
  if (retry) retry.disabled=true;
  const request = ++jobRequest;
  clearTimeout(jobTimer);
  jobRead?.abort();
  const controller=jobRead=new AbortController();
  try {
    const res=await api('actions',{group},controller.signal);
    if(request!==jobRequest||ticket!==generation||group!==selected)return;
    status.replaceChildren();
    feed.hidden=!res.jobs?.length && !$('#job-submit-status').textContent;
    feed.parentElement.hidden = feed.hidden;
    const jobs=res.jobs||[], history=jobs.filter(j=>j.historical);
    previous.hidden=!history.length;
    previous.firstElementChild.textContent=`Lịch sử ${history.length} lượt trước`;
    updateJobRows(feed.querySelector('.job-list'),jobs.filter(j=>!j.historical),'group');
    updateJobRows(previous.lastElementChild,history,'group');
    if (retry) (feed.hidden ? $('#group-select') : feed.parentElement.firstElementChild).focus();
    if(res.jobs?.some(j=>j.status==='running'||j.status==='queued'))jobTimer=setTimeout(()=>void pollJobs(group,ticket),2000);
  }catch(error){
    if(controller.signal.aborted||request!==jobRequest||ticket!==generation||group!==selected)return;
    feed.parentElement.hidden=feed.hidden=false;
    if (error.status===401) {
      for (const list of feed.querySelectorAll('.job-list')) list.replaceChildren();
      previous.hidden=true;
      status.innerHTML=sessionNotice;
      return;
    }
    const note=feed.querySelector('article')?'Bên dưới là kết quả lần trước.':'Các tác vụ đã xếp hàng vẫn tiếp tục.';
    status.innerHTML=`<p>Chưa đọc được tiến độ. ${note}</p><button class="btn" data-retry-jobs>Thử lại tiến độ</button>`;
  }finally{
    if(jobRead===controller)jobRead=undefined;
    if(retry)retry.disabled=false;
  }
}
const viewer=$('#image-viewer');
function loadPreview() {
  const stage=viewer.querySelector('.image-stage');
  const status=viewer.querySelector('[role=status]');
  const original=viewer.querySelector('a');
  const retry=viewer.querySelector('[data-reload-image]');
  const image=new Image();
  image.alt=$('#image-title').textContent;
  if(document.activeElement===retry)viewer.querySelector('[data-close-image]').focus();
  original.hidden=retry.hidden=true;
  status.textContent='Đang tải ảnh…';
  stage.replaceChildren(image);
  image.onload=()=>{
    if(!stage.contains(image))return;
    original.hidden=false;
    status.textContent=image.naturalWidth+' × '+image.naturalHeight+' px';
  };
  image.onerror=()=>{
    if(!stage.contains(image))return;
    stage.replaceChildren();
    status.textContent='Chưa mở được ảnh. Tệp hoặc quyền xem có thể đã thay đổi.';
    retry.hidden=false;
  };
  image.src=original.href;
}
function closePreview(){
  if(viewer.open)viewer.close();
  viewer.querySelector('.image-stage').replaceChildren();
  viewer.querySelector('a').removeAttribute('href');
  viewer.querySelector('[role=status]').textContent='';
  viewer.querySelector('a').hidden=viewer.querySelector('[data-reload-image]').hidden=true;
  $('#image-title').textContent=$('#image-context').textContent='';
}
viewer.addEventListener('cancel',event=>{event.preventDefault();closePreview();});
viewer.querySelector('[data-close-image]').addEventListener('click',closePreview);
viewer.querySelector('[data-reload-image]').addEventListener('click',loadPreview);
document.addEventListener('click',event=>{
  const link=event.target.closest('a[data-open-avatar],a.media-preview,.archive-chat-avatar a');
  if(!link||event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.altKey||event.shiftKey||!viewer.showModal)return;
  event.preventDefault();
  const url=new URL(link.href);
  const picker=$(link.closest('#archive-chat')?'#archive-chat-scope':'#group-select');
  if(!picker?.value||url.origin!==location.origin||url.searchParams.get('group')!==picker.value||
      !['/api/avatar','/api/preview'].includes(url.pathname))return;
  const profile=link.closest('.member-profile');
  const title=profile?.querySelector('summary .member-avatar')?.alt
    ||link.closest('.archive-chat-answer')?.querySelector('[data-chat-part=reply] p')?.textContent
    ||link.querySelector('img')?.alt||'Xem ảnh';
  $('#image-title').textContent=title;
  $('#image-context').textContent=picker.selectedOptions[0].textContent;
  viewer.querySelector('a').href=url.href;
  viewer.showModal();
  loadPreview();
});
function photoStatus(img, state) {
  const profile=img.closest('.member-profile');
  if(!profile||!img.closest('summary'))return;
  const actions=profile.querySelector('.member-photo-actions');
  if(!actions)return;
  actions.querySelector('[data-open-avatar]').hidden=state!=='ready';
  actions.querySelector('[data-retry-photo]').hidden=state!=='error';
  actions.querySelector('[data-photo-status]').textContent=state==='error'
    ? 'Chưa tải được ảnh. Telegram có thể giới hạn quyền xem hoặc chưa có ảnh.'
    : state==='loading'?'Đang tải ảnh đại diện…':'';
}
document.addEventListener('load',event=>{
  if(event.target instanceof HTMLImageElement&&event.target.classList.contains('member-avatar')){
    event.target.classList.add('is-loaded');event.target.hidden=false;
    const label=event.target.parentElement?.querySelector('.avatar-fallback');if(label)label.hidden=true;
    photoStatus(event.target,'ready');
  }
},true);
document.addEventListener('error',event=>{
  if(event.target instanceof HTMLImageElement&&event.target.classList.contains('member-avatar')){photoStatus(event.target,'error');event.target.hidden=true;const label=event.target.parentElement?.querySelector('.avatar-fallback');if(label){label.hidden=false;label.title='Avatar chữ từ tên hiển thị. Telegram chưa cung cấp ảnh hoặc lượt tải ảnh chưa thành công.';}return;}
  if(event.target instanceof HTMLImageElement&&event.target.closest('.media-card')){
    const note=document.createElement('div');note.className='media-placeholder';note.textContent='Không mở được ảnh: tệp có thể thiếu, quá lớn hoặc phiên xem đã hết hạn.';(event.target.closest('.media-preview')||event.target).replaceWith(note);
  }
},true);
document.addEventListener('click',event=>{
  const button=event.target.closest('button');if(!button)return;
  if (button.classList.contains('panel-toggle')) {
    const panel = document.getElementById(button.getAttribute('aria-controls'));
    panel.hidden = !panel.hidden;
    button.setAttribute('aria-expanded', String(!panel.hidden));
    return;
  }
  if (button.hasAttribute('data-retry-bulk')) { void pollBulk(generation); return; }
  if (button.hasAttribute('data-retry-jobs')) { void pollJobs(selected,generation); return; }
  if (button.hasAttribute('data-retry-members')) { void completeMemberList(selected,generation,memberRead.signal); return; }
  if (button.hasAttribute('data-retry-names')) {
    $('#member-filter').focus({preventScroll:true});
    for (const el of document.querySelectorAll('#member-list [data-name-state="failed"]')) delete el.dataset.nameState;
    loadMemberNames();
    return;
  }
  if (button.hasAttribute('data-clear-groups')) {
    const field = $('#group-filter');
    groupFilter = field.value = '';
    filterGroups();
    field.focus();
    return;
  }
  if (button.hasAttribute('data-retry-stats')) {
    statsError = '';
    statsRequest = undefined;
    if (view === 'jobs') $('#view-body').innerHTML = progress();
    else {
      $('.stats-note').innerHTML = statsNote();
      if (view === 'overview') $('#overview-metrics').innerHTML = overviewMetrics();
    }
    requestStats(generation);
    return;
  }
  if (button.hasAttribute('data-config-group')) {
    const gKey = button.getAttribute('data-config-group');
    const panel = $('#group-config-panel');
    if (!panel || !gKey) return;
    panel.innerHTML = '<div class="loading"><div class="skeleton"></div></div>';
    void (async () => {
      try {
        const cfg = await api('group-config', { key: gKey });
        const p = cfg.profile || {};
        const groupInfo = snapshot.groups.find(x => x.key === gKey);
        const title = p.title || groupInfo?.title || gKey;
        panel.innerHTML = `<section class="gc-card" aria-label="Cấu hình nhóm">
          <div class="gc-head">
            <div>
              <h3 class="gc-title">${esc(title)}</h3>
              <p class="gc-meta">Chat ID: <code>${esc(cfg.chatId)}</code> · Alias: ${esc(p.alias || 'Chưa đặt')} · Voice Echo: ${esc(p.voiceEchoMode)} · Face Guard: ${esc(p.faceGuardMode)}</p>
            </div>
            <label class="gc-switch"><input type="checkbox" id="gc-enabled" ${cfg.enabled ? 'checked' : ''}><span id="gc-enabled-label">${cfg.enabled ? 'Bot đang BẬT' : 'Bot đang TẮT'}</span></label>
          </div>
          <div class="gc-body">
            <div class="gc-grid">
              <div class="gc-field"><label for="gc-mode">Chế độ trò chuyện</label>
                <select id="gc-mode">${['strict','followup','lurker','social','party'].map(m=>`<option value="${m}" ${p.chatMode===m?'selected':''}>${m}</option>`).join('')}</select>
              </div>
              <div class="gc-field"><label for="gc-model">Model ưu tiên</label>
                <select id="gc-model">${['agy','proxy'].map(m=>`<option value="${m}" ${p.preferredModel===m?'selected':''}>${m}</option>`).join('')}</select>
              </div>
            </div>
            <div class="gc-field"><label for="gc-rules">RULES.md của nhóm (chỉnh sửa trực tiếp)</label>
              <textarea id="gc-rules" rows="9" placeholder="Mỗi quy tắc một dòng bắt đầu bằng dấu - ...">${esc(cfg.rulesMd || '')}</textarea>
            </div>
            <div class="gc-field">
              <label>Thành viên đã ghi nhận (${(cfg.members || []).length})</label>
              <div class="gc-members">${
                (cfg.members || []).length
                  ? (cfg.members || []).map(m => `<a class="gc-member-chip" href="#members" title="Xem hồ sơ & rule riêng"><span>${esc(m.displayName)}${m.username ? ` (@${esc(m.username.replace(/^@/,''))})` : ''}</span>${m.hasPersonalRules ? '<span class="chip-rule">Rule</span>' : ''}</a>`).join('')
                  : '<span class="note">Chưa có danh sách thành viên trong MEMBERS.json.</span>'
              }</div>
            </div>
          </div>
          <div class="gc-foot">
            <label class="ch-check" style="color:var(--ink-secondary)"><input type="checkbox" id="gc-notify" checked> <span>Gửi thông báo vào nhóm khi đổi trạng thái bật/tắt</span></label>
            <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
              <span id="gc-status" class="note" role="status">Áp dụng ngay, không cần restart.</span>
              <button type="button" class="btn btn-ghost" id="gc-close">Đóng</button>
              <button type="button" class="btn btn-primary" id="gc-save" data-gc-key="${esc(gKey)}">Lưu cấu hình nhóm</button>
            </div>
          </div>
        </section>`;
        panel.querySelector('#gc-enabled')?.addEventListener('change', (e) => {
          const lbl = panel.querySelector('#gc-enabled-label');
          if (lbl) lbl.textContent = e.target.checked ? 'Bot đang BẬT' : 'Bot đang TẮT';
        });
        panel.querySelector('#gc-close')?.addEventListener('click', () => { panel.innerHTML = ''; });
        panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      } catch (err) {
        panel.innerHTML = `<p class="directory-warning">${esc(err?.message || 'Không tải được cấu hình nhóm.')}</p>`;
      }
    })();
    return;
  }
  if (button.id === 'gc-save') {
    const gKey = button.getAttribute('data-gc-key');
    const st = $('#gc-status');
    if (!gKey) return;
    button.disabled = true;
    if (st) st.textContent = 'Đang lưu...';
    void (async () => {
      try {
        const saveRes = await fetch('/api/group-config', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            key: gKey,
            enabled: Boolean($('#gc-enabled')?.checked),
            notifyGroup: Boolean($('#gc-notify')?.checked),
            chatMode: $('#gc-mode')?.value,
            preferredModel: $('#gc-model')?.value,
            rulesMd: $('#gc-rules')?.value ?? '',
          }),
        });
        const saveData = await saveRes.json().catch(() => ({}));
        if (!saveRes.ok) throw new Error(saveData.error || 'Lưu thất bại');
        if (st) st.textContent = saveData.notified ? '✅ Đã lưu & gửi thông báo vào nhóm!' : '✅ Đã lưu thành công!';
      } catch (err) {
        if (st) st.textContent = '❌ ' + (err?.message || 'Lưu thất bại');
      } finally {
        button.disabled = false;
      }
    })();
    return;
  }
  if (button.hasAttribute('data-member-rules')) {
    const uid = button.getAttribute('data-member-rules');
    const box = document.getElementById(`member-rules-${uid}`);
    if (!uid || !box) return;
    if (box.innerHTML.trim()) { box.innerHTML = ''; return; }
    box.innerHTML = '<p class="note">Đang tải rule riêng...</p>';
    void (async () => {
      try {
        const res = await api('member-rules', { user: uid });
        box.innerHTML = `<div class="member-rules-box">
          <strong>Rule riêng (.bot/members/${esc(uid)}/RULES.md)</strong>
          <textarea rows="6" id="mr-text-${esc(uid)}" placeholder="Chưa có rule riêng cho thành viên này. Mỗi dòng bắt đầu bằng dấu - ...">${esc(res.rulesMd || '')}</textarea>
          <div style="display:flex;gap:8px;align-items:center">
            <button type="button" class="btn btn-primary" data-save-member-rules="${esc(uid)}">Lưu rule riêng</button>
            <span class="note" id="mr-status-${esc(uid)}"></span>
          </div>
        </div>`;
      } catch (err) {
        box.innerHTML = `<p class="note is-error">${esc(err?.message || 'Không tải được rule riêng.')}</p>`;
      }
    })();
    return;
  }
  if (button.hasAttribute('data-save-member-rules')) {
    const uid = button.getAttribute('data-save-member-rules');
    const st = document.getElementById(`mr-status-${uid}`);
    const txt = document.getElementById(`mr-text-${uid}`)?.value ?? '';
    if (st) st.textContent = 'Đang lưu...';
    void (async () => {
      try {
        const r = await fetch('/api/member-rules', {
          method: 'POST', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ userId: uid, rulesMd: txt }),
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || 'Lưu thất bại');
        if (st) st.textContent = '✅ Đã lưu rule riêng!';
      } catch (err) {
        if (st) st.textContent = '❌ ' + (err?.message || 'Lưu thất bại');
      }
    })();
    return;
  }
  if (button.hasAttribute('data-member-mentions')) {
    const uid = button.getAttribute('data-member-mentions');
    const groupKey = button.getAttribute('data-member-mentions-group') || selected || '';
    const box = document.getElementById(`member-mentions-${uid}`);
    if (!uid || !box) return;
    if (box.innerHTML.trim()) { box.innerHTML = ''; return; }
    const renderMentionPanel = (res) => {
      const blocked = Boolean(res.deniedAll) || (Array.isArray(res.deniedTopics) && res.deniedTopics.length > 0);
      const badge = res.deniedAll
        ? '<span class="pill amber">Đang chặn @mention toàn nhóm</span>'
        : blocked
          ? `<span class="pill amber">Đang chặn theo chủ đề: ${esc(res.deniedTopics.join(', '))}</span>`
          : '<span class="pill">Đang cho phép @mention</span>';
      const blocker = res.blockingEvent
        ? `<p class="note"><strong>Tin nhắn gốc gây chặn (#${esc(res.blockingEvent.seq)}${res.blockingEvent.createdAt ? ' · ' + esc(res.blockingEvent.createdAt.slice(0, 16).replace('T', ' ')) : ''}):</strong> "${esc(res.blockingEvent.question)}"</p>`
        : '';
      const topicsHtml = (Array.isArray(res.deniedTopics) && res.deniedTopics.length > 0 && !res.deniedAll)
        ? `<div class="member-actions-row">${res.deniedTopics.map(t => `<button type="button" class="btn" data-unblock-member-mentions="${esc(uid)}" data-unblock-group="${esc(groupKey)}" data-unblock-topic="${esc(t)}">Gỡ chặn chủ đề "${esc(t)}"</button>`).join('')}</div>`
        : '';
      const historyRows = Array.isArray(res.events) && res.events.length
        ? `<details style="margin-top:8px"><summary class="note">Lịch sử yêu cầu liên quan "tag" (${res.events.length})</summary><ul class="note" style="margin:6px 0 0;padding-left:18px">${res.events.slice(-10).reverse().map(e => `<li><strong>#${esc(e.seq)}</strong> [${esc(e.action)}${e.topic ? ':' + esc(e.topic) : ''}] ${esc(e.createdAt ? e.createdAt.slice(0, 10) : '')} — "${esc(e.question)}"</li>`).join('')}</ul></details>`
        : '<p class="note">Chưa có lịch sử yêu cầu cấm/cho phép tag nào trong nhóm này.</p>';
      box.innerHTML = `<div class="member-rules-box">
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;justify-content:space-between">
          <strong>Quyền tag (@mention) · nguồn reply-guard</strong>${badge}
        </div>
        ${blocker}
        ${res.deniedAll ? `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:6px"><button type="button" class="btn btn-primary" data-unblock-member-mentions="${esc(uid)}" data-unblock-group="${esc(groupKey)}" data-unblock-topic="">Gỡ chặn @mention (Owner)</button><span class="note">Ghi nhận 1 dòng kiểm toán mới, không xóa lịch sử cũ.</span></div>` : ''}
        ${topicsHtml}
        <span class="note" id="mm-status-${esc(uid)}"></span>
        ${historyRows}
      </div>`;
    };
    box.innerHTML = '<p class="note">Đang kiểm tra lịch sử quyền tag...</p>';
    void (async () => {
      try {
        const res = await api('member-mentions', { group: groupKey, user: uid });
        renderMentionPanel(res);
      } catch (err) {
        box.innerHTML = `<p class="note is-error">${esc(err?.message || 'Không tải được trạng thái quyền tag.')}</p>`;
      }
    })();
    return;
  }
  if (button.hasAttribute('data-unblock-member-mentions')) {
    const uid = button.getAttribute('data-unblock-member-mentions');
    const groupKey = button.getAttribute('data-unblock-group') || selected || '';
    const topic = button.getAttribute('data-unblock-topic') || '';
    const label = topic ? `chủ đề "${topic}"` : 'toàn nhóm';
    if (!window.confirm(`Xác nhận với quyền Chủ sở hữu (Owner): mở lại quyền @mention (${label}) cho thành viên ID ${uid}?\nHệ thống sẽ ghi 1 dòng kiểm toán mới và giữ nguyên tin nhắn lịch sử.`)) return;
    const st = document.getElementById(`mm-status-${uid}`);
    if (st) st.textContent = 'Đang cập nhật...';
    button.disabled = true;
    void (async () => {
      try {
        const r = await fetch('/api/member-mentions', {
          method: 'POST', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ group: groupKey, userId: uid, topic, confirm: true }),
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || 'Gỡ chặn thất bại');
        const box = document.getElementById(`member-mentions-${uid}`);
        if (box) box.innerHTML = '';
        const trigger = document.querySelector(`[data-member-mentions="${CSS.escape(uid)}"]`);
        if (trigger) trigger.click();
      } catch (err) {
        button.disabled = false;
        if (st) st.textContent = '❌ ' + (err?.message || 'Gỡ chặn thất bại');
      }
    })();
    return;
  }
  if (button.hasAttribute('data-member-sim')) {
    const uid = button.getAttribute('data-member-sim');
    const name = button.getAttribute('data-member-sim-name') || '';
    const groupKey = button.getAttribute('data-member-sim-group') || selected || '';
    const box = document.getElementById(`member-sim-${uid}`);
    if (!uid || !box) return;
    if (box.innerHTML.trim()) { box.innerHTML = ''; return; }
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    box.innerHTML = `<section class="sim-card" aria-label="Test giả lập vai trò">
      <div class="sim-head">
        <div class="sim-title">Test giả lập vai trò <span class="sim-badge">Dry-run</span></div>
        <span class="sim-sub">Không gửi Telegram · Dùng bộ nhớ &amp; rule thật của ${esc(name || uid)} · Chưa gọi tool/DB ngoài</span>
      </div>
      <div class="sim-body">
        <div class="sim-grid">
          <div class="sim-field">
            <label for="sim-time-${esc(uid)}">Thời gian giả lập (giờ Việt Nam)</label>
            <input type="text" id="sim-time-${esc(uid)}" value="${esc(today)} 16:05 (giờ Việt Nam UTC+7)" placeholder="Trống = giờ hiện tại" />
          </div>
          <div class="sim-field">
            <label for="sim-msg-${esc(uid)}">Tin nhắn thử nghiệm</label>
            <input type="text" id="sim-msg-${esc(uid)}" placeholder="Nhập tin nhắn cần test (vd: Vào việc)" />
          </div>
        </div>
        <div class="sim-actions">
          <button type="button" class="btn btn-primary" data-run-member-sim="${esc(uid)}" data-sim-name="${esc(name)}" data-sim-group="${esc(groupKey)}">Chạy thử</button>
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:12.5px;color:var(--muted);cursor:pointer">
            <input type="checkbox" id="sim-domain-${esc(uid)}" checked />
            Nạp dữ liệu domain thật (read-only)
          </label>
          <span class="sim-status" id="sim-status-${esc(uid)}" role="status"></span>
        </div>
        <div class="sim-result" id="sim-result-${esc(uid)}" hidden>
          <div class="sim-meta" id="sim-meta-${esc(uid)}"></div>
          <pre class="sim-reply" id="sim-out-${esc(uid)}"></pre>
        </div>
      </div>
    </section>`;
    const msgInput = document.getElementById(`sim-msg-${uid}`);
    msgInput?.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && !ev.shiftKey) {
        ev.preventDefault();
        box.querySelector(`[data-run-member-sim="${CSS.escape(uid)}"]`)?.click();
      }
    });
    msgInput?.focus();
    return;
  }
  if (button.hasAttribute('data-run-member-sim')) {
    const uid = button.getAttribute('data-run-member-sim');
    const name = button.getAttribute('data-sim-name') || '';
    const groupKey = button.getAttribute('data-sim-group') || selected || '';
    const timeVn = document.getElementById(`sim-time-${uid}`)?.value ?? '';
    const message = document.getElementById(`sim-msg-${uid}`)?.value ?? '';
    const includeDomainData = document.getElementById(`sim-domain-${uid}`)?.checked !== false;
    const st = document.getElementById(`sim-status-${uid}`);
    const resultBox = document.getElementById(`sim-result-${uid}`);
    const meta = document.getElementById(`sim-meta-${uid}`);
    const out = document.getElementById(`sim-out-${uid}`);
    if (!message.trim()) {
      if (st) { st.className = 'sim-status is-err'; st.textContent = 'Nhập nội dung tin nhắn trước khi chạy thử.'; }
      return;
    }
    button.disabled = true;
    if (st) { st.className = 'sim-status'; st.textContent = 'Đang chạy giả lập...'; }
    if (resultBox) resultBox.hidden = true;
    void (async () => {
      try {
        const r = await fetch('/api/simulate-turn', {
          method: 'POST', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ groupKey, userId: uid, callerName: name, timeVn, message, includeDomainData }),
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || 'Giả lập thất bại');
        const chips = [];
        if (d.providerUsed) chips.push(`<span class="sim-chip is-provider">${esc(d.providerUsed)}</span>`);
        if (d.latencyMs !== undefined) chips.push(`<span class="sim-chip">${esc(d.latencyMs)} ms</span>`);
        if (d.loaded?.groupRules) chips.push('<span class="sim-chip">Group RULES</span>');
        if (d.loaded?.groupMemory) chips.push('<span class="sim-chip">Group MEMORY</span>');
        if (d.loaded?.memberRules) chips.push('<span class="sim-chip">Member RULES</span>');
        if (d.loaded?.memberMemory) chips.push('<span class="sim-chip">Member MEMORY</span>');
        if (d.loaded?.domain) chips.push(`<span class="sim-chip is-provider">Domain: ${esc(d.loaded.domain.domainId)} (${esc(d.loaded.domain.sampleCount)} kỳ → ${esc(d.loaded.domain.latestDate)})</span>`);
        if (st) { st.className = 'sim-status is-ok'; st.textContent = 'Hoàn tất giả lập.'; }
        if (meta) meta.innerHTML = chips.join('');
        if (out) out.textContent = d.reply || '(Phản hồi trống)';
        if (resultBox) resultBox.hidden = false;
      } catch (err) {
        if (st) { st.className = 'sim-status is-err'; st.textContent = err?.message || 'Giả lập thất bại'; }
      } finally {
        button.disabled = false;
      }
    })();
    return;
  }
  if (button.hasAttribute('data-clear-members')) {
    const input=$('#member-filter');
    input.value='';
    filterMembers();
    input.focus();
    return;
  }
  if(button.hasAttribute('data-retry-photo')){
    const img=button.closest('.member-profile').querySelector('summary .member-avatar');
    photoStatus(img,'loading');
    img.hidden=false;
    img.src=img.getAttribute('src');
    return;
  }
  if(button.id==='refresh'){if(mayLeave())void load();return;}
  if(button.dataset.view){navigate(button.dataset.view);return;}
  if(button.dataset.knowledgeGroup){navigate('knowledge',button.dataset.knowledgeGroup);return;}
  if(button.dataset.chatGroup){navigate('chat',button.dataset.chatGroup);return;}
  if(button.dataset.group){navigate('messages',button.dataset.group);return;}
  if(button.dataset.before){before=button.dataset.before;void render();}
  if(button.dataset.latest){before=null;void render();}
  if(button.dataset.mediaAfter){mediaAfter=button.dataset.mediaAfter;void render();}
  if(button.dataset.mediaReset){mediaAfter=null;void render();}
  if(button.dataset.membersAfter){memberAfter=Number(button.dataset.membersAfter);void render();}
  if(button.dataset.membersReset){memberAfter=0;void render();}
  if(button.dataset.retry)void load();
  if(button.dataset.reloadSession){location.reload();return;}
  if(button.dataset.runDiagnostics)void render();
  if(button.dataset.bulk){void runBulk(button);return;}
  if(button.dataset.completeProfiles||button.dataset.profileMember){void completeMemberProfiles(button);return;}
  if(button.dataset.memberTree){void openMemberTree(button.dataset.memberTree,button);return;}
  if(button.dataset.avatarPicker){void openAvatarPicker(button.dataset.avatarPicker,button);return;}
  if(button.dataset.confirmAvatar){void confirmAvatar(button);return;}
  if(button.dataset.memberGroup){navigate('members',button.dataset.memberGroup,Number(button.dataset.memberId));return;}
  if(button.dataset.action){
    const act=button.dataset.action;
    button.disabled=true;
    $('#job-submit-status').replaceChildren();
    const actionGroup=selected; const ticket=generation;
    void (async()=>{
      try{
        await postAction(act);
        if (actionGroup===selected && ticket===generation) {
          $('#job-feed').parentElement.open = true;
          await pollJobs(actionGroup,ticket);
        }
      }catch(e){
        if (ticket!==generation || selected!==actionGroup) return;
        const feed=$('#job-feed');
        if (feed) { feed.parentElement.open=true; feed.parentElement.hidden=false; }
        if(feed){feed.hidden=false;$('#job-submit-status').textContent='Chưa xác nhận được tác vụ. '+e.message;}
      }finally{button.disabled=false;}
    })();
  }
});
document.addEventListener('change',event=>{
  if(viewer.open&&['group-select','archive-chat-scope'].includes(event.target.id))closePreview();
  if(event.target.id!=='group-select')return;
  if(!mayLeave()){event.target.value=selected;return;}
  knowledgeAll=view==='knowledge'&&event.target.value==='__all_knowledge__';
  if(!knowledgeAll)selectGroup(event.target.value);
  focusMember=null;memberAfter=0;search='';before=null;mediaAfter=null;
  void render();
});
function fold(text) {
  return text.toLocaleLowerCase('vi').normalize('NFD').replace(/\p{M}/gu,'').replaceAll('đ','d');
}
function filterMembers() {
  const input=$('#member-filter');
  const term=fold(input.value.trim());
  const profiles=document.querySelectorAll('.member-profile');
  let matched=0,pending=0,failed=0;
  for(const profile of profiles){
    const label=profile.querySelector('summary [data-member-name]');
    if(label.dataset.nameState==='pending')pending++;
    if(label.dataset.nameState==='failed')failed++;
    profile.hidden=!!term&&!fold(label.textContent).includes(term)&&!label.dataset.memberName.includes(term);
    if(!profile.hidden)matched++;
  }
  const count=term?matched+' / '+profiles.length+' người':profiles.length+' người';
  if($('#member-count').textContent!==count)$('#member-count').textContent=count;
  const retry=$('[data-retry-names]'),feedback=$('#member-name-status');
  const waiting=!!term&&!!pending;
  const note=waiting?'Đang đối chiếu tên và @username…':failed?`Chưa lấy được ${failed} tên. Bạn vẫn có thể tìm bằng ID.`:'';
  if(feedback.textContent!==note)feedback.textContent=note;
  feedback.parentElement.hidden=!note;
  retry.hidden=!!pending||!failed;
  $('#member-no-match').hidden=!term||matched!==0||!profiles.length||!!pending||!!failed||!!$('#member-coverage[data-preview]');
  $('[data-clear-members]').hidden=!input.value;
}
function filterGroups() {
  const term = fold(groupFilter.trim());
  const groups = snapshot.groups.filter(g=>fold(`${g.title} ${g.chatId} ${g.key}`).includes(term));
  $('#group-count').textContent = `${groups.length} / ${snapshot.groups.length} nhóm`;
  $('#group-table').innerHTML = groupTable(groups);
}
document.addEventListener('input',event=>{
  if(event.target.id==='member-filter')filterMembers();
  if(event.target.id==='group-filter'){groupFilter=event.target.value;filterGroups();}
});
document.addEventListener('submit',event=>{if(event.target.id==='rag-search'||event.target.id==='message-search'||event.target.id==='extracted-search'){event.preventDefault();search=event.target.querySelector('input').value;before=null;void render();}});
void render();
