import { evidenceView } from './workflow-evidence.js';

export const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const date=value=>value?new Date(value).toLocaleString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh',dateStyle:'short',timeStyle:'short'}):'Chưa ghi nhận';
const account=scope=>scope.startsWith('bot:')?'Kho bot':'Tài khoản '+scope.split(':')[0];
const sourceName=id=>id==='bot'?'Kho bot':'Kho tài khoản';

export function operationSummary(state,statuses,dirty){
  const {kind,scope,overview}=state,info=overview[kind],data=kind==='data';
  const current=info.version?`${data?'Đã chọn':'Đang bật'} v${info.version} · ${esc(info.name)}`
    :data?'Chưa chọn bản để chạy':'Đang dùng cách trả lời mặc định';
  const draft=dirty?'Đang sửa · chưa lưu':info.draft?`Bản nháp · ${esc(info.draft)}`:'Chưa lưu bản nháp';
  const last=info.last,source=account(info.source||scope);
  const recent=last?`${esc(statuses[last.status])}${last.version?' · v'+last.version:''} · ${date(last.at)}`:'Chưa ghi nhận lượt chạy từ nguồn này';
  return `<div class="wf-current">
    <div><h2>${current}</h2><p>${data?'Chỉ chạy khi bạn yêu cầu · Không gửi tin':'Một bản trả lời dùng chung cho cả nhóm Telegram'} · ${esc(source)}</p>
      ${info.source&&info.source!==scope?'<p class="wf-caution">Nguồn đang bật khác với tài khoản đang xem.</p>':''}
      <p>${draft}${info.draftSource!==scope&&!dirty?' · '+esc(account(info.draftSource)):''}</p></div>
    <div><span>${esc(account(scope))} · Lần chạy gần nhất</span><p>${recent}</p></div>
    <button type="button" class="btn" data-wf-tab="${info.version?'history':'edit'}">${info.version?data?'Xem bản và chạy':'Quản lý phiên bản':info.draft||dirty?'Xem bản nháp':'Tự thiết lập'}</button>
  </div>
  ${data?archiveNotice(overview.archive):''}
  <details class="wf-explain"><summary>${data?'Tin đến từ đâu và khi nào cần cập nhật?':'Khi nào bot dùng quy trình này?'}</summary>
    <dl>${data?`
      <dt>Thu thập</dt><dd>Khi kết nối, tài khoản có thể tự thu thập tin và media theo cấu hình và quyền đọc. Nếu thiếu tin, kiểm tra <button class="wf-link" data-view="messages">Tin nhắn ↗</button> và <button class="wf-link" data-view="jobs">Tiến độ thu thập ↗</button>.</dd>
      <dt>Tìm kiếm</dt><dd>Tin đã lưu có thể chưa vào chỉ mục. Hai kho có chỉ mục riêng. Mốc quét chỉ phản ánh lần kiểm tra gần nhất. <button class="wf-link" data-wf-stage="search">Thử tìm nguồn</button></dd>`:`
      <dt>Chọn mục tiêu</dt><dd>Khi được gọi, bot đánh giá câu hỏi. Chỉ câu tra cứu độc lập, phù hợp mục tiêu đã bật mới dùng bản này. Tin trả lời, chuyển tiếp, ảnh và yêu cầu tóm tắt theo số tin có cách xử lý riêng.</dd>
      <dt>Tìm và soạn</dt><dd>Bot tìm theo từ khóa trong kho được chọn, đếm kết quả và giới hạn phần trích dẫn. Các bước và nhánh tiếp theo do bạn thiết lập.</dd>
      <dt>Hỏi riêng</dt><dd><button class="wf-link" data-chat-group="${esc(scope)}">Chat kho dữ liệu ↗</button> tìm nguồn theo cách riêng và chỉ trả lời trong trang quản trị.</dd>`}
    </dl></details>`;
}

