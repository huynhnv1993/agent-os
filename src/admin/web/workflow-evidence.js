const fmt=n=>Number(n).toLocaleString('vi-VN');
const names={bot:'Kho bot',archive:'Kho tài khoản'};
const types={archive_message:'Tin nhắn',archive_extraction:'Bản chắt lọc',qa:'Hỏi đáp',knowledge:'Kiến thức',
  decision:'Quyết định',doc_chunk:'Tài liệu',image_note:'Ghi chú ảnh',link:'Đường dẫn'};

function sourceStatus({source,status,count,limited,scanned}){
  if(status==='keywords')return 'Cần ít nhất hai từ khóa sau khi lọc. Hãy thêm một từ đặc trưng.';
  if(source==='bot')return status==='missing'?'Chưa có kho hội thoại của bot.':`${count} kết quả`;
  const detail=status==='missing'?'Chưa có chỉ mục tin nhắn':`Đã xét ${fmt(scanned)} mục trong chỉ mục${status==='partial'?' chưa hoàn tất':''}`;
  return `${count} kết quả · ${detail}${limited?' · Lượt tìm có giới hạn':''}`;
}

function entry(hit,i,esc){
  const time=hit.date&&Number.isFinite(Date.parse(hit.date))?new Date(hit.date).toLocaleDateString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh'}):'';
  const refs=hit.type==='archive_extraction'?hit.messageIds.map(id=>'#'+id).join(', '):'';
  const meta=[names[hit.source],types[hit.type],time,refs].filter(Boolean).join(' · ');
  return `<li class="wf-hit">
    <div><span class="wf-rank">${String(i+1).padStart(2,'0')}</span><strong>${esc(hit.label||types[hit.type]||'Trích đoạn')}</strong>
    <span class="wf-meta">${esc(meta)}</span></div>
    ${hit.included?`<p>${esc(hit.excerpt)}${hit.shortened?'<small> … (đã rút gọn)</small>':''}</p>`:
    '<p class="wf-meta">Không đưa vào phần trích dẫn do giới hạn ký tự.</p>'}
  </li>`;
}

export function evidenceView(evidence,esc,expanded=false){
  const {config,entries,sources,chars}=evidence;
  const packed=entries.filter(hit=>hit.included).length;
  const unavailable=sources.every(s=>s.status==='missing'||s.status==='keywords');
  const summary=entries.length?`${entries.length} kết quả · ${packed} trích đoạn`:
    unavailable?'Chưa đủ điều kiện tìm trong kho đã chọn':'Chưa tìm thấy kết quả phù hợp';
  const hint=!entries.length?'Thử vài từ đặc trưng trong tin gốc. Nếu vẫn thiếu, kiểm tra lịch sử và chỉ mục ở Kho tin.':
    !packed?'Không đủ chỗ cho trích đoạn và nguồn dẫn. Tăng giới hạn ký tự trong bản nháp rồi thử lại.':
    packed<entries.length?'Một số mục không vừa giới hạn ký tự. Quy trình vẫn đếm tất cả kết quả khi xét ngưỡng.':
    'Đối chiếu nội dung và ngày gửi. Nhiều kết quả có thể nhắc lại cùng một tin.';
  return `<section class="wf-evidence" aria-label="Nguồn cho câu hỏi">
    <div class="wf-result-head"><h3>${esc(summary)}</h3><span>${fmt(chars)} / ${fmt(config.maxChars)} ký tự gồm cả nguồn dẫn</span></div>
    <ul class="wf-source-list">${sources.map(s=>`<li><strong>${esc(names[s.source])}</strong> ${esc(sourceStatus(s))}</li>`).join('')}</ul>
    <p class="note">${esc(hint)}</p>
    ${entries.length?`<details class="wf-hit-list" ${expanded?'open':''}><summary>Xem trích đoạn và mục bị loại</summary>
      <ol>${entries.map((hit,i)=>entry(hit,i,esc)).join('')}</ol></details>`:''}
  </section>`;
}

