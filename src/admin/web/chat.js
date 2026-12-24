const conversations = new Map();
export const escapeChat = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const esc = escapeChat;
function renderAvatar(result) {
  const a = result?.avatar;
  if (!a || result.status !== 'completed' || result.scope === 'all' || a.group !== result.scope ||
    !Number.isSafeInteger(a.userId) || a.userId <= 0 || (a.messageId !== undefined && (!Number.isSafeInteger(a.messageId) || a.messageId <= 0))) return '';
  const url = '/api/avatar?' + new URLSearchParams({group:a.group,user:a.userId,...(a.messageId ? {message:a.messageId} : {})});
  return `<div class="archive-chat-avatar"><a href="${esc(url)}" target="_blank" rel="noopener" aria-label="Xem ảnh đại diện" aria-haspopup="dialog"><img width="160" height="160" alt="Ảnh đại diện thành viên" src="${esc(url)}"></a>
    <span role="status">Đang tải ảnh đại diện…</span><button type="button" hidden class="btn" data-avatar-retry>Thử tải lại</button></div>`;
}
function renderChatReply(result) {
  if (!result?.answer) return '';
  const available = new Set((result.citations || []).map(c => c.id));
  const text = esc(result.answer).replace(/\[S\d+\](?:[ \t]*\[S\d+\])*/g, group => {
    const ids = [...new Set(group.match(/S\d+/g))];
    if (ids.some(id => !available.has(id))) return group;
    return `<button type="button" class="archive-chat-cite" data-chat-refs="${ids.join(' ')}" aria-expanded="false" aria-label="Xem nguồn ${ids.join(', ')}">${ids.length} nguồn</button>`;
  });
  return `<p>${text}</p>${renderAvatar(result)}<div class="archive-chat-excerpt" hidden></div>`;
}
export function renderChatTurn(turn) {
  const result = turn.result;
  const preview = result?.status === "generating" && result.citations?.[0];
  return `<article class="archive-chat-turn">
    <div class="archive-chat-question"><span>Bạn</span><p>${esc(turn.question)}</p></div>
    <div class="archive-chat-answer"><span>Agent OS · Kho dữ liệu</span>
      <div data-chat-part="reply">${renderChatReply(result)}</div>
      <p class="note" role="status" data-chat-part="status">${esc(turn.error || result?.detail || "Đang tiếp nhận câu hỏi…")}</p>
      <div class="archive-chat-elapsed" hidden></div>
      <div data-chat-part="preview">${preview ? `<div class="archive-chat-preview"><small>Trích đoạn trong lúc chờ AI · [S1] ${esc(preview.title)}</small><p>${esc(preview.text.slice(0, 280))}${preview.text.length > 280 ? "…" : ""}</p></div>` : ""}</div>
      <div data-chat-part="sources">${result?.citations?.length ? `<details class="archive-chat-sources"><summary>Nguồn tham khảo · ${result.citations.length}</summary>${result.citations.map(c => `<article data-source-id="${esc(c.id)}"><strong>[${esc(c.id)}] ${esc(c.title)}</strong><small>${esc(c.group)} · ${esc(c.source)}</small><blockquote>${esc(c.text)}</blockquote></article>`).join('')}</details>` : ''}</div>
      <div data-chat-part="coverage">${result?.coverage?.length ? `<details class="archive-chat-coverage"><summary>Phạm vi đã xét · ${result.coverage.length} nhóm${result.omittedGroups ? ` · ${result.omittedGroups} phạm vi bỏ qua` : ''}</summary>${result.coverage.map(c => `<p><strong>${esc(c.title)}</strong> · ${c.hits} nguồn tìm thấy<br>${esc(c.note)}</p>`).join('')}</details>` : ''}</div>
    </div></article>`;
}
export function mountArchiveChat(root, initialScope = '', onScopeChange = () => {}) {
  let disposed = false, ticket = 0, timer, groups = [], omitted = 0, ready = false, modelReady = false, scope = initialScope || 'all';
  const abort = new AbortController();
  const call = async (suffix = '', body) => {
    const response = await fetch(`/api/chat${suffix}`, { credentials:'same-origin', signal:abort.signal,
      ...(body ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)} : {}) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Chưa xử lý được chat.');
    return data;
  };
  const session = () => {
    if (!conversations.has(scope)) {
      if (conversations.size >= 40) conversations.delete(conversations.keys().next().value);
      conversations.set(scope,{id:crypto.randomUUID(),turns:[],draft:'',sending:false});
    }
    return conversations.get(scope);
  };
  const busy = s => s.sending || s.turns.some(t => t.id && !['completed','failed','cancelled'].includes(t.result?.status));
  function tick() {
    if (disposed) return;
    const s = session();
    root.querySelectorAll('.archive-chat-elapsed').forEach((el, i) => {
      const turn = s.turns[i];
      el.hidden = !turn || !!turn.error || ['completed','failed','cancelled'].includes(turn.result?.status);
      if (!el.hidden) {
        const seconds = Math.floor((Date.now() - turn.startedAt) / 1000);
        el.textContent = 'Đã chờ ' + seconds + ' giây · Tối đa 3 phút' + (seconds >= 25 ? ' · Bạn có thể dừng và thu hẹp câu hỏi.' : '');
      }
    });
  }
  const clock = setInterval(tick, 1000);
  function update() {
    if (disposed) return;
    const s = session(), transcript = root.querySelector('[data-chat-transcript]');
    if (!s.turns.length) {
      if (!transcript.firstElementChild && scope) {
        const examples=modelReady ? [
          ['Tóm tắt', 'Tóm tắt nội dung gần đây'],
          ['Tìm tài liệu', 'Có tài liệu nào về triển khai?'],
          ['Quyết định', 'Nhóm đã thống nhất những việc gì?']
        ] : [];
        if (scope!=='all') examples.push(['Avatar', 'Avatar của ']);
        if (examples.length) transcript.innerHTML = `<div class="archive-chat-empty">
          <h2>Gợi ý câu hỏi</h2><div class="archive-chat-examples">${examples.map(([label,q]) =>
            `<button class="btn" type="button" data-chat-example="${esc(q)}" title="${esc(label==='Avatar'?'Nhập tên hoặc @username của thành viên':q)}">${label}</button>`).join('')}</div>
        </div>`;
      }
    } else {
      transcript.querySelector('.archive-chat-empty')?.remove();
      s.turns.forEach((turn, i) => {
        let article = transcript.children[i];
        if (!article) {
          transcript.insertAdjacentHTML('beforeend', renderChatTurn(turn));
          article = transcript.children[i];
        } else if (article.dataset.revision !== String(turn.revision || 0)) {
          // Keep the original question, open disclosures and keyboard focus while polling.
          const template = document.createElement('template');
          template.innerHTML = renderChatTurn(turn);
          const answer = article.querySelector('.archive-chat-answer');
          for (const part of template.content.querySelectorAll('[data-chat-part]')) {
            const target = answer.querySelector('[data-chat-part=' + part.dataset.chatPart + ']');
            const current = target.querySelector('details'), next = part.querySelector('details');
            if (current && next) {
              // The browser owns the open attribute. Compare only the disclosure contents.
              if (current.innerHTML !== next.innerHTML) current.replaceChildren(...next.childNodes);
            } else if (target.innerHTML !== part.innerHTML) target.replaceChildren(...part.childNodes);
          }
        }
        article.dataset.revision = String(turn.revision || 0);
      });
    }
    tick();
    root.querySelector('[data-chat-submit]').disabled = busy(s) || !ready || !scope;
    root.querySelector('[data-chat-cancel]').hidden = !busy(s);
    root.querySelector('[data-chat-cancel]').disabled = s.sending;
    root.querySelector('[data-chat-new]').disabled = s.sending;
  }
  function shell() {
    const s = session();
    root.innerHTML = `<section class="archive-chat"><div class="archive-chat-toolbar"><div class="field"><label for="archive-chat-scope">Phạm vi trả lời</label><select id="archive-chat-scope">${scope ? "" : '<option value="" selected disabled>Nhóm không khả dụng · Chọn lại phạm vi</option>'}<option value="all" ${scope==='all'?'selected':''}>Tất cả nhóm được phép</option>${groups.map(g=>`<option value="${esc(g.key)}" ${g.key===scope?'selected':''}>${esc(g.title)} · ID nhóm ${esc(g.key.split(':')[1])} · Tài khoản ${esc(g.key.split(':')[0])}</option>`).join('')}</select></div><button class="btn" type="button" data-chat-new>Hội thoại mới</button></div><p class="archive-chat-boundary">Chỉ trả lời tại đây · Không gửi vào Telegram · Lịch sử tạm</p>${omitted?`<p class="note">${omitted} phạm vi không được đưa vào danh sách vì giới hạn hoặc không đọc được/quyền dữ liệu.</p>`:''}${!modelReady?'<p class="note">AI chưa sẵn sàng. Bạn vẫn có thể hỏi avatar theo tên hoặc @username trong một nhóm.</p>':''}<div data-chat-transcript class="archive-chat-transcript" aria-label="Hội thoại"></div><form class="archive-chat-compose"><label for="archive-chat-question">Câu hỏi về dữ liệu đã lưu</label><textarea id="archive-chat-question" aria-describedby="archive-chat-help" rows="3" maxlength="1000" required placeholder="Hỏi về trao đổi, tài liệu hoặc quyết định đã lưu…">${esc(s.draft)}</textarea><div class="archive-chat-compose-footer"><small id="archive-chat-help">${scope&&scope!=='all'?'Nhập “Avatar của” kèm tên hoặc @username để xem ảnh hồ sơ.':'Chọn một nhóm để xem avatar thành viên.'} Câu hỏi về nội dung sẽ gửi trích đoạn liên quan tới AI.</small><div><button class="btn" type="button" data-chat-cancel hidden>Dừng</button><button class="btn btn-primary" data-chat-submit>Hỏi kho dữ liệu</button></div></div><p data-chat-error class="note" role="status"></p></form></section>`;
    update();
  }
  async function refresh(myTicket, revalidate = false) {
    clearTimeout(timer);
    const s = session();
    if (revalidate) {
      for (const turn of s.turns) if (turn.result?.status === 'completed') { turn.result = {status:'completed',detail:'Đang kiểm tra lại nguồn…'}; turn.revision++; }
      update();
    }
    for (const turn of s.turns) {
      if (!turn.id || (!revalidate && ['completed','failed','cancelled'].includes(turn.result?.status))) continue;
      try {
        const params = new URLSearchParams({id:turn.id});
        if (!turn.result?.citations?.length) params.set('preview','1');
        const result = await call(`?${params}`);
        if (disposed || myTicket !== ticket) return;
        if (turn.result?.status === 'cancelled') continue;
        if (result.id !== turn.id || result.scope !== scope || (result.avatar && (scope === "all" || result.avatar.group !== scope)) ||
          (scope !== 'all' && [...result.citations, ...result.coverage].some(item => item.group !== scope))) {
          throw new Error('Phạm vi kết quả không khớp với nhóm đang chọn. Đã ẩn câu trả lời và nguồn.');
        }
        if (result.status === 'generating' && !result.citations.length && turn.result?.status === 'generating') result.citations = turn.result.citations;
        if (JSON.stringify(result) === JSON.stringify(turn.result) && !turn.error) continue;
        turn.result = result; turn.error = '';
      } catch (error) {
        if (disposed || myTicket !== ticket) return;
        turn.result = {status:'failed',answer:'',citations:[]}; turn.error = error.message;
      }
      turn.revision++;
      update();
    }
    if (!disposed && myTicket === ticket && busy(s)) timer = setTimeout(()=>void refresh(myTicket),1500);
  }
  const onInput = event => {
    if (event.target.id !== 'archive-chat-question') return;
    session().draft = event.target.value;
    root.querySelector('[data-chat-error]').textContent='';
  };
  const onChange = event => {
    if (event.target.id !== 'archive-chat-scope') return;
    clearTimeout(timer); ticket++; scope = event.target.value; onScopeChange(scope); shell();
    root.querySelector('#archive-chat-scope').focus({preventScroll:true});
    void refresh(ticket,true);
  };
  function photoState(event) {
    const img = event.target;
    if (!img.matches?.('.archive-chat-avatar img')) return;
    const box = img.closest('.archive-chat-avatar'), failed = event.type === 'error';
    box.querySelector('a').hidden = failed;
    box.querySelector('span').textContent = failed ? 'Chưa tải được avatar. Ảnh có thể bị giới hạn hoặc Telegram tạm thời không phản hồi.' : 'Bấm vào ảnh để xem lớn.';
    box.querySelector('button').hidden = !failed;
  }
  root.addEventListener('load', photoState, {capture:true,signal:abort.signal});
  root.addEventListener('error', photoState, {capture:true,signal:abort.signal});
  const onClick = async event => {
    const button = event.target.closest('button'); if (!button) return;
    if (button.hasAttribute('data-avatar-retry')) {
      const box = button.closest('.archive-chat-avatar');
      button.hidden = true;
      box.querySelector('span').textContent = 'Đang thử lại…';
      box.querySelector('img').src = box.querySelector('a').href;
      return;
    }
    if (button.dataset.chatRefs) {
      const article = button.closest('.archive-chat-turn');
      const panel = article.querySelector('.archive-chat-excerpt');
      const opening = button.getAttribute('aria-expanded') !== 'true';
      article.querySelectorAll('[data-chat-refs]').forEach(el => el.setAttribute('aria-expanded', 'false'));
      panel.replaceChildren();
      panel.hidden = !opening;
      if (opening) {
        const ids = new Set(button.dataset.chatRefs.split(' '));
        for (const source of article.querySelectorAll('.archive-chat-sources [data-source-id]')) {
          if (ids.has(source.dataset.sourceId)) panel.append(source.cloneNode(true));
        }
        button.setAttribute('aria-expanded','true');
        panel.scrollIntoView({ block:'nearest' });
      }
      return;
    }
    if (button.dataset.chatExample) {
      const input=root.querySelector('textarea');
      if(input.value.trim()&&input.value!==button.dataset.chatExample&&!confirm('Thay câu hỏi đang soạn bằng câu gợi ý?'))return;
      input.value=button.dataset.chatExample;
      root.querySelector('[data-chat-error]').textContent='';
      session().draft=input.value;
      input.focus();
    }
    if (!button.hasAttribute('data-chat-cancel') && !button.hasAttribute('data-chat-new')) return;
    const s = session(), myTicket = ticket;
    if(button.hasAttribute('data-chat-new')&&s.draft.trim()
      &&!confirm('Bắt đầu hội thoại mới và bỏ câu hỏi đang soạn trong phạm vi này?'))return;
    try {
      for (const turn of s.turns.filter(t=>t.id&&!['completed','failed','cancelled'].includes(t.result?.status))) {
        await call('',{cancel:turn.id});turn.revision++;turn.result={status:'cancelled',detail:'Đã dừng nhận kết quả.'};
      }
      if (disposed || myTicket !== ticket) return;
      if (button.hasAttribute('data-chat-new')) { conversations.delete(scope);ticket++;shell();root.querySelector("textarea").focus(); }
      else update();
    } catch(error) {if(!disposed&&myTicket===ticket)root.querySelector('[data-chat-error]').textContent=error.message;}
  };
  const onSubmit = async event => {
    event.preventDefault(); const s=session(); if(busy(s)||!ready||!scope||root.querySelector('#archive-chat-scope').value!==scope)return;
    const question=s.draft.trim(); const errorBox=root.querySelector('[data-chat-error]');errorBox.textContent='';
    if(/^avatar của$/iu.test(question)){
      errorBox.textContent='Nhập tên hoặc @username sau “Avatar của”.';
      root.querySelector('textarea').focus();
      return;
    }
    if(question.length<2){errorBox.textContent='Nhập ít nhất 2 ký tự.';return;}
    if(s.turns.length>=20){root.querySelector('[data-chat-error]').textContent='Đã đủ 20 lượt. Chọn Hội thoại mới để tiếp tục.';return;}
    let turn=s.turns.at(-1);
    if (!turn || turn.id || turn.question!==question) {turn={question,requestId:crypto.randomUUID()};s.turns.push(turn);}
    // Acknowledge this submission independently of the next draft and the current view.
    const submitted=s.draft;
    const submittedScope=scope;
    s.draft='';
    root.querySelector('textarea').value='';
    s.sending=true;turn.error='';turn.startedAt=Date.now();turn.revision=(turn.revision||0)+1;update();
    root.querySelector('.archive-chat-turn:last-child')?.scrollIntoView({block:'nearest'});
    try {
      const result=await call('',{scope:submittedScope,conversation:s.id,requestId:turn.requestId,question});
      turn.id=result.id;
    } catch(error) {
      turn.error=error.message;
      turn.revision++;
      if(!s.draft)s.draft=submitted;
    } finally {
      s.sending=false;
      if(!disposed&&scope===submittedScope&&conversations.get(scope)===s){
        const input=root.querySelector('textarea');
        if(!input.value&&s.draft)input.value=s.draft;
        update();
        if(turn.id)void refresh(ticket);
      }
    }
  };
  root.addEventListener('input',onInput);root.addEventListener('change',onChange);root.addEventListener('click',onClick);root.addEventListener('submit',onSubmit);
  root.textContent='Đang đọc danh sách nhóm…';
  void call('/groups').then(data=>{
    if(disposed)return;groups=data.groups;omitted=data.omitted;ready=true;modelReady=data.modelReady;
    if(scope!=='all'&&!groups.some(g=>g.key===scope))scope='';
    shell();void refresh(ticket,true);
  }).catch(error=>{if(!disposed)root.innerHTML=`<p class="error-box">${esc(error.message)}</p><a class="btn" href="/#chat">Mở lại phiên chat</a>`;});
  return ()=>{disposed=true;ticket++;clearTimeout(timer);clearInterval(clock);abort.abort();root.removeEventListener('input',onInput);root.removeEventListener('change',onChange);root.removeEventListener('click',onClick);root.removeEventListener('submit',onSubmit);};
}
