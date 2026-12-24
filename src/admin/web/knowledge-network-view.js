import { filterKnowledgeGraph, layoutKnowledgeGraph, renderKnowledgeInspector, labels, kinds } from './knowledge-network.js';
import { createKnowledgeSpace, defaultSpaceCamera, projectSpace, moveSpacePoint, stepKnowledgeSpace, MIN_SPACE_ZOOM } from './knowledge-space.js';
import { restoreKnowledgeSpace, saveKnowledgeSpace } from './knowledge-space-state.js';

const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const clamp=(n,lo,hi)=>Math.min(hi,Math.max(lo,n));

/** Scene geometry is remembered per scope in this browser, without writing graph evidence. */
export function mountKnowledgeNetwork(root,graph,{scope=''}={}) {
  const controller=new AbortController(),options={signal:controller.signal};
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  const flat=layoutKnowledgeGraph(graph),initialFlat=new Map([...flat].map(([id,p])=>[id,{...p}]));
  let space=createKnowledgeSpace(graph),saveTimer=0,storage=null;
  const cameras={'3d':defaultSpaceCamera(),'2d':defaultSpaceCamera()};
  try {storage=window.localStorage;}catch { /* Browser policy may disable local storage. */ }
  restoreKnowledgeSpace(storage,scope,space,flat,cameras);
  let camera=cameras['3d'];
  let query='',kind='all',selected='',allLabels=false,mode='3d',motion=!reduced.matches;
  let drag=null,hovered='',overScene=false,focusScene=false,inView=true,disposed=false;
  let frame=0,lastTime=0,elapsed=0,sortTick=0,suppressClickUntil=0,inertia={yaw:0,pitch:0};
  let visible=filterKnowledgeGraph(graph),nodeEls=[],edgeEls=[];
  const count=type=>graph.nodes.filter(n=>n.type===type).length;
  const stored=graph.edges.filter(e=>e.kind==='stored').length;
  const relations=[...new Set(graph.edges.filter(e=>e.kind==='stored').map(e=>e.relation))].sort();
  root.innerHTML=`<section class="knowledge-observatory"><div class="network-intro"><div><div class="eyebrow">KNOWLEDGE EXPLORER / SPACE</div><h2>Không gian tri thức</h2><p>Xoay góc nhìn, tách từng cụm, lần theo bằng chứng.</p></div>${graph.allGroups?'<span class="pill">Tất cả nhóm</span>':'<button class="btn" data-view="rag">Thử truy hồi RAG ↗</button>'}</div>
    <div class="network-metrics"><div><strong>${count('asset')}<small> / ${graph.totals.assets}</small></strong><span>Tài sản tri thức</span></div><div><strong>${stored}<small> / ${graph.totals.links}</small></strong><span>Quan hệ đã lưu</span></div><div><strong>${count('extraction')}<small> / ${graph.totals.extractions}</small></strong><span>Bản chắt lọc đang tải</span></div><div><strong>${count('source')}</strong><span>Phiên bản tin dẫn nguồn</span></div></div>
    <p class="note">Đồ thị tri thức từ dữ liệu đã lưu. Vị trí, khoảng cách và chuyển động giúp khám phá quan hệ; không biểu thị trọng số mạng nơ ron, độ tương đồng hay AI đã học.</p>
    <div class="network-toolbar"><div class="field"><label for="network-search">Tìm ý tưởng hoặc nội dung</label><input id="network-search" type="search" placeholder="Tìm trong mạng đang tải…"></div><div class="field"><label for="network-kind">Loại liên kết</label><select id="network-kind"><option value="all">Tất cả liên kết</option>${Object.entries(kinds).map(([id,label])=>`<option value="${id}">${label}</option>`).join('')}${relations.map(r=>`<option value="${esc(`relation:${r}`)}">Quan hệ: ${esc(r)}</option>`).join('')}</select></div><div class="network-zoom" role="group" aria-label="Điều khiển sơ đồ"><button class="btn" data-network-zoom="out" aria-label="Thu nhỏ">−</button><output id="network-zoom-level">100%</output><button class="btn" data-network-zoom="in" aria-label="Phóng to">+</button><button class="btn" data-network-zoom="reset">Đặt lại góc nhìn</button><button class="btn" data-network-layout="reset">Xếp lại nút</button></div></div>
    <div class="network-space-toolbar"><div class="network-mode" role="group" aria-label="Chiều không gian"><button class="btn" data-network-mode="3d" aria-pressed="true">Không gian 3D</button><button class="btn" data-network-mode="2d" aria-pressed="false">Mặt phẳng 2D</button></div><button class="btn" id="network-motion" aria-pressed="${motion}"></button><button class="btn btn-ghost" id="network-explore" disabled>Bỏ chọn nút</button><span id="network-motion-state" role="status"></span><label class="network-label-toggle"><input id="network-labels" type="checkbox">Hiện tên mọi nút</label></div>
    <div class="network-legend">${Object.entries(labels).map(([type,label])=>`<span><i class="${type}"></i>${label}</span>`).join('')}<span class="network-line stored">Quan hệ</span><span class="network-line evidence">Dẫn nguồn</span><span class="network-line category">Phân nhóm</span></div>
    <div class="network-workspace"><div class="network-canvas"><div id="network-status" role="status"></div><svg id="knowledge-map" viewBox="0 0 1120 700" tabindex="0" role="group" aria-label="Không gian tri thức; kéo nền hoặc dùng phím mũi tên để xoay, kéo nút để di chuyển" aria-describedby="network-help"><defs><marker id="network-arrow" viewBox="0 0 10 10" refX="18" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0 0L10 5L0 10Z"/></marker><radialGradient id="network-sphere" cx="30%" cy="24%" r="78%"><stop offset="0" stop-color="white" stop-opacity=".75"/><stop offset=".38" stop-color="white" stop-opacity=".06"/><stop offset="1" stop-color="black" stop-opacity=".5"/></radialGradient></defs><g id="network-edges"></g><g id="network-nodes"></g></svg><p class="network-help" id="network-help"></p></div><aside id="network-inspector" class="network-inspector" aria-label="Chi tiết nút"></aside></div>
    <p class="note" id="network-layout-state">Góc nhìn và vị trí nút được nhớ riêng cho từng nhóm trong trình duyệt này.</p><div class="field network-picker"><label for="network-node-picker">Danh sách nút trong bộ lọc</label><select id="network-node-picker"><option value="">Chọn nút để xem chi tiết…</option></select></div><p class="note">${graph.truncated?'Phạm vi có giới hạn. ':''}Mỗi nhóm đọc tối đa 100 tài sản / 300 quan hệ từ kho, 40 bản chắt lọc; sơ đồ tối đa 200 nút và 500 cạnh. ${graph.omittedLinks?`${graph.omittedLinks} cạnh nằm ngoài phạm vi hiển thị. `:''}Nguồn archive đã qua kiểm tra phạm vi và phiên bản tại lúc đọc. ${esc(graph.note)}</p></section>`;
  const find=s=>root.querySelector(s),svg=find('#knowledge-map'),nodeLayer=find('#network-nodes');
  const motionButton=find('#network-motion'),motionState=find('#network-motion-state');
  function saveLayout(){
    clearTimeout(saveTimer);
    const saved=saveKnowledgeSpace(storage,scope,space,flat,cameras);
    if(!saved)find('#network-layout-state').textContent='Trình duyệt chưa lưu được bố cục; vị trí chỉ giữ trong lần xem này.';
  }
  function updateControls() {
    root.dataset.networkMode=mode;
    for(const button of root.querySelectorAll('[data-network-mode]'))button.setAttribute('aria-pressed',String(button.dataset.networkMode===mode));
    motionButton.disabled=mode==='2d';motionButton.setAttribute('aria-pressed',String(motion));
    motionButton.textContent=motion?'Dừng chuyển động':'Bật chuyển động';
    motionState.textContent=mode==='2d'?'Bố cục phẳng':!motion?'Đã dừng':selected?'Giữ nút và góc nhìn':overScene||focusScene?'Giữ góc nhìn':'Chuyển động tự nhiên';
    find('#network-explore').disabled=!selected;
    find('#network-help').textContent=(mode==='3d'?'Kéo nền để xoay · Shift + kéo để dịch góc nhìn':'Kéo nền để dịch sơ đồ')+' · Cuộn để thu/phóng · Kéo nút để giữ vị trí · Tab + phím mũi tên để điều khiển (Shift: bước dài). “Xếp lại nút” bỏ ghim vị trí.';
    svg.setAttribute('aria-label',mode==='3d'?'Không gian tri thức 3D; kéo nền hoặc dùng phím mũi tên để xoay, kéo nút để di chuyển':'Đồ thị tri thức 2D; kéo nền hoặc dùng phím mũi tên để dịch, kéo nút để di chuyển');
    find('#network-zoom-level').textContent=`${Math.round(camera.zoom*100)}%`;
  }
  function paint() {
    const projected=new Map(visible.nodes.map(n=>[n.id,mode==='3d'?projectSpace(space.get(n.id),camera):{
      x:560+camera.panX+(flat.get(n.id).x-560)*camera.zoom,y:350+camera.panY+(flat.get(n.id).y-350)*camera.zoom,scale:camera.zoom,depth:0}]));
    for(const {el,id}of nodeEls){const p=projected.get(id);el.setAttribute('transform',`translate(${p.x.toFixed(2)} ${p.y.toFixed(2)}) scale(${p.scale.toFixed(3)})`);el.style.setProperty('--depth-opacity',String(clamp(1-p.depth/1500,.5,1)));}
    for(const {el,edge}of edgeEls){const a=projected.get(edge.from),b=projected.get(edge.to);el.setAttribute('x1',a.x);el.setAttribute('y1',a.y);el.setAttribute('x2',b.x);el.setAttribute('y2',b.y);el.style.setProperty('--depth-opacity',String(clamp(1-(a.depth+b.depth)/1500,.35,1)));}
    // Avoid moving the focused DOM node or the pointer target while interacting.
    if(mode==='3d'&&!drag&&!overScene&&!focusScene&&sortTick++%12===0){
      const ordered=[...nodeEls].sort((a,b)=>projected.get(b.id).depth-projected.get(a.id).depth);
      ordered.forEach(({el},index)=>{if(nodeLayer.children[index]!==el)nodeLayer.insertBefore(el,nodeLayer.children[index]||null);});
    }
  }
  function draw() {
    visible=filterKnowledgeGraph(graph,query,kind);
    if(!visible.nodes.some(n=>n.id===selected))selected='';
    const neighbours=new Set([selected,...visible.edges.filter(e=>e.from===selected||e.to===selected).flatMap(e=>[e.from,e.to])]);
    find('#network-status').textContent=visible.nodes.length?`${visible.nodes.length} / ${graph.nodes.length} nút · ${visible.edges.length} / ${graph.edges.length} cạnh${query?` · ${visible.matches.size} khớp, kèm nút liên quan`:''}`:graph.nodes.length?'Không có nút phù hợp với bộ lọc.':'Chưa có dữ liệu tri thức. Chắt lọc văn bản hoặc xem trạng thái pipeline để biết nguồn còn thiếu.';
    find('#network-edges').innerHTML=visible.edges.map(e=>`<line class="network-edge ${e.kind} ${e.from===selected||e.to===selected?'selected':selected?'dim':''}" ${e.kind==='stored'?'marker-end="url(#network-arrow)"':''}><title>${esc(`${e.relation}: ${e.rationale}`)}</title></line>`).join('');
    nodeLayer.innerHTML=visible.nodes.map(n=>{
      const hub=n.type==='domain'||n.type==='topic',radius=hub?15:n.type==='source'?6:10;
      const show=allLabels||visible.nodes.length<=20||hub||n.id===selected||(selected&&neighbours.has(n.id));
      return `<g class="network-node ${n.type} ${show?'':'quiet-label'} ${n.id===selected?'selected':selected&&!neighbours.has(n.id)?'dim':''}" role="button" tabindex="0" aria-pressed="${n.id===selected}" aria-label="${esc(`${labels[n.type]}: ${n.label}${n.group?` · ${n.group.title}`:''}`)}" data-network-node="${esc(n.id)}"><title>${esc(n.label)}</title><circle class="node-hit" r="24"/><circle class="node-halo" r="${hub?24:21}"/><circle class="node-core" r="${radius}"/><circle class="node-light" r="${radius}"/><text y="${hub?36:30}" text-anchor="middle">${esc(n.label.length>26?`${n.label.slice(0,25)}…`:n.label)}</text></g>`;
    }).join('');
    nodeEls=[...nodeLayer.children].map((el,i)=>({el,id:visible.nodes[i].id}));
    edgeEls=[...find('#network-edges').children].map((el,i)=>({el,edge:visible.edges[i]}));
    find('#network-node-picker').innerHTML='<option value="">Chọn nút để xem chi tiết…</option>'+visible.nodes.map(n=>`<option value="${esc(n.id)}" ${selected===n.id?'selected':''}>${n.group?`${esc(n.group.title)} · `:''}${labels[n.type]} · ${esc(n.label)}</option>`).join('');
    find('#network-inspector').innerHTML=renderKnowledgeInspector(graph,selected);find('#network-inspector').scrollTop=0;
    hovered='';updateControls();paint();syncLoop();
  }
  function select(id,focus=false) {
    if(id&&!visible.nodes.some(n=>n.id===id)){query='';kind='all';find('#network-search').value='';find('#network-kind').value='all';}
    selected=id;inertia={yaw:0,pitch:0};draw();
    if(focus)nodeEls.find(n=>n.id===id)?.el.focus({preventScroll:true});
  }
  function relocate(id,dx,dy) {
    if(mode==='3d')moveSpacePoint(space.get(id),dx,dy,camera);
    else {const p=flat.get(id);p.x=clamp(p.x+dx/camera.zoom,30,1090);p.y=clamp(p.y+dy/camera.zoom,30,650);}
    paint();
  }
  function running(){return !disposed&&mode==='3d'&&motion&&!document.hidden&&inView&&visible.nodes.length>0;}
  function tick(now) {
    frame=0;if(!running())return;
    if(lastTime&&now-lastTime<32){frame=requestAnimationFrame(tick);return;}
    const dt=lastTime?Math.min((now-lastTime)/1000,.05):1/30;lastTime=now;elapsed+=dt;
    if(!drag){
      if(!selected){
        camera.yaw+=inertia.yaw*dt;camera.pitch=clamp(camera.pitch+inertia.pitch*dt,-1.2,1.2);
        if(!overScene&&!focusScene)camera.yaw+=dt*.025;
      }
      inertia.yaw*=Math.exp(-dt*5);inertia.pitch*=Math.exp(-dt*5);
    }
    stepKnowledgeSpace(space,graph.edges,dt,elapsed,new Set([selected,hovered,drag?.nodeId,document.activeElement?.dataset?.networkNode].filter(Boolean)));
    paint();frame=requestAnimationFrame(tick);
  }
  function syncLoop(){if(!running()){cancelAnimationFrame(frame);frame=0;lastTime=0;}else if(!frame){lastTime=0;frame=requestAnimationFrame(tick);}}
  function zoomBy(factor){camera.zoom=clamp(camera.zoom*factor,MIN_SPACE_ZOOM,3);updateControls();paint();}
  function pointerPosition(event){const matrix=svg.getScreenCTM();if(!matrix)return null;const p=svg.createSVGPoint();p.x=event.clientX;p.y=event.clientY;return p.matrixTransform(matrix.inverse());}
  root.addEventListener('input',event=>{if(event.target.id==='network-search'){query=event.target.value;draw();}},options);
  root.addEventListener('change',event=>{
    if(event.target.id==='network-kind'){kind=event.target.value;draw();}
    if(event.target.id==='network-labels'){allLabels=event.target.checked;draw();}
    if(event.target.id==='network-node-picker')select(event.target.value);
  },options);
  root.addEventListener('click',event=>{
    if(event.detail>0&&performance.now()<suppressClickUntil)return;
    const modeButton=event.target.closest('button[data-network-mode]');
    if(modeButton){mode=modeButton.dataset.networkMode;camera=cameras[mode];inertia={yaw:0,pitch:0};draw();return;}
    if(event.target.closest('#network-motion')){motion=!motion;inertia={yaw:0,pitch:0};updateControls();syncLoop();return;}
    if(event.target.closest('#network-explore')){select('');return;}
    if(event.target.closest('[data-network-layout]')){space=createKnowledgeSpace(graph);for(const [id,p]of initialFlat)flat.set(id,{...p});inertia={yaw:0,pitch:0};paint();return;}
    const node=event.target.closest('[data-network-node]');if(node){select(node.dataset.networkNode,node.tagName.toLowerCase()==='g');return;}
    const action=event.target.closest('[data-network-zoom]')?.dataset.networkZoom;
    if(action==='reset'){Object.assign(camera,defaultSpaceCamera());inertia={yaw:0,pitch:0};updateControls();paint();}else if(action)zoomBy(action==='in'?1.25:.8);
  },options);
  svg.addEventListener('wheel',event=>{event.preventDefault();zoomBy(Math.exp(clamp(-event.deltaY*.001,-.2,.2)));},{...options,passive:false});
  svg.addEventListener('keydown',event=>{
    const node=event.target.closest('g[data-network-node]'),direction={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key];
    if(event.key==='Escape'){event.preventDefault();select('');svg.focus({preventScroll:true});}
    if(node&&['Enter',' '].includes(event.key)){event.preventDefault();select(node.dataset.networkNode,true);}
    if(!direction)return;event.preventDefault();const step=event.shiftKey?40:10;
    if(node){const id=node.dataset.networkNode;if(selected!==id)select(id,true);relocate(id,direction[0]*step,direction[1]*step);}
    else if(mode==='3d'&&!event.shiftKey){camera.yaw+=direction[0]*.08;camera.pitch=clamp(camera.pitch+direction[1]*.08,-1.2,1.2);paint();}
    else {camera.panX=clamp(camera.panX+direction[0]*step,-900,900);camera.panY=clamp(camera.panY+direction[1]*step,-600,600);paint();}
  },options);
  svg.addEventListener('pointerdown',event=>{
    if(event.button!==0||drag)return;const start=pointerPosition(event);if(!start)return;
    const nodeId=event.target.closest('g[data-network-node]')?.dataset.networkNode;
    if(nodeId)select(nodeId,true);else svg.focus({preventScroll:true});
    inertia={yaw:0,pitch:0};drag={id:event.pointerId,nodeId,last:start,x:event.clientX,y:event.clientY,moved:false,pan:event.shiftKey,lastTime:performance.now()};
    svg.setPointerCapture(event.pointerId);svg.classList.add('is-dragging');event.preventDefault();
  },options);
  svg.addEventListener('pointermove',event=>{
    if(!drag||drag.id!==event.pointerId)return;drag.moved ||= Math.hypot(event.clientX-drag.x,event.clientY-drag.y)>4;if(!drag.moved)return;
    const p=pointerPosition(event);if(!p)return;const dx=p.x-drag.last.x,dy=p.y-drag.last.y,now=performance.now(),dt=Math.max(.016,(now-drag.lastTime)/1000);
    if(drag.nodeId)relocate(drag.nodeId,dx,dy);
    else if(mode==='2d'||drag.pan){camera.panX=clamp(camera.panX+dx,-900,900);camera.panY=clamp(camera.panY+dy,-600,600);paint();}
    else {camera.yaw+=dx*.005;camera.pitch=clamp(camera.pitch+dy*.005,-1.2,1.2);inertia={yaw:clamp(dx*.005/dt,-1.5,1.5),pitch:clamp(dy*.005/dt,-1.5,1.5)};paint();}
    drag.last=p;drag.lastTime=now;
  },options);
  for(const type of ['pointerup','pointercancel','lostpointercapture'])svg.addEventListener(type,event=>{
    if(!drag||drag.id!==event.pointerId)return;
    if(drag.moved)suppressClickUntil=performance.now()+350;
    if(type!=='pointerup'||performance.now()-drag.lastTime>100)inertia={yaw:0,pitch:0};
    drag=null;svg.classList.remove('is-dragging');if(svg.hasPointerCapture(event.pointerId))svg.releasePointerCapture(event.pointerId);
  },options);
  svg.addEventListener('pointerenter',()=>{overScene=true;inertia={yaw:0,pitch:0};updateControls();},options);
  svg.addEventListener('pointerleave',()=>{overScene=false;hovered='';updateControls();},options);
  svg.addEventListener('pointerover',event=>{hovered=event.target.closest('g[data-network-node]')?.dataset.networkNode||'';},options);
  svg.addEventListener('pointerout',event=>{hovered=event.relatedTarget?.closest?.('g[data-network-node]')?.dataset.networkNode||'';},options);
  svg.addEventListener('focusin',()=>{focusScene=true;updateControls();},options);
  svg.addEventListener('focusout',event=>{focusScene=svg.contains(event.relatedTarget);updateControls();},options);
  for(const event of ['click','change','keydown','pointerup','wheel'])root.addEventListener(event,()=>{clearTimeout(saveTimer);saveTimer=setTimeout(saveLayout,400);},options);
  window.addEventListener('pagehide',saveLayout,options);
  document.addEventListener('visibilitychange',()=>{inertia={yaw:0,pitch:0};if(document.hidden)saveLayout();syncLoop();},options);
  reduced.addEventListener('change',()=>{motion=!reduced.matches;inertia={yaw:0,pitch:0};updateControls();syncLoop();},options);
  const observer=new IntersectionObserver(entries=>{inView=entries[0]?.isIntersecting??false;syncLoop();});observer.observe(svg);
  draw();if(!storage||!scope)find('#network-layout-state').textContent='Vị trí chỉ giữ trong lần xem này; bộ nhớ trình duyệt chưa khả dụng.';
  return ()=>{saveLayout();disposed=true;cancelAnimationFrame(frame);observer.disconnect();controller.abort();if(drag&&svg.hasPointerCapture(drag.id))svg.releasePointerCapture(drag.id);};
}
