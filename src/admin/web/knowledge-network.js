const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const labels = {asset:'Tài sản tri thức',extraction:'Chắt lọc archive',source:'Tin nguồn',domain:'Lĩnh vực',topic:'Chủ đề'};
export const kinds = {stored:'Quan hệ đã lưu',evidence:'Trích dẫn nguồn',category:'Phân nhóm theo nhãn'};
const norm = value => String(value ?? '').normalize('NFC').trim().toLocaleLowerCase('vi');
const key = (...parts) => JSON.stringify(parts.map(String));

/** Only compose links present in the scoped API response; never infer semantic links. */
export function buildKnowledgeGraph(knowledge = {}, extracted = {}) {
  const nodes = [], edges = [], byId = new Map(), edgeIds = new Set();
  let truncated = false, omittedLinks = 0;
  const addNode = node => {
    if(byId.has(node.id))return byId.get(node.id);
    if(nodes.length >= 200){truncated=true;return null;}
    nodes.push(node);byId.set(node.id,node);return node;
  };
  const addEdge = edge => {
    if(!byId.has(edge.from)||!byId.has(edge.to)){omittedLinks++;return;}
    const id=key(edge.kind,edge.from,edge.to,edge.relation);
    if(edgeIds.has(id))return;
    if(edges.length>=500){truncated=true;return;}
    edgeIds.add(id);edges.push({...edge,id});
  };
  const assets=(knowledge.items||[]).slice(0,100), entries=(extracted.items||[]).slice(0,40);
  if((knowledge.items?.length||0)>assets.length||(extracted.items?.length||0)>entries.length)truncated=true;
  for(const item of assets)addNode({id:key('asset',item.id),type:'asset',label:item.title||String(item.id),text:item.core_mechanism||'',data:item});
  for(const link of (knowledge.links||[]).slice(0,500))addEdge({from:key('asset',link.from_id),to:key('asset',link.to_id),kind:'stored',relation:link.relation||'Liên quan',rationale:link.rationale||''});
  if((knowledge.links?.length||0)>500)truncated=true;
  entries.forEach((item,index)=>addNode({id:key('extraction',item.runId,index),type:'extraction',label:item.topic||'Chắt lọc',text:item.text||'',data:item}));
  // Evidence always needs the validated source revision as well as a matching citation.
  entries.forEach((item,index)=>{
    for(const evidence of item.evidence||[]){
      const source=(item.sources||[]).find(s=>String(s.id)===String(evidence.id)&&s.revision);
      if(!source)continue;
      const id=key('source',source.id,source.revision);
      const node=addNode({id,type:'source',label:`Tin #${source.id}`,text:'Trích đoạn được dẫn trong bản chắt lọc; không phải toàn văn tin nhắn.',data:source});
      if(node)addEdge({from:id,to:key('extraction',item.runId,index),kind:'evidence',relation:'Dẫn nguồn',rationale:evidence.quote||''});
    }
  });
  for(const node of [...nodes]){
    const type=node.type==='asset'?'domain':node.type==='extraction'?'topic':null;
    const label=type==='domain'?node.data.domain:type==='topic'?node.data.topic:null;
    if(!type||!norm(label))continue;
    const id=key(type,norm(label));
    if(addNode({id,type,label:String(label).trim(),text:'Nhãn phân loại có trong dữ liệu. Chung nhãn không chứng minh có quan hệ ngữ nghĩa.',data:{}}))
      addEdge({from:id,to:node.id,kind:'category',relation:type==='domain'?'Thuộc lĩnh vực':'Thuộc chủ đề',rationale:'Phân nhóm theo nhãn đã lưu, không phải liên kết suy luận.'});
  }
  return {nodes,edges,omittedLinks,truncated:truncated||Boolean(knowledge.limited)||Boolean(extracted.limited),
    totals:{assets:knowledge.counts?.assets??assets.length,links:knowledge.counts?.links??(knowledge.links?.length||0),extractions:extracted.items?.length||0},note:extracted.note||''};
}

export function filterKnowledgeGraph(graph, query = '', kind = 'all') {
  const edges=graph.edges.filter(edge=>kind==='all'||edge.kind===kind||`relation:${edge.relation}`===kind);
  const eligible=kind==='all'?new Set(graph.nodes.map(n=>n.id)):new Set(edges.flatMap(e=>[e.from,e.to]));
  const term=norm(query), matches=new Set(graph.nodes.filter(n=>eligible.has(n.id)&&(!term||norm(`${n.label} ${n.text} ${n.group?.title||''}`).includes(term))).map(n=>n.id));
  const visible=new Set(matches);
  if(term)for(const edge of edges)if(matches.has(edge.from)||matches.has(edge.to)){visible.add(edge.from);visible.add(edge.to);}
  return {nodes:graph.nodes.filter(n=>visible.has(n.id)),edges:edges.filter(e=>visible.has(e.from)&&visible.has(e.to)),matches};
}

