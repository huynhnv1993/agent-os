import { esc, operationSummary, library, branchSummary, draftWarning, standardAnswer, dataSequence, taskList, testPanel } from './workflow-guide.js';
import { createSourceSearch, searchPanel } from './workflow-evidence.js';
const statuses={done:'Đã chạy',simulated:'Mô phỏng',skipped:'Không chạy',waiting:'Đang chờ',error:'Lỗi',blocked:'Bị chặn',queued:'Chờ worker',running:'Đang chạy',completed:'Hoàn tất',failed:'Thất bại',cancelled:'Đã dừng',uncertain:'Cần đối soát'};
const time=value=>new Date(value).toLocaleString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh'});

/** One editable definition drives the diagram, form, preview and versioned runtime. */
export function mountWorkflows(root,group,title) {
  const controller=new AbortController(),events={signal:controller.signal};
  let state=null,draft=null,kind='data',activity='search',selected='',dirty=false,busy=false,disposed=false,pollTimer=0,query='',notice='',lastResult=null;
  let historyRequest=0,chosen='',example=null,hits=1,routeChecks=[];
  let sampleHits=1,sampleResult=null,stale=false;
  let advanced=false,trackedRun='';
  const lookup=createSourceSearch(root,group,request,esc,events,()=>state);
  const sample=()=>state.templates.find(t=>t.id===chosen&&t.definition.kind===kind)??state.templates.find(t=>t.definition.kind===kind);
  const find=selector=>root.querySelector(selector);
  const label=type=>state?.catalog.find(item=>item.type===type)?.label||type;
  const labelId=id=>{const index=draft?.nodes.findIndex(item=>item.id===id)??-1;return index>=0?`${label(draft.nodes[index].type)} · bước ${index+1}`:'Chưa nối';};
  async function request(body,requested=kind,signal=controller.signal) {
    const response=await fetch(body?'/api/workflows':`/api/workflows?${new URLSearchParams({group,kind:requested})}`,{
      credentials:'same-origin',signal,...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
    const data=await response.json();if(!response.ok)throw Error(data.error||'Chưa đọc được quy trình.');return data;
  }
  function accept(data,requested=kind){
    if(data.scope!==group||data.kind!==requested)throw Error('Phạm vi đã thay đổi. Hãy tải lại nhóm.');
    if(!data.document?.draft?.nodes?.length||!data.templates?.length||!data.lookupDefaults?.sources)throw Error('Bản quản trị đã thay đổi. Vui lòng tải lại trang.');
    const next=structuredClone(data.document.draft);
    selected=kind===requested&&next.nodes.some(node=>node.id===selected)?selected:next.entry;
    const previousVersion=state?.overview.answer.version;
    state=data;draft=next;kind=requested;dirty=false;stale=false;
    if(previousVersion!==state.overview.answer.version)lookup.policyChanged();
    if(!lookup.search.source)lookup.search.source=data.overview.archive?'all':'bot';
  }
  function lock(){
    find('.workflow-studio')?.setAttribute('aria-busy','true');
    root.querySelectorAll('button,select,input,textarea').forEach(el=>el.disabled=true);
  }
  async function load(){
    clearTimeout(pollTimer);historyRequest++;
    busy=true;
    if(state)lock();
    else root.innerHTML='<div class="loading" role="status"><div class="skeleton"></div><div class="skeleton tall"></div>Đang đọc quy trình…</div>';
    try{
      const data=await request();
      if(disposed)return;
      accept(data);lastResult=null;example=null;routeChecks=[];query='';notice='';hits=1;
      advanced=false;trackedRun='';
    }catch(error){
      if(disposed)return;
      notice=error.message;
      if(!state)root.innerHTML=`<div class="empty error-box"><h2>Chưa mở được quy trình</h2><p>${esc(error.message)}</p><button class="btn" data-wf="reload">Thử lại</button></div>`;
    }finally{
      busy=false;
      if(state&&!disposed){draw();schedulePoll();}
    }
  }
  function summary(node){
    if(node.type==='retrieve')return `${node.config.sources.map(s=>s==='bot'?'Kho bot':'Kho tài khoản').join(' + ')} · tối đa ${node.config.limit} kết quả · ${node.config.maxChars} ký tự`;
    if(node.type==='condition')return `Cần ít nhất ${node.config.minimum} kết quả`;
    if(node.type==='answer')return node.config.instructions;
    if(node.type==='text')return node.config.text;
    return ({pull_all:'Tiếp tục từ mốc đã lưu cho đến khi hết phần được phép đọc.',index_rag:'Lập chỉ mục trong đúng kho của nhóm đã chọn.',extract_domains:'Gửi văn bản đủ điều kiện cho AI. Có thể phát sinh phí.',analyze_members:'Dùng AI cho thành viên đủ dữ liệu và không từ chối phân tích.'})[node.type]||'';
  }
  function links(node,key,title){return `<div class="field"><label for="wf-${key}">${title}</label><select id="wf-${key}" data-wf-link="${key}"><option value="">Chưa nối</option>${draft.nodes.filter(n=>n.id!==node.id).map(n=>`<option value="${esc(n.id)}" ${node[key]===n.id?'selected':''}>${esc(labelId(n.id))}</option>`).join('')}</select></div>`;}
  function settings(node){
    let fields='';
    if(node.type==='retrieve')fields=`<fieldset><legend>Nguồn được tìm kiếm</legend>
      ${[['bot','Kho bot'],['archive','Kho tài khoản']].map(([id,title])=>`<label class="wf-check"><input type="checkbox" data-wf-source="${id}" ${id==='archive'&&!state.overview.archive?'disabled':''} ${node.config.sources.includes(id)?'checked':''}>${title}</label>`).join('')}
      ${!state.overview.archive?'<p class="note">Chọn tài khoản ở Phạm vi dữ liệu để tìm trong lịch sử đã thu thập.</p>':''}
      </fieldset><div class="wf-limits">
        <div class="field"><label for="wf-limit">Tối đa bao nhiêu kết quả? (1–10)</label><input id="wf-limit" type="number" min="1" max="10" data-wf-number="limit" value="${node.config.limit}"></div>
        <div class="field"><label for="wf-maxChars">Số ký tự trích dẫn (500–4.000)</label><input id="wf-maxChars" type="number" min="500" max="4000" data-wf-number="maxChars" value="${node.config.maxChars}"></div>
      </div>`;
    if(node.type==='condition')fields=`<div class="field"><label for="wf-minimum">Cần ít nhất bao nhiêu kết quả? (1–10)</label><input id="wf-minimum" type="number" min="1" max="10" data-wf-number="minimum" value="${node.config.minimum}"></div>`;
    if(['answer','text'].includes(node.type)){
      const key=node.type==='answer'?'instructions':'text';
      fields=`<div class="field"><label for="wf-${key}">${node.type==='answer'?'Đủ kết quả · Hướng dẫn AI trả lời':'Thiếu kết quả · Lời nhắn cho thành viên'}</label>
        <textarea id="wf-${key}" rows="4" maxlength="2000" data-wf-text="${key}">${esc(node.config[key])}</textarea></div>`;
    }
    return fields?`<div data-wf-config="${esc(node.id)}">${fields}</div>`:'';
  }
  function inspector(){
    const node=draft.nodes.find(item=>item.id===selected);if(!node)return '';
    const fields=settings(node);
    const steps=dataSequence(draft),position=steps?.indexOf(node);
    return `<aside class="wf-inspector" tabindex="-1" aria-label="Sửa bước"><div class="eyebrow">BƯỚC ĐANG CHỌN</div><h3>${esc(label(node.type))}</h3><p class="note">${esc(summary(node))}</p>${fields}${node.type!=='end'?links(node,'next',node.type==='condition'?'Khi đủ kết quả':'Chạy tiếp'):''}${node.type==='condition'?links(node,'otherwise','Khi thiếu kết quả'):''}${!['start','end'].includes(node.type)?`<div class="wf-tools">${steps&&position>=0?`<button class="btn" data-wf="up" ${position===0?'disabled':''}>Đưa lên</button><button class="btn" data-wf="down" ${position===steps.length-1?'disabled':''}>Đưa xuống</button>`:''}<button class="btn" data-wf="remove">Bỏ bước khỏi bản nháp</button></div>`:''}<p class="note">Quyền truy cập, phạm vi nhóm và kiểm tra dữ liệu luôn được thực thi.</p></aside>`;
  }
  function graph(){return `<ol class="wf-steps" aria-label="Các bước của quy trình">${draft.nodes.map((node,i)=>`<li><button class="wf-step ${node.id===selected?'selected':''}" data-wf-node="${esc(node.id)}" aria-pressed="${node.id===selected}"><span class="wf-step-number">${i+1}</span><span><strong>${esc(label(node.type))}</strong><small>${esc(summary(node))}</small></span></button>${node.type!=='end'?`<div class="wf-path">${node.type==='condition'?`Đủ → ${esc(labelId(node.next))}<br>Chưa đủ → ${esc(labelId(node.otherwise))}`:`Tiếp → ${esc(labelId(node.next))}`}</div>`:'<div class="wf-path">Kết thúc lượt</div>'}</li>`).join('')}</ol>`;}
  function trace(steps){return `<ol class="wf-trace">${steps.map(step=>`<li class="wf-trace-${esc(step.status)}"><div><strong>${esc(label(step.type))}</strong><span class="pill ${['error','blocked'].includes(step.status)?'error':step.status==='done'?'':'amber'}">${esc(statuses[step.status]||step.status)}</span><small>${step.durationMs} ms${step.count?` · ${step.count} mục`:''}</small></div><p>${esc(step.detail)}</p></li>`).join('')}</ol>`;}
  function history(){return state.runs.length?`<p class="note">${state.runCount} lượt được lưu · hiển thị tối đa 40 lượt gần nhất. Lượt mô phỏng không gửi tin hoặc ghi dữ liệu nghiệp vụ.</p><div class="wf-runs">${state.runs.map(run=>`<details data-run-id="${esc(run.id)}" ${['queued','running','uncertain'].includes(run.status)?'open':''}><summary><strong>${run.mode==='simulate'?'Mô phỏng':run.mode==='model'?'Thử model':run.mode==='live'?'Bot trả lời':'Chạy dữ liệu'}</strong><span>${esc(statuses[run.status])}</span><span>${run.version?`v${run.version}`:'Bản nháp'} · ${time(run.at)}</span></summary><p>${esc(run.detail)}</p>${run.answer?`<div class="wf-answer">${esc(run.answer)}</div>`:''}${trace(run.trace)}${['queued','running'].includes(run.status)&&['data','model'].includes(run.mode)?`<button class="btn" data-wf-cancel="${esc(run.id)}">Dừng sau lượt đang xử lý</button>`:''}</details>`).join('')}</div>`:'<div class="empty"><h3>Chưa có lượt chạy</h3><p>Chạy mô phỏng để xem đường đi và kết quả từng bước trước.</p></div>';}
  function compare(){
    function describe(flow){
      return flow?`<p><strong>${esc(flow.name)}</strong></p>${flow.nodes.map((n,i)=>{
        const step=id=>{const ix=flow.nodes.findIndex(node=>node.id===id);return ix<0?'chưa nối':'bước '+(ix+1);};
        const path=n.type==='end'?'Kết thúc':n.type==='condition'?`Đủ → ${step(n.next)} · Thiếu → ${step(n.otherwise)}`:`Tiếp → ${step(n.next)}`;
        return `<p><strong>${i+1}. ${esc(label(n.type))}</strong><br>${esc(summary(n))}<br><small>${path}</small></p>`;
      }).join('')}`:(kind==='answer'?'Luồng trả lời mặc định.':'Chưa có bản được chọn.');
    }
    return `<details class="wf-compare"><summary>So sánh với bản đang dùng ${state.document.activeVersion?`v${state.document.activeVersion}`:'(chưa áp dụng)'}</summary>
      <div class="wf-comparison"><div><h3>Đang dùng</h3>${describe(state.active?.definition)}</div><div><h3>Bản đang sửa</h3>${describe(draft)}</div></div></details>`;
  }
  function editor(){
    const reason=dirty?'Bản đang sửa sẽ được kiểm tra khi lưu và mô phỏng.':
      state.errors.length?`<strong>Cần sửa trước khi chạy</strong><ul>${state.errors.map(error=>`<li>${esc(error)}</li>`).join('')}</ul>`:'Cấu trúc hợp lệ.';
    const allowed=state.scope===draft.scope;
    const form=standardAnswer(draft),steps=dataSequence(draft);
    const simple=(form||steps)&&!advanced;
    return `<div class="wf-editor-intro">
      <div class="field wf-name"><label for="wf-name">${kind==='data'?'Tên quy trình':'Tên và mục tiêu tra cứu'}</label>
      <input id="wf-name" maxlength="100" value="${esc(draft.name)}" aria-describedby="wf-goal-note">
      <p class="note" id="wf-goal-note">${kind==='data'?'Lưu và chọn bản không tự chạy các bước.':'Bot dùng tên này để nhận biết câu phù hợp. Nêu rõ thông tin cần tìm trong nhóm.'}</p></div>
      <div class="wf-actions"><button class="btn" data-wf="save" ${allowed?'':'disabled'}>Lưu bản nháp</button>
      <button class="btn btn-primary" data-wf="go-test" ${allowed?'':'disabled'}>Chạy thử bản nháp</button></div></div>
      ${form||steps?`<button class="wf-link" data-wf="toggle-editor" aria-pressed="${advanced}">${advanced?steps?'Trở lại danh sách':'Trở lại biểu mẫu':'Nâng cao · Sửa sơ đồ và nối bước'}</button>`:''}
      ${simple&&steps?taskList(steps,state.catalog,summary):''}
      ${simple&&form?`<div class="wf-form">
        <section><h3>1. Chọn nơi tìm</h3>${settings(form.retrieve)}</section>
        <section><h3>2. Đặt điều kiện trả lời</h3>${settings(form.condition)}
          <p class="note">Ngưỡng tính theo số kết quả. Giới hạn ký tự có thể làm giảm số trích đoạn AI nhận được.</p></section>
        <section class="wf-responses">${settings(form.answer)}${settings(form.text)}</section>
      </div>`:''}
      <div id="wf-branch" aria-live="polite">${branchSummary(draft)}</div>
      ${simple?'':`<p class="note wf-select-help">${!allowed?'Chọn từng bước để xem cấu hình của tài khoản gốc.':kind==='data'&&!state.overview.archive?'Chọn một bước để sửa. Đồng bộ và chắt lọc chỉ có ở kho tài khoản.':'Chọn một bước để sửa. Bạn có thể thêm bước ngay sau bước đang chọn.'}</p>
      <div class="wf-editor">${graph()}${inspector()}</div><div class="wf-add"><div class="field"><label for="wf-add-type">Thêm sau ${esc(labelId(selected))}</label><select id="wf-add-type">${state.catalog.filter(item=>!item.unavailable&&!['start','end'].includes(item.type) && !(item.type==='answer' && draft.nodes.some(n=>n.type==='answer'))).map(item=>`<option value="${item.type}">${esc(item.label)}</option>`).join('')}</select></div><button class="btn" data-wf="add" ${draft.nodes.length>=24||draft.nodes.find(n=>n.id===selected)?.type==='end'?'disabled':''}>Thêm bước</button></div>${draft.nodes.length>=24?'<p class="note">Đã đủ 24 bước. Bỏ một bước trước khi thêm.</p>':draft.nodes.find(n=>n.id===selected)?.type==='end'?'<p class="note">Chọn một bước trước bước kết thúc để thêm.</p>':''}`}
      <div class="wf-validation">${reason}</div>${compare()}
      <div class="wf-actions"><button class="btn btn-ghost" data-wf="reload">Tải bản đã lưu</button>
        <button class="btn btn-ghost" data-wf="template">Dùng cấu hình ban đầu</button>
        <button class="btn" data-wf="go-test" ${allowed?'':'disabled'}>Đến bước chạy thử</button>
      </div>`;
  }
  function versions(){
    const {active,document:doc,worker}=state, data=kind==='data';
    const canStart=state.canRun;
    return `<div class="wf-run-actions">
      <div><strong>${active?`${data?'Đã chọn':'Đang bật'} v${active.version} · ${esc(active.definition.name)}`
        :data?'Chưa chọn bản để chạy':'Đang dùng luồng mặc định'}</strong>
        <p class="note">${active?`Nguồn · ${esc(active.definition.scope)}. `:''}${data?'Chạy ngay sẽ ghi dữ liệu theo bản đã chọn.':'Mỗi nhóm dùng một bản trả lời. Lịch sử bên dưới chỉ gồm các lượt từ nguồn đã chọn.'}</p>
        ${state.runErrors.length?`<p class="wf-caution">${esc(state.runErrors.join(' '))} Hãy sửa bản nháp và chọn lại bản để chạy.</p>`:''}</div>
      <div class="wf-actions">${data&&active?`<button class="btn btn-primary" data-wf="run" ${canStart?'':'disabled'}>Chạy ngay · v${active.version}</button>`:''}
      <button class="btn" data-wf="refresh-history">Làm mới lịch sử</button></div></div>
      ${doc.versions.length?`<div class="wf-rollback"><div class="field"><label for="wf-version">Phiên bản đã lưu</label>
        <select id="wf-version">${[...doc.versions].reverse().map(v=>`<option value="${v.version}">v${v.version} · ${esc(v.name)} · ${time(v.at)}</option>`).join('')}</select></div>
        <button class="btn" data-wf="rollback" ${worker.ready?'':'disabled'}>${data?'Chọn bản này':'Bật bản này'}</button>
        ${active?`<button class="btn btn-ghost" data-wf="disable">${data?'Bỏ chọn bản đang dùng':'Dùng lại luồng mặc định'}</button>`:''}</div>
        <p class="note">Đổi phiên bản không hoàn tác dữ liệu đã ghi. Lượt đã bắt đầu vẫn dùng bản cũ.</p>`:''}`;
  }
  function draw(){
    if(disposed||!state)return;
    const guide=activity==='guide',searching=activity==='search',foreign=draft.scope!==state.scope;
    const stages=[['data','Kho tin','Đồng bộ và lập chỉ mục'],['search','Tìm nguồn','Kiểm tra từ khóa'],['answer','Bot trả lời','Thiết lập cho Telegram']];
    const nav=`<div class="wf-stages" role="group" aria-label="Quy trình của nhóm">
      ${stages.map(([id,name,help],i)=>`<button data-wf-stage="${id}" aria-pressed="${id===(searching?'search':kind)}">
        <span aria-hidden="true">0${i+1}</span><span>${name}<small>${help}</small></span></button>`).join('')}</div>`;
    const tabs=[['guide','Mẫu có sẵn'],['edit','Bản nháp'],['test','Chạy thử'],['history','Lịch sử']];
    const tools=`<div class="tabs wf-tabs" role="group" aria-label="Quản lý ${kind==='data'?'kho tin':'cách trả lời'}">${tabs.map(([id,name])=>
      `<button class="tab ${activity===id?'active':''}" data-wf-tab="${id}" aria-pressed="${activity===id}">${name}${id==='edit'&&dirty?' *':''}</button>`).join('')}</div>`;
    const top=guide?`<div id="wf-overview">${operationSummary(state,statuses,dirty)}</div>`:`<div class="wf-top">
      <div class="wf-version"><strong>${state.active?`${kind==='data'?'Đã chọn':'Đang bật'} v${state.active.version} · ${esc(state.active.definition.name)}`:
        kind==='data'?'Chưa chọn bản để chạy':'Đang dùng cách trả lời mặc định'}</strong>
        <span>${kind==='data'?'Chạy thủ công':'Dùng chung cho cả nhóm Telegram'}${state.active&&state.active.definition.scope!==group?' · Nguồn khác · '+esc(state.active.definition.scope):''}</span></div>
      <span id="wf-dirty">${dirty?'Có thay đổi chưa lưu':state.document.revision?'Bản nháp đã lưu':'Bản ban đầu · Chưa lưu'}</span></div>
      ${foreign?`<p class="wf-caution">Bản nháp của nguồn ${esc(draft.scope)} chỉ xem được tại đây. Đổi tài khoản để sửa hoặc tạo bản nháp từ mẫu của nguồn hiện tại.</p>`:''}`;
    root.innerHTML=`<section class="workflow-studio" aria-busy="${busy}">${nav}
      <p id="wf-notice" role="status">${esc(notice)}</p>
      ${searching?searchPanel(state,lookup.search,esc):`${tools}${activity==='history'?'':top}
      <div class="wf-worker pending" role="status" ${state.worker.ready?'hidden':''}><span>${esc(state.worker.detail)}</span> <button class="wf-link" data-view="diagnostics">Chẩn đoán ↗</button></div>
      ${guide?`<div id="wf-library">${library(state,chosen,sampleHits,sampleResult)}</div>`:
        activity==='edit'?editor():activity==='test'?testPanel({kind,draft,state,dirty,query,lastResult,trace,routeChecks,hits,example}):
        `<div id="wf-versions">${versions()}</div><div id="wf-history">${history()}</div>`}`}
      </section>`;
    if(foreign){
      root.querySelectorAll('#wf-name,.wf-form input,.wf-form textarea,.wf-inspector input,.wf-inspector select,.wf-inspector textarea,.wf-tools button,.wf-add select,.wf-add button').forEach(el=>el.disabled=true);
    }
    if(busy)lock();
    if(stale)showConflict();
  }
  function showConflict(){
    stale=true;
    if(!find('#wf-notice [data-wf="reload"]'))find('#wf-notice').innerHTML='Bản lưu đã đổi ở nơi khác. Bản sửa của bạn vẫn còn trên trang này. <button class="wf-link" data-wf="reload">Tải bản mới</button>';
    root.querySelectorAll('[data-wf="save"],[data-wf="test"],[data-wf="preview"],[data-wf="publish"],[data-wf="run"],[data-wf="rollback"],[data-wf="disable"]').forEach(el=>el.disabled=true);
  }
  function changed(){
    dirty=true;lastResult=null;example=null;routeChecks=[];
    notice='Chưa lưu. Phiên bản đang dùng chưa thay đổi.';
    if(find('#wf-dirty'))find('#wf-dirty').textContent='Có thay đổi chưa lưu';
    const tab=find('.wf-tabs [data-wf-tab="edit"]');
    if(tab)tab.textContent='Bản nháp · Chưa lưu';
    if(find('#wf-notice'))find('#wf-notice').textContent='';
    if(stale)showConflict();
    const limit=Math.max(0,...draft.nodes.filter(n=>n.type==='retrieve').map(n=>n.config.limit));
    if(hits!=='error')hits=Math.max(0,Math.min(hits,Math.floor(limit)));
    if(find('#wf-branch'))find('#wf-branch').innerHTML=branchSummary(draft);
    const current=draft.nodes.find(n=>n.id===selected);
    if(current)for(const el of root.querySelectorAll('.wf-step.selected small,.wf-inspector h3 + .note'))el.textContent=summary(current);
    const comparison=find('.wf-compare');
    if(comparison){
      const expanded=comparison.open;
      comparison.outerHTML=compare();find('.wf-compare').open=expanded;
    }
    if(find('.wf-validation'))find('.wf-validation').textContent='Bản đang sửa sẽ được kiểm tra khi lưu và mô phỏng.';
  }
  function chooseSample(id){
    chosen=id;sampleHits=1;sampleResult=null;
    find('#wf-library').innerHTML=library(state,chosen,sampleHits,sampleResult);
    const target=matchMedia('(max-width:760px)').matches?find('#wf-sample'):
      [...root.querySelectorAll('[data-wf-sample]')].find(b=>b.dataset.wfSample===chosen);
    target?.focus({preventScroll:true});
  }
  async function switchTo(next,target,item){
    if(busy)return;
    const replace=!!item||next!==kind;
    if(replace&&dirty&&!confirm('Bỏ các thay đổi chưa lưu để tiếp tục?'))return;
    if(item&&next===kind&&state.overview[next].draft&&!confirmReplacement(state.overview[next]))return;
    lookup.cancel();
    clearTimeout(pollTimer);historyRequest++;
    busy=true;
    try {
      if(next!==kind){
        lock();
        const newState=await request(null,next);
        if(disposed)return;
        if(newState.scope!==group||newState.kind!==next)throw Error('Phạm vi đã thay đổi. Hãy tải lại nhóm.');
        if(item&&!newState.templates?.some(t=>t.id===item.id))throw Error('Mẫu đã thay đổi. Tải lại danh sách trước khi sử dụng.');
        if(item&&newState.overview[next].draft&&!confirmReplacement(newState.overview[next]))return;
        accept(newState,next);
      }
      if(replace){
        query='';lastResult=null;example=null;routeChecks=[];hits=1;advanced=false;
        chosen=item?.id||'';sampleHits=1;sampleResult=null;
      }
      if(target!==activity)example=null;
      activity=target;notice='';trackedRun='';
      if(item){
        const fresh=state.templates.find(t=>t.id===item.id);
        draft=structuredClone(fresh.definition);selected=draft.entry;
        if(kind==='answer')query=lookup.search.result?.query||fresh.example;
        changed();notice='Đã tạo bản nháp trên trang này. Chưa lưu hay thay đổi nhóm.';
      }
    }catch(error){notice=error.message;}
    finally{
      busy=false;
      if(!disposed){
        draw();schedulePoll();
        const tab=find('.wf-tabs [aria-pressed=true]')||find('.wf-stages [aria-pressed=true]');
        tab?.focus({preventScroll:true});tab?.scrollIntoView({block:'nearest'});
      }
    }
  }
  function confirmReplacement(info){
    return confirm(`Nhóm đã có bản nháp “${info.draft}” từ ${info.draftSource}. Mẫu mới chỉ thay bản đã lưu khi bạn lưu, chạy mô phỏng hoặc thử câu trả lời với AI. Tiếp tục?`);
  }
  async function mutate(op,extra={}){
    const edits=dirty&&op!=='save'?structuredClone(draft):null;
    const revision=state.document.revision;
    const data=await request({op,group,kind,revision,...extra});
    if(disposed)throw Error('Đã rời nhóm.');
    if(data.state.scope!==group||data.state.kind!==kind)throw Error('Phạm vi đã thay đổi. Hãy tải lại nhóm.');
    // A concurrent edit can land between a successful write and the response snapshot.
    const updated=['save','test','publish','rollback'].includes(op);
    if(data.state.document.revision!==revision+(updated?1:0)){
      showConflict();
      state.runs=data.state.runs;state.runCount=data.state.runCount;
      if(op==='save')throw Error('Bản lưu vừa thay đổi ở nơi khác. Hãy kiểm tra lại trước khi chạy thử.');
    }else{
      accept(data.state);
      if(edits){draft=edits;dirty=true;}
    }
    return data.result;
  }
  function confirmAction(action,extra){
    const where=`${title||group} (${state.scope})`;
    if(action==='publish')return confirm(kind==='data'
      ?`Chọn “${draft.name}” để chạy thủ công cho ${where}? Chưa thực hiện tác vụ.`
      :`Bật “${draft.name}” cho ${where}? Bot có thể trả lời trực tiếp trong nhóm khi có câu hỏi phù hợp. Bản mới sẽ thay bản trả lời đang dùng.`);
    if(action==='run')return confirm(`Chạy ngay v${state.active.version} “${state.active.definition.name}” cho ${where}? Tác vụ sẽ ghi dữ liệu. Các bước phân tích có thể gọi AI và phát sinh phí.`);
    if(action==='rollback')return confirm(`${extra.version?`${kind==='data'?'Chọn':'Bật trả lời với'} v${extra.version}`:kind==='data'?'Bỏ chọn bản dữ liệu':'Dùng lại luồng trả lời mặc định'} cho ${where}? Lượt đang chạy vẫn giữ phiên bản cũ.`);
    if(action==='preview')return confirm('Thử trả lời bằng AI với câu hỏi và dữ liệu tìm được? Có thể phát sinh phí. Kết quả chỉ hiển thị trong quản trị.');
    return true;
  }
  async function perform(action,extra={}){
    if(busy)return;
    if(kind==='answer'&&['route','test','preview'].includes(action)&&!query.trim()){
      find('#wf-notice').textContent='Nhập câu hỏi để chạy thử.';find('#wf-query')?.focus();return;
    }
    if(!confirmAction(action,extra))return;
    clearTimeout(pollTimer);historyRequest++;
    busy=true;notice='Đang xử lý…';trackedRun='';
    const target=action==='example'?'#wf-example-result':action==='route'?'.wf-routes':action==='test'?'#wf-test-result':'#wf-notice';
    const demo=action==='example'&&activity==='guide';
    if(demo)sampleResult=null;
    else example=null;
    lock();
    if(!demo)find('#wf-notice').textContent=notice;
    let ok=false;
    try {
      if(action==='example'){
        const definition=demo?sample().definition:draft;
        const data=await request({op:'example',kind:definition.kind,group,definition,hits:demo?sampleHits:hits});
        if(demo){sampleResult=data.result;notice='';}
        else{example=data.result;notice='Minh họa bằng dữ liệu giả lập. Chưa lưu hoặc chạy thật.';}
      }else if(action==='route'){
        const data=await request({op:'route',group,goal:draft.name,query});
        routeChecks=[{...data,query},...routeChecks].slice(0,5);
        notice='Đã thử chọn luồng. Không gửi vào nhóm.';
      }else{
        if(['test','preview'].includes(action)&&dirty)await mutate('save',{definition:draft});
        const result=await mutate(action,action==='save'?{definition:draft}:['test','preview'].includes(action)?{query}:extra);
        if(action==='test')lastResult={...result,query};
        if(['run','preview','cancel'].includes(action))trackedRun=result.id;
        notice=({
          save:'Đã lưu bản nháp. Phiên bản đang dùng chưa thay đổi.',
          test:result.status==='failed'?'Mô phỏng thất bại. Xem bước bị lỗi bên dưới.':'Đã mô phỏng. Kiểm tra kết quả trước khi áp dụng.',
          preview:'Đã xếp hàng thử câu trả lời. Kết quả chỉ hiển thị trong lịch sử.',
          publish:kind==='data'?'Đã chọn bản để chạy. Bấm Chạy ngay khi bạn muốn bắt đầu.':'Đã bật trả lời cho câu tra cứu phù hợp trong nhóm.',
          rollback:'Đã đổi phiên bản cho lượt mới.',run:'Đã xếp hàng xử lý dữ liệu. Có thể đóng trang.',
          cancel:'Đã yêu cầu dừng sau đợt đang xử lý.',
        })[action];
        if(['preview','run','cancel','publish'].includes(action))activity='history';
      }
      ok=true;
    }catch(error){notice=error.message;}
    finally{
      busy=false;draw();schedulePoll();
      if(!disposed){
        const result=find(ok?target:'#wf-notice');
        result?.setAttribute('tabindex','-1');result?.focus({preventScroll:true});
        result?.scrollIntoView({block:'nearest'});
      }
    }
  }
  async function refreshHistory(){
    const current=++historyRequest;
    clearTimeout(pollTimer);
    try{
      const next=await request();
      if(disposed||current!==historyRequest)return;
      if(next.scope!==group||next.kind!==kind)return;
      const policyChanged=state.overview.answer.version!==next.overview.answer.version;
      if(next.document.revision!==state.document.revision){
        if(dirty||query.trim()&&activity==='test'){
          showConflict();
          next.document=state.document;
          next.errors=state.errors;
          next.canRun=false;
        }else{
          accept(next);
          lastResult=null;example=null;routeChecks=[];query='';
          notice='Đã cập nhật phiên bản mới từ nơi khác.';
          if(activity!=='search'){draw();return;}
        }
      }
      const focus=document.activeElement;
      const focusedId=focus?.id,focusedAction=focus?.dataset?.wf;
      const changedControls=state.active?.version!==next.active?.version||state.canRun!==next.canRun||state.worker.ready!==next.worker.ready;
      const changedOverview=JSON.stringify(state.overview)!==JSON.stringify(next.overview);
      const changedRuns=JSON.stringify(state.runs)!==JSON.stringify(next.runs);
      state=next;
      if(activity==='search'){
        if(policyChanged){
          lookup.policyChanged();
          const template=document.createElement('template');
          template.innerHTML=searchPanel(state,lookup.search,esc);
          find('#wf-policy').textContent=template.content.querySelector('#wf-policy').textContent;
          const select=find('#wf-find-source'),updated=template.content.querySelector('#wf-find-source');
          select.replaceChildren(...updated.options);
          select.disabled=updated.disabled;
          select.value=lookup.search.source;
          find('#wf-find-hint').textContent=template.content.querySelector('#wf-find-hint').textContent;
          if(lookup.search.error){
            find('#wf-found').replaceWith(template.content.querySelector('#wf-found'));
            find('#wf-find button').disabled=false;
            find('#wf-find button').textContent='Tìm nguồn';
          }
        }
        return;
      }
      const overview=find('#wf-overview');
      if(overview&&changedOverview){
        const expanded=overview.querySelector('details')?.open;
        const tab=focus?.dataset?.wfTab;
        const focused=overview.contains(focus);
        overview.innerHTML=operationSummary(state,statuses,dirty);
        overview.querySelector('details').open=!!expanded;
        if(focused&&tab)overview.querySelector('[data-wf-tab]')?.focus({preventScroll:true});
        else if(focused&&focus?.matches('summary'))overview.querySelector('summary').focus({preventScroll:true});
      }
      const runControls=find('#wf-versions');
      if(changedControls){
        const banner=find('.wf-worker');
        banner.hidden=next.worker.ready;
        banner.querySelector('span').textContent=next.worker.detail;
        if(runControls){
          const version=find('#wf-version')?.value;
          runControls.innerHTML=versions();
          if(version&&find('#wf-version'))find('#wf-version').value=version;
          if(focusedId==='wf-version')find('#wf-version')?.focus({preventScroll:true});
          else if(focusedAction)runControls.querySelector(`[data-wf="${focusedAction}"]`)?.focus({preventScroll:true});
        }
        if(activity==='test'){
          const run=find('[data-wf="run"]'),preview=find('[data-wf="preview"]'),publish=find('[data-wf="publish"]');
          if(run)run.disabled=!next.canRun;
          const blocked=draft.scope!==group||!!draftWarning(draft)||(!dirty&&state.errors.length>0);
          if(preview)preview.disabled=!next.worker.ready||blocked;
          const receipt=state.document.test;
          if(publish)publish.disabled=dirty||!next.worker.ready||blocked||receipt?.status!=='completed'
            ||receipt.capability!==state.capability||state.active?.digest===receipt.digest;
        }
      }
      if(stale)showConflict();
      if(!changedRuns)return;
      if(trackedRun&&!stale){
        const latest=state.runs.find(run=>run.id===trackedRun);
        if(latest&&!['queued','running'].includes(latest.status)){
          notice=`${latest.mode==='data'?'Xử lý dữ liệu':'Thử câu trả lời'} · ${statuses[latest.status]}. Xem chi tiết trong lịch sử.`;
          find('#wf-notice').textContent=notice;
          trackedRun='';
        }
      }
      const box=find('#wf-history');
      if(box){
        const open=new Map([...box.querySelectorAll('[data-run-id]')].map(row=>[row.dataset.runId,row.open]));
        const focus=document.activeElement?.closest('[data-run-id]')?.dataset.runId;
        box.innerHTML=history();
        for(const row of box.querySelectorAll('[data-run-id]')){
          if(open.has(row.dataset.runId))row.open=open.get(row.dataset.runId);
          if(row.dataset.runId===focus)row.querySelector('summary').focus({preventScroll:true});
        }
      }
    }catch(error){
      if(!stale&&!disposed&&current===historyRequest&&find('#wf-notice'))find('#wf-notice').textContent=error.message;
    }finally{
      if(!disposed&&current===historyRequest)schedulePoll();
    }
  }
  function schedulePoll(){
    clearTimeout(pollTimer);
    if(disposed||!state)return;
    const pending=state.runs.some(run=>['queued','running'].includes(run.status));
    if(pending||!state.worker.ready)pollTimer=setTimeout(refreshHistory,pending?4000:15000);
  }
  function showEditor(){
    draw();
    const inspector=find('.wf-inspector');
    if(!inspector)return;
    if(matchMedia('(max-width:900px)').matches){
      inspector.focus({preventScroll:true});
      inspector.scrollIntoView({block:'start'});
    }else find('.wf-step.selected')?.focus({preventScroll:true});
  }
  function configNode(el){
    const id=el.closest('[data-wf-config]')?.dataset.wfConfig||selected;
    return draft?.nodes.find(node=>node.id===id);
  }
  root.addEventListener('submit',event=>{
    if(event.target.id!=='wf-find')return;
    event.preventDefault();
    if(!busy&&activity==='search')void lookup.submit();
  },events);
  root.addEventListener('input',event=>{
    if(busy)return;
    const el=event.target,node=configNode(el);
    if(el.id==='wf-query'){
      query=el.value;
      const outdated=!!lastResult&&lastResult.query!==query;
      find('#wf-query-changed').hidden=!outdated;
      find('#wf-test-result').hidden=outdated;
      if(example){
        example=null;
        find('#wf-example-result').replaceChildren();
        find('.wf-example').open=false;
        find('#wf-notice').textContent='';
      }
      return;
    }
    if(el.id==='wf-name'){draft.name=el.value;changed();}
    if(el.dataset.wfNumber&&node){node.config[el.dataset.wfNumber]=Number(el.value);changed();}
    if(el.dataset.wfText&&node){node.config[el.dataset.wfText]=el.value;changed();}
  },events);
  root.addEventListener('change',event=>{
    if(busy)return;
    const el=event.target,node=configNode(el);
    if(el.id==='wf-sample'){chooseSample(el.value);return;}
    if(el.id==='wf-hits'){
      const n=el.value==='error'?'error':Number(el.value);
      if(activity==='guide'){sampleHits=n;sampleResult=null;}
      else{hits=n;example=null;}
      find('#wf-example-result').replaceChildren();return;
    }
    if(el.dataset.wfSource&&node){node.config.sources=[...root.querySelectorAll('[data-wf-source]:checked:not(:disabled)')].map(input=>input.dataset.wfSource);changed();}
    if(el.dataset.wfLink&&node){
      if(el.value)node[el.dataset.wfLink]=el.value;else delete node[el.dataset.wfLink];
      changed();draw();find('#'+el.id)?.focus({preventScroll:true});
    }
  },events);
  root.addEventListener('click',event=>{
    const button=event.target.closest('button');if(!button||busy)return;
    if(button.dataset.wfStage){
      const stage=button.dataset.wfStage;
      if(stage==='search'){
        if(activity!=='search')void switchTo(kind,'search');
      }else if(activity==='search'||stage!==kind)void switchTo(stage,'guide');
      return;
    }
    if(button.dataset.wfTab){void switchTo(kind,button.dataset.wfTab);return;}
    if(button.dataset.wfSample){chooseSample(button.dataset.wfSample);return;}
    if(button.dataset.wfNode){selected=button.dataset.wfNode;showEditor();return;}
    if(button.dataset.wfCancel){void perform('cancel',{runId:button.dataset.wfCancel});return;}
    const action=button.dataset.wf;if(!action)return;
    if(action==='toggle-editor'){
      advanced=!advanced;draw();find('[data-wf="toggle-editor"]')?.focus({preventScroll:true});return;
    }
    if(action==='use-sample'){
      const item=sample();
      if(item)void switchTo(item.definition.kind,'edit',item);return;
    }
    if(action==='run'){void perform('run',{version:state.active.version});return;}
    if(action==='reload'){if(dirty&&!confirm('Tải bản đã lưu và bỏ các thay đổi chưa lưu?'))return;void load();return;}
    if(action==='go-test'){void switchTo(kind,'test');return;}
    if(action==='refresh-history'){void refreshHistory();return;}
    if(action==='template'){if(draft.scope!==state.scope&&!confirmReplacement(state.overview[kind]))return;if(dirty&&!confirm('Thay bản đang sửa bằng mẫu?'))return;draft=structuredClone(state.template);selected=draft.entry;hits=1;changed();draw();return;}
    if(['add','up','down','remove'].includes(action)&&draft.scope!==group)return;
    const task=button.closest('[data-wf-task]');
    if(task)selected=task.dataset.wfTask;
    if(action==='add'){
      const type=find('#wf-add-type').value,entry=state.catalog.find(item=>item.type===type),id=`step_${Date.now().toString(36)}`;
      if(button.closest('.wf-task-list'))selected=dataSequence(draft).at(-1)?.id??draft.entry;
      const target=draft.nodes.find(node=>node.id===selected&&node.type!=='end');
      if(!entry||entry.unavailable||!target||draft.nodes.length>=24)return;
      const node={id,type,config:structuredClone(entry.defaults),next:target.next};
      if(type==='condition')node.otherwise=draft.nodes.find(item=>item.type==='text')?.id;
      target.next=id;
      draft.nodes.splice(draft.nodes.indexOf(target)+1,0,node);
      selected=id;changed();showEditor();
      find('.wf-task-list #wf-add-type')?.focus();
      return;
    }
    if(['remove','up','down'].includes(action)){
      const node=draft.nodes.find(item=>item.id===selected);
      if(!node||['start','end'].includes(node.type))return;
      const steps=dataSequence(draft),index=steps?.indexOf(node);
      if(action==='remove'){
        for(const other of draft.nodes){
          if(other.next===node.id)other.next=node.next;
          if(other.otherwise===node.id)other.otherwise=node.next;
        }
        draft.nodes.splice(draft.nodes.indexOf(node),1);
        selected=task?(steps[index+1]??steps[index-1])?.id??draft.entry:draft.entry;
      }else{
        const next=index+(action==='up'?-1:1);
        if(!steps||index<0||next<0||next>=steps.length)return;
        [steps[index],steps[next]]=[steps[next],steps[index]];
        draft.nodes=[draft.nodes.find(n=>n.id===draft.entry),...steps,draft.nodes.find(n=>n.type==='end')];
        draft.nodes.forEach((item,i)=>{if(item.type!=='end')item.next=draft.nodes[i+1].id;});
      }
      changed();showEditor();
      if(task){
        const row=find(`[data-wf-task="${selected}"]`);
        const focus=row?.querySelector(`[data-wf="${action}"]:enabled`)??row?.querySelector('button:enabled')??find('#wf-add-type');
        focus?.focus();
      }
      return;
    }
    if(action==='rollback'){void perform('rollback',{version:Number(find('#wf-version').value)});return;}
    if(action==='disable'){void perform('rollback',{version:null});return;}
    void perform(action);
  },events);
  window.addEventListener('beforeunload', event => {
    if (dirty) { event.preventDefault(); event.returnValue = true; }
  }, events);
  void load();
  const dispose = () => { disposed=true;clearTimeout(pollTimer);lookup.cancel();controller.abort(); };
  dispose.hasChanges = () => dirty;
  return dispose;
}