function archiveNotice(archive){
  if(!archive)return '<p class="wf-archive">Đang dùng kho bot. Chọn nhóm có kho tài khoản để đồng bộ lịch sử hoặc chắt lọc kiến thức.</p>';
  const {status,collectedAt,indexedAt,sources}=archive;
  const explanation={
    missing:'Chưa có chỉ mục. Dùng mẫu Làm mới tìm kiếm nếu tin đã có trong kho.',
    partial:'Chỉ mục đang dở. Kiểm tra lịch sử trước khi chạy lại.',
    changed:'Kho tin đã thay đổi sau lần lập chỉ mục. Hãy kiểm tra tìm kiếm.',
    unknown:'Chưa đủ thông tin để so sánh hai mốc.',
    scanned:'Đã quét hết phạm vi tại lần lập chỉ mục gần nhất.',
  };
  return `<div class="wf-archive">
    <span>Quét kho <strong>${date(collectedAt)}</strong></span>
    <span>Lập chỉ mục <strong>${date(indexedAt)}</strong>${sources!=null?' · '+Number(sources).toLocaleString('vi-VN')+' nguồn':''}</span>
    <span class="${status==='scanned'?'':'wf-caution'}">${esc(explanation[status])}</span>
  </div>`;
}

// Display the actual execution order, even for older flows stored out of order.
export function dataSequence(flow){
  if(flow.kind!=='data')return null;
  const remaining=new Map(flow.nodes.map(node=>[node.id,node]));
  const sequence=[];
  let current=flow.entry;
  while(remaining.has(current)){
    const node=remaining.get(current);
    remaining.delete(current);
    if(node.type==='end')return !remaining.size&&!node.next?sequence:null;
    if(node.type!=='start')sequence.push(node);
    current=node.next;
  }
  return null;
}

export function taskList(steps,catalog,describe){
  const tasks=catalog.filter(item=>item.effect==='write'&&!item.unavailable);
  const full=steps.length>=22;
  const lastIndex=steps.findLastIndex(step=>step.type==='index_rag');
  const mayBeStale=lastIndex>=0&&steps.slice(lastIndex+1).some(step=>['pull_all','extract_domains'].includes(step.type));
  return `<section class="wf-task-list" aria-labelledby="wf-task-title">
    <h3 id="wf-task-title">Thứ tự thực hiện</h3>
    <p class="note">Chạy từ trên xuống. Nếu một bước gặp lỗi, quy trình dừng tại đó.</p>
    ${mayBeStale?'<p class="wf-caution">Có bước bổ sung dữ liệu sau khi lập chỉ mục. Đặt bước lập chỉ mục sau khi đồng bộ hoặc chắt lọc để tìm được nội dung mới.</p>':''}
    <ol>${steps.map((step,index)=>{
      const title=catalog.find(item=>item.type===step.type)?.label||step.type;
      const action=(op,label,disabled=false)=>`<button type="button" class="btn btn-ghost" data-wf="${op}"
        aria-label="${esc(label+' bước '+(index+1)+' · '+title)}" ${disabled?'disabled':''}>${label}</button>`;
      return `<li data-wf-task="${esc(step.id)}">
        <span class="wf-rank">${String(index+1).padStart(2,'0')}</span>
        <div><strong>${esc(title)}</strong><p class="note">${esc(describe(step))}</p></div>
        <div class="wf-tools">${action('up','Đưa lên',index===0)}${action('down','Đưa xuống',index===steps.length-1)}${action('remove','Bỏ')}</div>
      </li>`;
    }).join('')}</ol>
    <div class="wf-add"><div class="field"><label for="wf-add-type">Thêm tác vụ vào cuối danh sách</label>
      <select id="wf-add-type" ${full?'disabled':''}>${tasks.map(task=>`<option value="${esc(task.type)}">${esc(task.label)}</option>`).join('')}</select></div>
      <button type="button" class="btn" data-wf="add" ${full?'disabled':''}>Thêm tác vụ</button>
    </div>
    ${full?'<p class="note">Đã đủ 22 tác vụ. Bỏ một tác vụ trước khi thêm.</p>':''}
  </section>`;
}