/** Fixed iteration count, stable seeds, no background animation or network request. */
export function layoutKnowledgeGraph(graph) {
  const sorted=[...graph.nodes].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
  const points=new Map(sorted.map((node,i)=>{
    const angle=i*2.3999632297,radius=45+Math.sqrt(i/Math.max(1,sorted.length))*280;
    return [node.id,{x:560+Math.cos(angle)*radius*1.45,y:350+Math.sin(angle)*radius}];
  }));
  for(let pass=0;pass<100;pass++){
    const forces=new Map(sorted.map(n=>[n.id,{x:0,y:0}]));
    for(let i=0;i<sorted.length;i++)for(let j=i+1;j<sorted.length;j++){
      const a=points.get(sorted[i].id),b=points.get(sorted[j].id),dx=a.x-b.x,dy=a.y-b.y;
      const d=Math.max(1,Math.hypot(dx,dy)),strength=Math.min(18,4200/(d*d));
      const f=forces.get(sorted[i].id),g=forces.get(sorted[j].id);
      f.x+=dx/d*strength;f.y+=dy/d*strength;g.x-=dx/d*strength;g.y-=dy/d*strength;
    }
    for(const edge of graph.edges){
      const a=points.get(edge.from),b=points.get(edge.to);if(!a||!b)continue;
      const dx=b.x-a.x,dy=b.y-a.y,d=Math.max(1,Math.hypot(dx,dy));
      const strength=(d-(edge.kind==='category'?115:150))*.012;
      const f=forces.get(edge.from),g=forces.get(edge.to);
      f.x+=dx/d*strength;f.y+=dy/d*strength;g.x-=dx/d*strength;g.y-=dy/d*strength;
    }
    for(const node of sorted){
      const p=points.get(node.id),f=forces.get(node.id),cool=1-pass/130;
      p.x=Math.min(1040,Math.max(80,p.x+(f.x+(560-p.x)*.002)*cool));
      p.y=Math.min(630,Math.max(55,p.y+(f.y+(350-p.y)*.002)*cool));
    }
  }
  return points;
}

export function renderKnowledgeInspector(graph, id) {
  const node=graph.nodes.find(n=>n.id===id);
  if(!node)return '<div class="network-placeholder"><span aria-hidden="true">◎</span><h3>Chọn một điểm tri thức</h3><p>Khám phá nội dung, các mối quan hệ và bằng chứng của từng nút.</p></div>';
  const item=node.data,relations=graph.edges.filter(e=>e.from===id||e.to===id);
  const metadata=node.type==='asset'?`<dl><dt>Loại / vòng đời</dt><dd>${esc(item.asset_type)} / ${esc(item.lifecycle)}</dd><dt>Phiên bản</dt><dd>${esc(item.version)}</dd><dt>Sử dụng đã ghi nhận</dt><dd>${Number(item.retrieved_count)||0} truy hồi · ${Number(item.applied_count)||0} áp dụng · ${Number(item.helped_count)||0} hữu ích</dd></dl>`:
    node.type==='source'?`<dl><dt>Ngày nguồn</dt><dd>${esc(item.date)}</dd><dt>Phiên bản nguồn</dt><dd><code>${esc(item.revision)}</code></dd></dl>`:
    node.type==='extraction'?`<p class="note">Lượt chắt lọc: ${esc(item.runId)}<br>${esc(item.at)}<br>Lưu riêng trong archive; chưa tự nhập vào RAG bot.</p>`:'';
  const scope=node.group?`<p class="network-source-group">Nhóm nguồn: <strong>${esc(node.group.title)}</strong></p><button class="btn" data-knowledge-group="${esc(node.group.key)}">Mở riêng nhóm này ↗</button>`:'';
  return `<span class="network-type ${node.type}">${labels[node.type]}</span><h3>${esc(node.label)}</h3>${scope}<p class="network-content">${esc(node.text)}</p>${metadata}<h4>${relations.length} liên kết trong tập đang tải</h4>${relations.length?relations.map(e=>{
    const other=graph.nodes.find(n=>n.id===(e.from===id?e.to:e.from));
    return `<article class="network-relation ${e.kind}"><small>${kinds[e.kind]} · ${e.from===id?'Đi tới':'Đến từ'}</small><button class="btn btn-ghost" data-network-node="${esc(other.id)}">${esc(other.label)}</button><strong>${esc(e.relation)}</strong><p>${esc(e.rationale||'Chưa lưu diễn giải cho quan hệ này.')}</p></article>`;
  }).join(''):'<p class="note">Chưa có liên kết trong dữ liệu đang tải. Không tự nối theo suy đoán.</p>'}`;
}