export function searchContent(search,esc){
  if(search.pending)return '<div class="loading"><div class="skeleton"></div><div class="skeleton tall"></div>Đang tìm trong kho đã chọn…</div>';
  if(search.error)return `<p class="wf-caution" role="alert">${esc(search.error)} Hãy kiểm tra nguồn rồi thử lại.</p>`;
  const result=search.result;
  if(!result)return '';
  return `<p class="wf-searched">Kết quả cho <strong>“${esc(result.query)}”</strong></p>
    ${evidenceView(result.evidence,esc,true)}`;
}

function policySummary(state){
  const {version,name,source,lookup,lookupCount}=state.overview.answer;
  if(!version)return 'Nhóm đang dùng cách trả lời mặc định. Bot có thể xét thêm ngữ cảnh và tìm theo nghĩa.';
  const current=`Nhóm đã bật “${name}” · v${version}. `;
  if(source!==state.scope)return current+'Nguồn khác với tài khoản đang xem. Chọn đúng nguồn để thử theo bản này.';
  if(!lookup)return current+(lookupCount?'Bản này có nhiều bước tìm. Mở Bot trả lời để xem từng bước.':'Bản này không có bước tìm nguồn.');
  return current+`Tìm trong ${lookup.sources.map(s=>names[s]).join(' và ')}. Tối đa ${lookup.limit} kết quả và ${fmt(lookup.maxChars)} ký tự.`;
}

function searchSettings(state,source){
  const {lookup,version}=state.overview.answer;
  const choices=state.overview.archive?[['all','Cả hai kho'],['archive','Kho tài khoản'],['bot','Kho bot']]:[['bot','Kho bot']];
  if(lookup)choices.unshift(['active','Theo bản v'+version]);
  const config=source==='active'?lookup:{...state.lookupDefaults,sources:source==='all'?state.lookupDefaults.sources:[source]};
  const sources=source==='active'?config.sources.map(s=>names[s]).join(' + ')+' · ':'';
  const hint=`${sources}Tối đa ${config.limit} kết quả · ${fmt(config.maxChars)} ký tự. Câu hỏi không được lưu vào lịch sử.`;
  return {choices,config,hint};
}

