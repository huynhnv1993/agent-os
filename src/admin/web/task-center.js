import { renderJobProgress } from './inspectors.js';

const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=value=>new Intl.NumberFormat('vi-VN').format(Number(value)||0);
const date=value=>value&&Number.isFinite(new Date(value).getTime())?new Intl.DateTimeFormat('vi-VN',{dateStyle:'short',timeStyle:'medium',timeZone:'Asia/Bangkok'}).format(new Date(value)):'Chưa ghi nhận';
const duration=ms=>ms==null?'Chưa ghi nhận':ms<1000?'dưới 1 giây':ms<60000?`${Math.floor(ms/1000)} giây`:ms<3600000?`${Math.floor(ms/60000)} phút ${Math.floor(ms%60000/1000)} giây`:`${Math.floor(ms/3600000)} giờ ${Math.floor(ms%3600000/60000)} phút`;
const phases={active:'Đang thực thi',queued:'Chờ bắt đầu',waiting:'Chờ lượt tiếp theo',retrying:'Chờ thử lại',worker_unavailable:'Worker chưa xác nhận',completed:'Hoàn tất',failed:'Thất bại'};
const workerStates={alive:'Worker còn phản hồi',unknown:'Chưa đọc được heartbeat',stopped:'Worker đã dừng',unavailable:'Heartbeat không còn hợp lệ',error:'Worker báo lỗi'};
const badge=job=>`<span class="pill ${job.phase==='failed'?'error':['active','completed'].includes(job.phase)?'':'amber'}">${esc(phases[job.phase])}</span>`;
const options=items=>items.map(i=>`<option value="${esc(i.key)}">${esc(i.title)}</option>`).join('');
const attention=job=>job.attention?`<p class="task-warning">${job.phase==='worker_unavailable'?'Chưa có xác nhận từ worker đang hoạt động.':'Hơn 2 phút chưa có biên nhận mới. Có thể đang đợi dịch vụ hoặc chưa báo bước tiếp theo; chưa đủ bằng chứng kết luận bị treo.'}</p>`:'';