export function draftWarning(flow){
  if(!flow.name.trim())return 'Nhập tên hoặc mục tiêu của quy trình.';
  if(flow.kind==='data'){
    const sequence=dataSequence(flow);
    if(!sequence)return 'Kiểm tra bước Chạy tiếp. Cần đi qua mỗi bước một lần và tới Kết thúc.';
    if(!sequence.length)return 'Hãy thêm ít nhất một tác vụ trước khi chạy thử.';
  }
  for(const node of flow.nodes){
    if(node.type==='text'&&!node.config.text.trim())return 'Nhập nội dung thông báo trước khi chạy thử.';
    if(node.type==='answer'&&!node.config.instructions.trim())return 'Nhập cách viết câu trả lời trước khi chạy thử.';
    if(node.type==='condition'&&(!Number.isInteger(node.config.minimum)||node.config.minimum<1||node.config.minimum>10))return 'Ngưỡng tối thiểu phải là số nguyên từ 1 đến 10.';
    if(node.type!=='retrieve')continue;
    const {sources,limit,maxChars}=node.config;
    if(!sources.length)return 'Hãy chọn ít nhất một nguồn tìm kiếm.';
    if(!Number.isInteger(limit)||limit<1||limit>10)return 'Giới hạn tìm kiếm phải là số nguyên từ 1 đến 10.';
    if(!Number.isInteger(maxChars)||maxChars<500||maxChars>4000)return 'Độ dài bằng chứng phải từ 500 đến 4.000 ký tự.';
    const next=flow.nodes.find(n=>n.id===node.next);
    if(next?.type==='condition'&&flow.nodes.filter(n=>n.next===next.id||n.otherwise===next.id).length===1&&next.config.minimum>limit){
      return `Cần ${next.config.minimum} kết quả nhưng chỉ tìm tối đa ${limit}. Hãy giảm ngưỡng hoặc tăng giới hạn tìm kiếm.`;
    }
  }
  return '';
}

// Only expose the compact form when it faithfully represents every branch.
export function standardAnswer(flow){
  if(flow.kind!=='answer'||flow.nodes.length!==6)return null;
  const byType=Object.fromEntries(flow.nodes.map(node=>[node.type,node]));
  const {start,retrieve,condition,answer,text,end}=byType;
  if(!start||!retrieve||!condition||!answer||!text||!end||flow.entry!==start.id
    ||start.next!==retrieve.id||retrieve.next!==condition.id||condition.next!==answer.id
    ||condition.otherwise!==text.id||answer.next!==end.id||text.next!==end.id)return null;
  return byType;
}

export function branchSummary(flow,warning=draftWarning(flow)){
  const message=warning?`<p class="wf-caution" role="alert">${esc(warning)}</p>`:'';
  const standard=standardAnswer(flow);
  if(!standard)return message;
  const {retrieve,condition,text}=standard;
  const min=condition.config.minimum,config=retrieve.config;
  return `<div class="wf-fork">
    ${message}
    <div class="wf-search"><strong>Tìm nguồn</strong> · ${config.sources.map(sourceName).join(' + ')||'Chưa chọn nguồn'} · tối đa ${esc(config.limit)} kết quả và ${Number(config.maxChars).toLocaleString('vi-VN')} ký tự</div>
    <div class="wf-branches"><div><strong>Từ ${esc(min)} kết quả</strong><p>AI soạn câu trả lời từ trích đoạn.</p></div>
      <div><strong>Dưới ${esc(min)} kết quả</strong><p>${esc(text.config.text)}</p></div></div>
    <p class="note">Số kết quả không cho biết thông tin đã được xác minh. Nếu lỗi đọc nguồn, bot dừng quy trình.</p>
  </div>`;
}

