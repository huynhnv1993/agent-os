import { describe, expect, it } from 'vitest';
import { buildKnowledgeGraph, filterKnowledgeGraph, layoutKnowledgeGraph, renderKnowledgeInspector } from '../src/admin/web/knowledge-network.js';
import { renderRagLab } from '../src/admin/web/rag-lab.js';

function fixture() {
  return buildKnowledgeGraph({items:[
    {id:'1',title:'Checkpoint durable',domain:'Storage',core_mechanism:'Persist before advancing'},
    {id:'2',title:'Retry budget',domain:'Storage',core_mechanism:'Bound attempts'},
    {id:'3',title:'Isolated',core_mechanism:'No link saved'},
  ],links:[{from_id:'1',to_id:'2',relation:'supports',rationale:'Keeps retry progress'},
    {from_id:'1',to_id:'missing',relation:'supports'}],counts:{assets:3,links:2}},
  {items:[{runId:'run',topic:'Storage',text:'Archive checkpoint evidence',sources:[{id:1,revision:'rev1',date:'2026-12-15'}],evidence:[{id:1,quote:'source quotation'},{id:2,quote:'unmatched citation'}]}]});
}

describe('scoped knowledge graph composition',()=>{
  it('separates real relations, evidence and category labels without inventing semantic joins',()=>{
    const graph=fixture();
    expect(graph.nodes.map(n=>n.type)).toEqual(['asset','asset','asset','extraction','source','domain','topic']);
    expect(graph.edges.map(e=>[e.kind,e.relation])).toEqual([
      ['stored','supports'],['evidence','Dẫn nguồn'],['category','Thuộc lĩnh vực'],['category','Thuộc lĩnh vực'],['category','Thuộc chủ đề'],
    ]);
    expect(graph.omittedLinks).toBe(1);
    expect(graph.edges.some(e=>e.kind==='stored'&&graph.nodes.find(n=>n.id===e.to)?.type==='extraction')).toBe(false);
    expect(graph.nodes.filter(n=>n.label==='Storage').map(n=>n.type)).toEqual(['extraction','domain','topic']);
  });
  it('deduplicates exact source revisions but keeps distinct revisions separate',()=>{
    const item=(revision:string)=>({runId:'r',topic:'Evidence',sources:[{id:1,revision}],evidence:[{id:1,quote:'quote'}]});
    const graph=buildKnowledgeGraph({}, {items:[item('a'),item('a'),item('b')]});
    expect(graph.nodes.filter(n=>n.type==='source').map(n=>n.data.revision)).toEqual(['a','b']);
    expect(graph.edges.filter(e=>e.kind==='evidence')).toHaveLength(3);
    expect(new Set(graph.nodes.map(n=>n.id)).size).toBe(graph.nodes.length);
  });
  it('filters actual edges and preserves one-hop context for search matches',()=>{
    const graph=fixture();
    const filtered=filterKnowledgeGraph(graph,'checkpoint','stored');
    expect(filtered.nodes.map(n=>n.label)).toEqual(['Checkpoint durable','Retry budget']);
    expect(filtered.edges.map(e=>e.relation)).toEqual(['supports']);
    expect(filtered.matches.size).toBe(1);
    expect(filterKnowledgeGraph(graph,'','relation:supports').edges).toEqual(filtered.edges);
    expect(filterKnowledgeGraph(graph,'no such node').nodes).toEqual([]);
    expect(filterKnowledgeGraph(graph,'isolated').nodes.map(n=>n.label)).toEqual(['Isolated']);
  });
  it('bounds data while retaining closed endpoints and an explicit incomplete state',()=>{
    const items=Array.from({length:110},(_,i)=>({id:i,title:`Asset ${i}`,domain:`Domain ${i}`}));
    const entries=Array.from({length:45},(_,i)=>({runId:String(i),topic:`Topic ${i}`,sources:Array.from({length:4},(_,n)=>({id:i*4+n,revision:'r'})),evidence:Array.from({length:4},(_,n)=>({id:i*4+n,quote:'q'}))}));
    const graph=buildKnowledgeGraph({items,links:Array.from({length:700},(_,i)=>({from_id:i%100,to_id:(i+1)%100,relation:String(i)})),counts:{assets:110,links:700}}, {items:entries});
    expect(graph.truncated).toBe(true);expect(graph.nodes.length).toBeLessThanOrEqual(200);expect(graph.edges.length).toBeLessThanOrEqual(500);
    expect(graph.edges.every(e=>graph.nodes.some(n=>n.id===e.from)&&graph.nodes.some(n=>n.id===e.to))).toBe(true);
    expect(graph.totals).toEqual({assets:110,links:700,extractions:45});
  });
  it('lays out the same evidence deterministically with finite bounded positions, including empty data',()=>{
    const graph=fixture(),points=layoutKnowledgeGraph(graph);
    expect(layoutKnowledgeGraph({...graph,nodes:[...graph.nodes].reverse()})).toEqual(points);
    expect([...points.values()].every(p=>Number.isFinite(p.x)&&Number.isFinite(p.y)&&p.x>=80&&p.x<=1040&&p.y>=55&&p.y<=630)).toBe(true);
    expect(layoutKnowledgeGraph(buildKnowledgeGraph()).size).toBe(0);
  });
  it('escapes node content, source quotes and relation IDs while retaining provenance',()=>{
    const graph=buildKnowledgeGraph({}, {items:[{runId:'<run>',topic:'<img onerror=x>',text:'<script>bad</script>',sources:[{id:9,revision:'<revision>'}],evidence:[{id:9,quote:'<svg onload=bad>'}]}]});
    const html=renderKnowledgeInspector(graph,graph.nodes.find(n=>n.type==='extraction')!.id);
    expect(html).toContain('&lt;script&gt;');expect(html).toContain('&lt;svg onload=bad&gt;');expect(html).toContain('&lt;run&gt;');expect(html).not.toMatch(/<script|<img|<svg/);
    expect(html).toContain('Lưu riêng trong archive');
    const source=renderKnowledgeInspector(graph,graph.nodes.find(n=>n.type==='source')!.id);
    expect(source).toContain('&lt;revision&gt;');expect(source).toContain('Tin #9');
    expect(renderKnowledgeInspector(graph,'missing')).toContain('Chọn một điểm tri thức');
  });
});