export function renderTaskSnapshot(data) {
  const c=data.counts, active=data.active;
  const metrics=[[data.total,'Tổng tác vụ',''],[c.active,'Đang thực thi','active'],[c.queued+c.waiting+c.retrying,'Đang chờ','pending'],
    [c.completed,'Hoàn tất','completed'],[c.failed,'Thất bại','failed'],[c.worker_unavailable,'Chưa xác nhận','worker_unavailable']];
  const summary=`<div class="task-metrics">${metrics.map(([n,title,phase])=>`<button class="task-metric" data-task-phase="${phase}"><span>${title}</span><strong>${fmt(n)}</strong></button>`).join('')}</div>
    <p class="note">Tổng gồm ${fmt(data.historical)} tác vụ lịch sử. Hoàn tất là kết thúc lượt xử lý; xem biên nhận để biết có tạo được kết quả hay thiếu dữ liệu.</p>
    <div class="task-signals"><section class="rail"><div class="section-title"><h2>${esc(workerStates[data.worker.state])}</h2><span class="pill ${data.worker.state==='alive'?'':'amber'}">${duration(data.worker.heartbeatAgeMs)} trước</span></div>
    <p>Heartbeat: ${date(data.worker.heartbeatAt)}</p><p class="note">Heartbeat mới chứng minh tiến trình còn phản hồi. Số tin, tệp và biên nhận bên dưới cho biết phần công việc đã được ghi nhận.</p>
    <p class="note">${data.worker.scheduling==='alternating-passes-v1'?'Worker xử lý tuần tự, luân phiên một lượt thu thập và một lượt phân tích; tiếp tục từ checkpoint.':'Worker hiện ưu tiên phân tích trước pull. Một đợt phân tích nhiều nhóm có thể làm các lượt tải tin/media chờ lâu.'}</p>${data.worker.error?`<p class="task-warning">${esc(data.worker.error)}</p>`:''}
    ${data.attention?`<button class="btn" data-task-phase="attention">${fmt(data.attention)} tác vụ cần kiểm tra</button>`:''}</section>
    <section class="rail"><h2>Thu thập & media</h2><p>${data.collection?.connected?'MTProto có heartbeat kết nối mới':'MTProto chưa có xác nhận kết nối mới'}</p>
    <p><strong>${fmt(data.collection?.mediaPending)}</strong> tệp chờ tải · <strong>${fmt(data.collection?.mediaDeferred)}</strong> tệp chờ thử lại</p>
    <p class="note">Đây là số tệp trong kho, không cộng vào tổng tác vụ. Số liệu kho lúc ${date(data.collection?.observedAt)}${data.collection?.limited?' · có giới hạn lượt đọc':''}.</p></section></div>
    <section class="task-active" aria-label="Tác vụ worker đang nhận"><div class="eyebrow">ĐANG THỰC THI / ĐỐI CHIẾU HEARTBEAT</div>
    ${active?`<h2>${esc(active.label)}</h2><p>${esc(active.title)}${active.userId?` · Thành viên ID ${esc(active.userId)}`:''}</p>
      <div class="result-meta"><span>Đã ghi nhận thời gian: ${duration(active.elapsedMs)}</span><span>Biên nhận gần nhất: ${duration(active.receiptAgeMs)} trước</span></div>
      ${attention(active)}<p>${esc(active.detail)}</p><p class="note">Tiến triển gần nhất có counter hoặc dấu vết mới: ${date(active.lastProgressAt)}. Gọi AI hoặc tải tệp có thể chỉ có biên nhận khi kết thúc lượt.</p>`:
      '<h2>Chưa có tác vụ đang thực thi được xác nhận</h2><p class="note">Đối chiếu hàng chờ và heartbeat; không suy ra đang chạy chỉ từ trạng thái đã lưu.</p>'}</section>`;
  const rows=data.items.map(job=>`<details class="task-row" data-task-id="${esc(job.id)}"><summary><div class="task-name"><strong>${esc(job.label)}</strong><span>${esc(job.title)}${job.userId?` · ID ${esc(job.userId)}`:''}</span></div>
    <div>${badge(job)}${job.historical?'<span class="pill neutral">Lịch sử</span>':''}${job.attention?'<span class="pill amber">Cần kiểm tra</span>':''}</div>
    <div class="task-timing"><span>${job.queuePosition?`Vị trí chờ dự kiến #${job.queuePosition}`:job.phase==='retrying'?`Thử lại sau ${date(job.retryAt)}`:`Thời gian ghi nhận: ${duration(job.elapsedMs)}`}</span><small>Biên nhận: ${date(job.updatedAt)}</small></div></summary>
    <div class="task-detail">${attention(job)}${renderJobProgress(job)}<dl><dt>Mã tác vụ</dt><dd><code>${esc(job.id)}</code></dd><dt>Bắt đầu ghi nhận</dt><dd>${date(job.firstStartedAt)}</dd>
    <dt>Tiến triển có bằng chứng</dt><dd>${date(job.lastProgressAt)}</dd><dt>Biên nhận đã ghi</dt><dd>${fmt(job.receipts)}</dd></dl>
    <button class="btn btn-ghost" data-group="${esc(job.group)}">Mở dữ liệu nhóm</button></div></details>`).join('');
  const list=`<div class="section-title"><h2>Nhật ký tác vụ</h2><span>${fmt(data.matched)} khớp bộ lọc · ${data.matched?fmt(data.offset+1):0}–${fmt(Math.min(data.offset+data.items.length,data.matched))}</span></div>
    <p class="note">Vị trí chờ là thứ tự dự kiến trong hàng hiện tại, có thể đổi khi có việc mới. Không ước lượng % hay thời gian còn lại khi chưa biết tổng khối lượng.</p>
    ${rows||'<div class="empty"><h2>Không có tác vụ khớp bộ lọc</h2><p>Chọn tất cả trạng thái hoặc xóa từ khóa để xem nhật ký.</p></div>'}
    <div class="pagination"><button class="btn" data-task-offset="${Math.max(0,data.offset-50)}" ${data.offset===0?'disabled':''}>Trang trước</button><button class="btn" data-task-offset="${data.nextOffset??0}" ${data.nextOffset==null?'disabled':''}>Trang tiếp</button></div>
    <p class="note">${esc(data.note)}</p>${data.invalidRecords?`<p class="task-warning">${fmt(data.invalidRecords)} bản ghi không hợp lệ chưa được tính. Kiểm tra nhật ký trước khi coi tổng là đầy đủ.</p>`:''}`;
  return { summary, list };
}

export function mountTaskCenter(container, api) {
  let stopped=false,timer,offset=0,serial=0,filterSignature='';
  container.innerHTML=`<div class="task-toolbar"><p id="task-live" role="status">Đang đọc nhật ký tác vụ…</p><label class="task-auto"><input type="checkbox" id="task-auto" checked> Tự cập nhật mỗi 5 giây</label><button type="button" class="btn" id="task-refresh">Cập nhật ngay</button></div>
    <div id="task-summary"></div><form id="task-filters" class="task-filters"><div class="field"><label for="task-phase">Trạng thái</label><select id="task-phase"><option value="">Tất cả trạng thái</option><option value="open" selected>Chưa kết thúc</option><option value="pending">Đang chờ (tất cả)</option><option value="attention">Cần kiểm tra</option>${options(Object.entries(phases).map(([key,title])=>({key,title})))}</select></div>
    <div class="field"><label for="task-group">Nhóm</label><select id="task-group"><option value="">Tất cả nhóm</option></select></div><div class="field"><label for="task-action">Loại tác vụ</label><select id="task-action"><option value="">Tất cả loại</option></select></div>
    <div class="field"><label for="task-query">Tên nhóm, thành viên ID hoặc mã tác vụ</label><input id="task-query" maxlength="200" placeholder="Tìm trong nhật ký…"></div><button class="btn" type="submit">Lọc</button></form><div id="task-list"></div>`;
  const find=selector=>container.querySelector(selector);
  async function refresh() {
    clearTimeout(timer);const ticket=++serial;
    find('#task-refresh').disabled=true;
    try {
      const data=await api('task-monitor',{phase:find('#task-phase').value,group:find('#task-group').value,
        action:find('#task-action').value,q:find('#task-query').value.trim(),offset});
      if(stopped||ticket!==serial)return;
      const nextSignature=JSON.stringify([data.groups,data.actions]);
      if(nextSignature!==filterSignature){
        for(const [selector,items,label] of [['#task-group',data.groups,'Tất cả nhóm'],['#task-action',data.actions,'Tất cả loại']]){
          const control=find(selector),value=control.value;control.innerHTML=`<option value="">${label}</option>${options(items)}`;control.value=value;
        }
        filterSignature=nextSignature;
      }
      const active=document.activeElement;
      const focused=active?.closest('[data-task-id]');
      const target=active?.matches('button[data-group]')?'button[data-group]':active?.closest('.job-trace')?'.job-trace>summary':':scope>summary';
      const states=new Map([...container.querySelectorAll('[data-task-id]')].map(el=>
        [el.dataset.taskId,{open:el.open,trace:el.querySelector('.job-trace')?.open}]));
      const html=renderTaskSnapshot(data);
      find('#task-summary').innerHTML=html.summary;
      const list=find('#task-list');
      const template=document.createElement('template');
      template.innerHTML=html.list;
      let restore;
      for(const row of template.content.querySelectorAll('[data-task-id]')){
        const state=states.get(row.dataset.taskId);
        if(!state)continue;
        row.open=state.open;
        const trace=row.querySelector('.job-trace');
        if(trace)trace.open=Boolean(state.trace);
        if(row.dataset.taskId===focused?.dataset.taskId)restore=row.querySelector(target)||row.querySelector('summary');
      }
      list.replaceChildren(template.content);
      if(focused)(restore||find('#task-phase')).focus({preventScroll:true});
      find('#task-live').textContent=`Đã đọc lúc ${date(data.observedAt)}${find('#task-auto').checked?' · đang tự cập nhật':' · đã tạm dừng tự cập nhật'}`;
      find('#task-live').className='';
    }catch(error){if(!stopped&&ticket===serial){find('#task-live').textContent=`Cập nhật thất bại: ${error.message}. Số liệu bên dưới thuộc lần đọc trước.`;find('#task-live').className='task-warning';}}
    finally{if(!stopped&&ticket===serial){find('#task-refresh').disabled=false;if(find('#task-auto').checked)timer=setTimeout(()=>void refresh(),5000);}}
  }
  const click=event=>{
    const button=event.target.closest('button');if(!button)return;
    if(button.id==='task-refresh'){void refresh();return;}
    if(button.dataset.taskOffset!==undefined){offset=Number(button.dataset.taskOffset);void refresh();}
    if(button.dataset.taskPhase!==undefined){find('#task-phase').value=button.dataset.taskPhase;offset=0;void refresh();}
  };
  const change=event=>{
    if(event.target.id==='task-auto'){
      if(event.target.checked)void refresh();else{clearTimeout(timer);find('#task-live').textContent+=' · đã tạm dừng tự cập nhật';}
    }else if(event.target.tagName==='SELECT'){offset=0;void refresh();}
  };
  const submit=event=>{if(event.target.id==='task-filters'){event.preventDefault();offset=0;void refresh();}};
  container.addEventListener('click',click);container.addEventListener('change',change);container.addEventListener('submit',submit);
  void refresh();
  return ()=>{stopped=true;serial++;clearTimeout(timer);container.removeEventListener('click',click);container.removeEventListener('change',change);container.removeEventListener('submit',submit);};
}