function exampleControls(flow,hits,result,catalog,disabled){
  const limits=flow.nodes.filter(n=>n.type==='retrieve').map(n=>Number(n.config.limit));
  const limit=Math.min(10,Math.max(0,...limits));
  if(flow.kind!=='answer'||!(limit>0))return '';
  const options=Array.from({length:limit+1},(_,i)=>i);
  return `<details class="wf-example" ${result?'open':''}><summary>Thử nhánh bằng số liệu giả lập</summary>
    <p class="note">Không lưu, không đọc tin, không gọi AI. Ví dụ này không dùng để bật trả lời.</p>
    <div class="wf-actions"><div class="field"><label for="wf-hits">Số kết quả ví dụ</label>
      <select id="wf-hits">${options.map(i=>`<option value="${i}" ${i===hits?'selected':''}>${i} kết quả</option>`).join('')}<option value="error" ${hits==='error'?'selected':''}>Lỗi đọc nguồn</option></select>
    </div><button type="button" class="btn" data-wf="example" ${disabled?'disabled':''}>Xem nhánh sẽ chạy</button></div>
    <div id="wf-example-result" role="status">${result?exampleResult(result,catalog):''}</div></details>`;
}

export function library(state,chosen,hits,result){
  const templates=state.templates.filter(t=>t.definition.kind===state.kind);
  const item=templates.find(t=>t.id===chosen)??templates[0];
  if(!item)return '<p class="note">Chưa có mẫu. Bạn có thể tự thiết lập trong Bản nháp.</p>';
  const {definition:flow}=item,data=flow.kind==='data';
  const blocked=item.requiresArchive&&!state.overview.archive;
  const steps=flow.nodes.filter(n=>!['start','end'].includes(n.type));
  return `<div class="wf-library">
    <div class="wf-picker" role="group" aria-label="Chọn mẫu theo mục tiêu">
      <h3>Chọn mẫu theo mục tiêu</h3>
      ${templates.map((t,i)=>`<button type="button" data-wf-sample="${esc(t.id)}" aria-pressed="${t===item}">
        <span>${String(i+1).padStart(2,'0')}</span><span>${esc(t.definition.name)}${t.requiresArchive&&!state.overview.archive?'<small>Cần kho tài khoản</small>':''}</span><span aria-hidden="true">›</span></button>`).join('')}
    </div>
    <div class="field wf-mobile-picker"><label for="wf-sample">Chọn mẫu theo mục tiêu</label><select id="wf-sample">${templates.map(t=>`<option value="${esc(t.id)}" ${t===item?'selected':''}>${esc(t.definition.name)}${t.requiresArchive&&!state.overview.archive?' · Cần kho tài khoản':''}</option>`).join('')}</select></div>
    <article class="wf-sample" aria-labelledby="wf-sample-title">
      <div class="eyebrow">${data?'Tác vụ thủ công':'Câu hỏi trên Telegram'}</div>
      <h2 id="wf-sample-title">${esc(flow.name)}</h2><p>${esc(item.goal)}</p>
      <blockquote>${esc(item.example)}</blockquote>
      ${data?`<ol class="wf-sequence">${steps.map(n=>`<li>${esc(state.templateLabels[n.type])}</li>`).join('')}<li>Kiểm tra kết quả</li></ol>`:branchSummary(flow)}
      <p>${esc(item.outcome)}</p><p class="note">${esc(item.cost)}</p>
      ${blocked?'<p class="wf-caution">Mẫu này cần kho theo tài khoản. Chọn nguồn khác ở Phạm vi dữ liệu.</p>':''}
      <div class="wf-actions"><button class="btn btn-primary" data-wf="use-sample" ${blocked?'disabled':''}>Tạo bản nháp từ mẫu</button>
      <span>Bạn có thể sửa và thử trước khi áp dụng.</span></div>
      ${blocked?'':exampleControls(flow,hits,result,state.templateLabels,false)}
    </article>
  </div>`;
}

