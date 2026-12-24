import { buildKnowledgeGraph } from './knowledge-network.js';

/** At most six scoped reads in flight. Navigating away stops scheduling more groups. */
export async function loadKnowledgeOverview(groups,api,isCurrent=()=>true,onProgress=()=>{}) {
  const results=new Array(groups.length);let cursor=0,done=0;
  async function worker(){
    while(cursor<groups.length&&isCurrent()){
      const index=cursor++,group=groups[index];
      const parts=await Promise.allSettled([api('knowledge',{group:group.key}),api('extracted',{group:group.key})]);
      results[index]={group,graph:buildKnowledgeGraph(parts[0].status==='fulfilled'?parts[0].value:{},parts[1].status==='fulfilled'?parts[1].value:{}),
        errors:parts.flatMap((part,i)=>part.status==='rejected'?[`${i===0?'Kho tri thức':'Archive'}: ${part.reason?.message||'Không đọc được dữ liệu'}`]:[])};
      done++;if(isCurrent())onProgress(done,groups.length);
    }
  }
  await Promise.all(Array.from({length:Math.min(3,groups.length)},worker));
  return results.filter(Boolean);
}

/** Disjoint scoped graphs, sampled fairly. Equal labels never create cross-group edges. */
export function combineKnowledgeGraphs(results) {
  const nodes=[],edges=[],ids=new Set(),totals={assets:0,links:0,extractions:0};
  const scoped=results.map(({group,graph,errors})=>{
    for(const type of Object.keys(totals))totals[type]+=graph.totals[type]||0;
    const byId=new Map(graph.nodes.map(n=>[n.id,n])),order=[],seen=new Set();
    const add=id=>{if(!seen.has(id)&&byId.has(id)){seen.add(id);order.push(byId.get(id));}};
    for(const node of graph.nodes){add(node.id);for(const edge of graph.edges)if(edge.from===node.id||edge.to===node.id)add(edge.from===node.id?edge.to:edge.from);}
    const id=value=>JSON.stringify([group.key,value]);
    return {group,graph,errors,id,nodes:order.map(node=>({...node,id:id(node.id),group:{key:group.key,title:group.title}}))};
  });
  for(let row=0;nodes.length<200;row++){
    let added=false;
    for(const entry of scoped){const node=entry.nodes[row];if(node&&nodes.length<200){nodes.push(node);ids.add(node.id);added=true;}}
    if(!added)break;
  }
  let omittedLinks=0;
  for(const entry of scoped){
    omittedLinks+=entry.graph.omittedLinks;
    for(const edge of entry.graph.edges){
      const from=entry.id(edge.from),to=entry.id(edge.to);
      if(!ids.has(from)||!ids.has(to)||edges.length>=500){omittedLinks++;continue;}
      edges.push({...edge,id:entry.id(edge.id),from,to});
    }
  }
  const partial=results.filter(r=>r.errors.length).length,totalCandidates=scoped.reduce((n,s)=>n+s.nodes.length,0);
  return {nodes,edges,totals,omittedLinks,allGroups:true,
    truncated:totalCandidates>nodes.length||omittedLinks>0||partial>0||results.some(r=>r.graph.truncated),
    note:`Đã đọc ${results.length} nhóm/phạm vi${partial?`; ${partial} nhóm có nguồn đọc lỗi`:''}. Lấy mẫu luân phiên giữa các nhóm, tối đa 200 nút / 500 cạnh. Tổng số tính theo từng phạm vi nguồn. Tìm kiếm chỉ xét phần mạng đang tải; mở từng nhóm để xem sâu hơn. Không tự nối quan hệ giữa các nhóm.`};
}