export function searchPanel(state,search,esc){
  const archive=state.overview.archive;
  const {query,source,pending}=search;
  const {choices,hint}=searchSettings(state,source);
  return `<div class="wf-lookup">
    <div class="wf-lookup-main">
      <h2>Tìm thấy gì trong kho của nhóm?</h2>
      <p>Tìm theo từ khóa trên dữ liệu đã lập chỉ mục. Không gọi AI hay gửi tin.</p>
      <form id="wf-find" autocomplete="off">
        <div class="field"><label for="wf-find-query">Câu hỏi hoặc từ khóa</label>
        <input id="wf-find-query" type="search" required maxlength="500" value="${esc(query)}" placeholder="Nhập vài từ bạn nhớ trong tin nhắn…" aria-describedby="wf-find-hint"></div>
        <div class="field"><label for="wf-find-source">Tìm trong</label>
        <select id="wf-find-source" ${choices.length===1?'disabled':''}>${choices.map(([id,label])=>`<option value="${id}" ${source===id?'selected':''}>${esc(label)}</option>`).join('')}</select></div>
        <button class="btn btn-primary" type="submit" ${pending?'disabled':''}>${pending?'Đang tìm…':'Tìm nguồn'}</button>
      </form>
      <p class="note" id="wf-find-hint">${esc(hint)}</p>
      <div id="wf-found" aria-live="polite" aria-busy="${pending}">${searchContent(search,esc)}</div>
      <div class="wf-next">
        <h3>Bạn muốn làm gì tiếp?</h3>
        <button data-wf-stage="data"><span><strong>Kiểm tra kho tin</strong><small>Đồng bộ lịch sử hoặc cập nhật chỉ mục khi thiếu tin.</small></span><span aria-hidden="true">→</span></button>
        <button data-wf-stage="answer"><span><strong>Chỉnh cách bot trả lời</strong><small>Chọn mục tiêu, nguồn tìm và cách xử lý khi thiếu dữ liệu.</small></span><span aria-hidden="true">→</span></button>
      </div>
    </div>
    <aside class="wf-side" aria-label="Cách kiểm tra nguồn">
      <h3>Dữ liệu đến từ đâu?</h3>
      ${archive?`<p><strong>Kho tài khoản</strong> có tin nhắn, chú thích và bản chắt lọc còn đối chiếu được với tin gốc.</p>`:
      '<p>Nhóm này chỉ có kho bot. Chọn tài khoản có lịch sử để tìm trong kho tin đã thu thập.</p>'}
      <p><strong>Kho bot</strong> có hỏi đáp, kiến thức, quyết định và tài liệu đã lưu của nhóm.</p>
      <div class="wf-side-links">${archive?'<button class="wf-link" data-view="messages">Xem tin đã lưu ↗</button>':''}
        <button class="wf-link" data-view="rag">Kiểm tra RAG chi tiết ↗</button></div>
      <h3>Bot sẽ trả lời thế nào?</h3>
      <p id="wf-policy">${esc(policySummary(state))}</p>
      <p>Lượt tìm chỉ kiểm tra nguồn. Trên Telegram, bot còn xét mục đích câu hỏi để chọn cách trả lời.</p>
      <button class="wf-link" data-chat-group="${esc(state.scope)}">Hỏi riêng trong admin ↗</button>
    </aside>
  </div>`;
}

// One search per mounted group. Editing either input invalidates the entire previous read.
export function createSourceSearch(root,group,request,esc,events,getState){
  const search={query:'',source:'',pending:false,error:'',result:null};
  let active;
  const find=selector=>root.querySelector(selector);
  function render(){
    const box=find('#wf-found');
    if(!box)return;
    box.setAttribute('aria-busy',String(search.pending));
    box.innerHTML=searchContent(search,esc);
    const button=find('#wf-find button');
    button.disabled=search.pending;
    button.textContent=search.pending?'Đang tìm…':'Tìm nguồn';
  }
  function cancel(){
    active?.abort();
    active=null;
    search.pending=false;
  }
  function update(){
    cancel();
    search.query=find('#wf-find-query').value;
    search.source=find('#wf-find-source').value;
    find('#wf-find-hint').textContent=searchSettings(getState(),search.source).hint;
    search.error='';search.result=null;
    render();
  }
  root.addEventListener('input',event=>{
    if(event.target.id==='wf-find-query')update();
  },events);
  root.addEventListener('change',event=>{
    if(event.target.id==='wf-find-source')update();
  },events);
  function policyChanged(){
    if(search.source!=='active')return;
    cancel();
    search.result=null;
    search.source=getState().overview.archive?'all':'bot';
    search.error='Bản trả lời vừa thay đổi. Chọn lại nguồn để tìm.';
  }
  async function submit(){
    update();
    const query=search.query.trim();
    if(!query){
      search.error='Nhập câu hỏi hoặc từ khóa cần tìm.';
      render();find('#wf-find-query').focus();return;
    }
    const controller=new AbortController();
    active=controller;search.pending=true;render();
    const {config}=searchSettings(getState(),search.source);
    try{
      const data=await request({op:'inspect',group,query,config},undefined,controller.signal);
      if(active!==controller)return;
      if(data.scope!==group||!data.evidence)throw Error('Phạm vi đã thay đổi. Hãy chọn lại nhóm.');
      search.result={query,evidence:data.evidence};
    }catch(error){
      if(active===controller)search.error=error.message;
    }finally{
      if(active===controller){
        active=null;search.pending=false;render();
      }
    }
  }
  return {search,submit,cancel,policyChanged};
}