describe('RAG laboratory evidence',()=>{
  it('distinguishes indexed archive text from bot embeddings and exposes partial imports',()=>{
    const html=renderRagLab({available:true,mode:'lexical',archiveStats:{sources:150,complete:false},
      hits:[{id:'source',type:'archive_message',label:'Tin #10',text:'Checkpoint',score:.01,sourceRef:'Tin #10 revision abc'}]},'checkpoint');
    expect(html).toContain('150 nguồn văn bản');
    expect(html).toContain('đang nhập theo từng lượt');
    expect(html).toContain('Tin #10 revision abc');
    expect(html).not.toContain('150 embedding');
  });
  it('renders actual trace, numeric scores and skipped model steps without the extraction catalog',()=>{
    const html=renderRagLab({available:true,mode:'lexical',runId:'r',observedAt:'2026-12-15',contextPreview:'<evidence>',
      hits:[{id:'a',type:'knowledge',text:'<script>source</script>',score:.01234}],trace:[
        {id:'rank',status:'done',count:1,durationMs:2,detail:'Ranked'},
        {id:'context',status:'done',count:10,durationMs:1,detail:'Packed'},
        {id:'generation',status:'skipped',count:0,durationMs:0,detail:'Read only'},
        {id:'vector',status:'skipped',count:0,durationMs:0,detail:'No embedder'},
      ]},'checkpoint archive');
    expect(html).toContain('0.0123');expect(html).not.toContain('<progress');expect(html).not.toContain('Chắt lọc từ archive');
    expect(html).toContain('Không chạy');expect(html).toContain('Truy hồi ngữ nghĩa');expect(html).toContain('&lt;evidence&gt;');expect(html).not.toContain('<script>');
  });
  it('does not call an empty/unavailable RAG test successful and surfaces real errors',()=>{
    const empty=renderRagLab({available:false,hits:[],trace:[]});
    expect(empty).toContain('Chưa có nguồn RAG để truy hồi');expect(empty).not.toContain('Đã chạy');
    const failed=renderRagLab({available:true,hits:[],trace:[{id:'rank',status:'error',count:0,durationMs:0,detail:'rank failed'}]},'test query');
    expect(failed).toContain('class="error"');expect(failed).toContain('rank failed');expect(failed).toContain('Không tìm thấy nguồn phù hợp');
  });
});