function simulationOutcome(result,draft,labels,trace){
  const path=result.trace.filter(step=>step.status!=='skipped');
  const failed=result.status==='failed',error=path.find(step=>step.status==='error');
  const reply=path.findLast(step=>step.type==='text'||step.type==='answer');
  const evidence=path.findLast(step=>step.type==='condition'||step.type==='retrieve');
  const name=step=>labels[step.type]||step.type;
  let title,description,message;
  if(failed){
    title=error?'Dừng ở bước '+name(error):'Mô phỏng thất bại';
    description=error?.detail||'Hãy kiểm tra các bước rồi thử lại.';
  }else if(draft.kind==='data'){
    title='Đã kiểm tra thứ tự xử lý';
    description=path.filter(step=>step.status==='simulated').map(name).join(' → ');
  }else if(reply?.type==='text'){
    title='Bot sẽ dùng thông báo đã cấu hình';
    description=evidence?.detail;
    message=draft.nodes.find(node=>node.id===reply.id)?.config.text;
  }else{
    title='Bot sẽ dùng AI để soạn câu trả lời';
    description=[evidence?.detail,'Lượt mô phỏng này chưa gọi AI.'].filter(Boolean).join(' ');
  }
  return `<section class="wf-outcome${failed?' wf-outcome-error':''}">
    <h3>${esc(title)}</h3>
    ${description?`<p>${esc(description)}</p>`:''}
    ${message?`<div class="wf-answer">${esc(message)}</div>`:''}
    <p class="note">${result.query?`Câu đã thử · ${esc(result.query)}<br>`:''}${draft.kind==='data'?'Chưa chạy tác vụ hay ghi dữ liệu.':'Không gửi vào nhóm.'} ${date(result.at)}</p>
    ${(result.searches||[]).map((search,i,list)=>`${list.length>1?`<h3>Lần tìm ${i+1}</h3>`:''}${evidenceView(search,esc)}`).join('')}
    <details class="wf-trace-panel"><summary>Xem từng bước mô phỏng</summary>${trace(result.trace)}</details>
  </section>`;
}

