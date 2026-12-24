import { describe, expect, it } from 'vitest';
import { buildKnowledgeGraph, filterKnowledgeGraph, renderKnowledgeInspector } from '../src/admin/web/knowledge-network.js';
import { combineKnowledgeGraphs, loadKnowledgeOverview } from '../src/admin/web/knowledge-overview.js';

const source=(key:string,title=key,size=2)=>({group:{key,title},errors:[],graph:buildKnowledgeGraph({
  items:Array.from({length:size},(_,i)=>({id:String(i),title:`Idea ${i}`,domain:'Shared label'})),
  links:[{from_id:'0',to_id:'1',relation:'supports'}]}, {})});

describe('all-group knowledge overview',()=>{
  it('keeps identical IDs and labels from different scopes separate without cross-group inference',()=>{
    const sources=[source('account1:group1'),source('account2:group1')],before=structuredClone(sources);
    const graph=combineKnowledgeGraphs(sources),byId=new Map(graph.nodes.map(n=>[n.id,n]));
    expect(graph.nodes).toHaveLength(6);expect(new Set(graph.nodes.map(n=>n.id)).size).toBe(6);
    expect(graph.edges.every(e=>byId.get(e.from)!.group.key===byId.get(e.to)!.group.key)).toBe(true);
    expect(graph.totals).toEqual({assets:4,links:2,extractions:0});expect(sources).toEqual(before);
  });
  it('samples fairly within caps, retains valid edge endpoints and reports incomplete coverage',()=>{
    const graph=combineKnowledgeGraphs(Array.from({length:20},(_,i)=>source(String(i),`Group ${i}`,100)));
    expect(graph.nodes).toHaveLength(200);expect(graph.edges.length).toBeLessThanOrEqual(500);
    expect(new Set(graph.nodes.map(n=>n.group.key)).size).toBe(20);
    expect(graph.edges.every(e=>graph.nodes.some(n=>n.id===e.from)&&graph.nodes.some(n=>n.id===e.to))).toBe(true);
    expect(graph.truncated).toBe(true);expect(graph.omittedLinks).toBeGreaterThan(0);expect(graph.totals.assets).toBe(2000);
  });
  it('searches source groups and escapes source navigation labels',()=>{
    const graph=combineKnowledgeGraphs([source('g<1>','<Archive>'),source('g2','Other')]);
    const result=filterKnowledgeGraph(graph,'<Archive>');expect(new Set(result.nodes.map(n=>n.group.key))).toEqual(new Set(['g<1>']));
    const html=renderKnowledgeInspector(graph,result.nodes[0].id);
    expect(html).toContain('data-knowledge-group="g&lt;1&gt;"');expect(html).toContain('&lt;Archive&gt;');expect(html).not.toContain('<Archive>');
  });
  it('bounds scoped read concurrency and retains available data when one source fails',async()=>{
    let active=0,peak=0;
    const api=async(route:string,{group}:{group:string})=>{
      active++;peak=Math.max(peak,active);await Promise.resolve();active--;
      if(group==='2'&&route==='extracted')throw Error('archive unavailable');
      return route==='knowledge'?{items:[{id:'1',title:'Saved idea'}]}:{items:[]};
    };
    const groups=Array.from({length:8},(_,i)=>({key:String(i),title:`Group ${i}`}));
    const results=await loadKnowledgeOverview(groups,api);
    expect(peak).toBeLessThanOrEqual(6);expect(results.map(r=>r.group)).toEqual(groups);
    expect(results[2].errors).toEqual(['Archive: archive unavailable']);expect(results[2].graph.totals.assets).toBe(1);
    expect(combineKnowledgeGraphs(results).note).toContain('1 nhóm có nguồn đọc lỗi');
  });
  it('stops scheduling groups after leaving the view and handles an empty catalog',async()=>{
    let current=true,calls=0;
    const groups=Array.from({length:30},(_,i)=>({key:String(i),title:String(i)}));
    const results=await loadKnowledgeOverview(groups,async()=>{calls++;return {};},()=>current,()=>{current=false;});
    expect(results.length).toBeLessThanOrEqual(3);expect(calls).toBeLessThanOrEqual(6);
    expect(await loadKnowledgeOverview([],async()=>{throw Error('unexpected read');})).toEqual([]);
    expect(combineKnowledgeGraphs([])).toMatchObject({nodes:[],edges:[],totals:{assets:0,links:0,extractions:0}});
  });
});