export function testPanel({kind,draft,state,dirty,query,lastResult,trace,routeChecks,hits,example}){
  const data=kind==='data', receipt=state.document.test;
  const simulated=!dirty&&(lastResult||receipt);
  const tested=simulated&&simulated.status==='completed'&&receipt?.status==='completed'
    &&receipt.capability===state.capability&&receipt.digest===simulated.digest;
  const same=tested&&state.active?.digest===receipt.digest;
  const foreign=draft.scope!==state.scope;
  const warning=draftWarning(draft)||(!dirty?state.errors.join(' '):'');
  const blocked=foreign||!!warning;
  const summary=branchSummary(draft,warning);
  const effects=draft.nodes.map(n=>n.type);
  const beforeRun=data?`Việc chọn bản chưa chạy tác vụ. ${effects.includes('pull_all')?'Đồng bộ có thể tải tin và tệp. ':''}${effects.includes('extract_domains')||effects.includes('analyze_members')?'Phân tích có thể gửi dữ liệu tới AI và phát sinh phí. ':''}Bấm Chạy ngay để xử lý dữ liệu.`
    :same?'Bot đang dùng bản này cho câu tra cứu phù hợp. Để tắt, mở Lịch sử.'
      :'Câu hỏi phù hợp với mục tiêu này có thể nhận trả lời trong nhóm. Bản trả lời mới thay bản đang dùng cho cả nhóm.';
  return `<section class="wf-test-intro">
    <h2>${esc(draft.name)}</h2>
    <p>${data?'Kiểm tra thứ tự các bước. Chưa đồng bộ hay ghi dữ liệu vào kho.':'Tìm theo cấu hình bản nháp và xem nhánh sẽ chạy. Mô phỏng bỏ qua bước chọn mục tiêu, không gọi AI hay gửi tin.'}</p>
    ${data&&!warning?`<ol class="wf-sequence">${dataSequence(draft).map(n=>`<li>${esc(state.templateLabels[n.type])}</li>`).join('')}</ol>`:''}
    ${warning?summary:summary?`<details><summary>Xem nguồn và điều kiện</summary>${summary}</details>`:''}
    </section>
    <div class="wf-simulate">
    ${!data?`<div class="field"><label for="wf-query">Câu hỏi để chạy thử</label><textarea id="wf-query" rows="2" maxlength="500" autocomplete="off" placeholder="Nhập một câu hỏi của thành viên">${esc(query)}</textarea></div>`:''}
    ${dirty?`<p class="wf-caution">${data?'Chạy mô phỏng sẽ':'Mô phỏng và thử câu trả lời với AI sẽ'} lưu bản nháp đang sửa trước.</p>`:''}
    <div class="wf-actions"><button class="btn btn-primary" data-wf="test" ${blocked?'disabled':''}>Chạy mô phỏng</button>
      <button type="button" class="wf-link" data-wf-tab="edit">Sửa bản nháp</button></div>
    ${!dirty&&receipt&&receipt.capability!==state.capability?'<p class="wf-caution">Dịch vụ đã đổi phiên bản. Cần mô phỏng lại để áp dụng.</p>':''}
    <p class="wf-caution" id="wf-query-changed" role="status" ${!lastResult||lastResult.query===query?'hidden':''}>Câu hỏi đã đổi. Chạy mô phỏng lại để kiểm tra câu mới.</p>
    <div id="wf-test-result" ${lastResult&&lastResult.query!==query?'hidden':''}>${simulated?simulationOutcome(simulated,draft,state.templateLabels,trace):
      '<p class="note">Cần mô phỏng thành công bản nháp này trước khi áp dụng.</p>'}</div>
    ${!data&&simulated&&!lastResult?'<p class="note">Đây là lần mô phỏng đã lưu. Chạy lại để xem nguồn cho câu hỏi hiện tại.</p>':''}
    </div>
    ${!data?`<details class="wf-ai" ${routeChecks.length?'open':''}><summary>Thử với AI · Có thể phát sinh phí</summary>
      <p>Thử chọn luồng chỉ gửi mục tiêu và câu hỏi độc lập. Thử câu trả lời bỏ qua bước chọn luồng, dùng trích đoạn khi cần và lưu kết quả trong Lịch sử. Không gửi Telegram.</p>
      <div class="wf-actions"><button class="btn" data-wf="route" ${foreign?'disabled':''}>Thử chọn luồng bằng AI</button>
        <button class="btn" data-wf="preview" ${!state.worker.ready||blocked?'disabled':''}>Thử câu trả lời với AI</button></div>
      ${routeChecks.length?`<section class="wf-routes"><h3>Dự kiến khi bot được hỏi</h3><p class="note">Tối đa 5 câu gần nhất trong phiên này. Ngữ cảnh và model trên Telegram có thể khác.</p>
      <ol>${routeChecks.map(r=>`<li><span>${esc(r.query)}</span><strong>${esc(routeLabel(r))}</strong></li>`).join('')}</ol></section>`:''}</details>`:''}
    ${exampleControls(draft,hits,example,state.templateLabels,blocked)}
    <div class="wf-publish"><div><strong>${same?'Đang dùng bản này':data?'Chọn bản cho '+esc(account(state.scope)):'Áp dụng cho cả nhóm Telegram'}</strong>
      <p>${esc(beforeRun)} Lượt đã bắt đầu giữ nguyên phiên bản.</p></div>
      ${same&&data?`<button class="btn btn-primary" data-wf="run" ${state.canRun?'':'disabled'}>Chạy ngay · v${state.active.version}</button>`
       :`<button class="btn btn-primary" data-wf="publish" ${!tested||same||!state.worker.ready||blocked?'disabled':''}>${data?'Chọn bản để chạy':'Bật trả lời trong nhóm'}</button>`}
    </div>`;
}

export function exampleResult(result,catalog){
  const path=result.trace.filter(t=>t.status!=='skipped');
  const name=type=>catalog[type]||type;
  const error=path.find(t=>t.status==='error');
  const answer=path.findLast(t=>t.type==='text'||t.type==='answer');
  const condition=path.findLast(t=>t.type==='condition');
  const outcome=error?error.detail:answer?.type==='text'?result.answer:'AI sẽ soạn câu trả lời khi chạy thật.';
  return `<p>${path.map(t=>esc(name(t.type))).join(' → ')}</p><p><strong>${esc(condition?.detail)}</strong> ${esc(outcome)}</p>`;
}

function routeLabel(result){
  return ({lookup:'Tra cứu theo bản nháp',recap:`Tóm tắt ${result.count} tin theo thời gian`,media:'Luồng ảnh mặc định',
    uncertain:'Chưa xác định được · Giữ mặc định',default:'Luồng mặc định'})[result.route]||'Chưa xác định được';
}
