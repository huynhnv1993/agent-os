import { describe, expect, it } from 'vitest';
import { createKnowledgeSpace, defaultSpaceCamera, projectSpace, moveSpacePoint, stepKnowledgeSpace } from '../src/admin/web/knowledge-space.js';

const fixture=()=>({nodes:Array.from({length:24},(_,i)=>({id:String(i)})),edges:Array.from({length:23},(_,i)=>({from:String(i),to:String(i+1),kind:i%2?'category':'stored'}))});

describe('3D knowledge scene',()=>{
  it('projects perspective depth and reverses camera-plane dragging after rotation, pan and zoom',()=>{
    for(const yaw of [-2,0,1.3])for(const pitch of [-1,.18,1])for(const zoom of [.1,.25,.65,1,3]){
      const camera={...defaultSpaceCamera(),yaw,pitch,zoom,panX:45,panY:-30};
      const point={x:100,y:-70,z:240,vx:1,vy:1,vz:1,pinned:false};
      const before=projectSpace(point,camera);
      moveSpacePoint(point,83,-29,camera);const after=projectSpace(point,camera);
      expect(after.x-before.x).toBeCloseTo(83,8);expect(after.y-before.y).toBeCloseTo(-29,8);
      expect(after.depth).toBeCloseTo(before.depth,8);expect(point).toMatchObject({vx:0,vy:0,vz:0,pinned:true});
    }
    const camera={...defaultSpaceCamera(),yaw:0,pitch:0};
    expect(projectSpace({x:100,y:0,z:-200},camera).scale).toBeGreaterThan(projectSpace({x:100,y:0,z:200},camera).scale);
  });
  it('creates reproducible spatial positions and resets pins without mutating graph evidence',()=>{
    const graph=fixture(),original=structuredClone(graph),points=createKnowledgeSpace(graph);
    const initial=structuredClone(points);
    expect(createKnowledgeSpace({...graph,nodes:[...graph.nodes].reverse()})).toEqual(initial);
    moveSpacePoint(points.get('0'),60,40,defaultSpaceCamera());
    for(let i=0;i<120;i++)stepKnowledgeSpace(points,graph.edges,1/30,i/30);
    expect(points).not.toEqual(initial);expect(createKnowledgeSpace(graph)).toEqual(initial);expect(graph).toEqual(original);
    expect(new Set([...initial.values()].map(p=>Math.round(p.z))).size).toBeGreaterThan(10);
    expect(createKnowledgeSpace({nodes:[],edges:[]}).size).toBe(0);
  });
  it('keeps pinned and inspected nodes stable while neighbors settle naturally',()=>{
    const graph=fixture(),points=createKnowledgeSpace(graph),initial=structuredClone(points);
    moveSpacePoint(points.get('0'),40,30,defaultSpaceCamera());const pinned={...points.get('0')};
    for(let i=0;i<300;i++)stepKnowledgeSpace(points,graph.edges,1/30,i/30,new Set(['1']));
    expect(points.get('0')).toEqual(pinned);expect(points.get('1')).toEqual(initial.get('1'));
    expect([...points].some(([id,p])=>id!=='0'&&id!=='1'&&Math.hypot(p.x-initial.get(id).x,p.y-initial.get(id).y,p.z-initial.get(id).z)>.1)).toBe(true);
  });
  it('remains finite and bounded at the graph cap and clamps resumed time deltas',()=>{
    const graph={nodes:Array.from({length:200},(_,i)=>({id:String(i)})),edges:Array.from({length:500},(_,i)=>({from:String(i%200),to:String((i*17+1)%200),kind:'stored'}))};
    const points=createKnowledgeSpace(graph),normal=structuredClone(points);
    stepKnowledgeSpace(points,graph.edges,3600,10);stepKnowledgeSpace(normal,graph.edges,.05,10);
    expect(points).toEqual(normal);
    for(let i=0;i<120;i++)stepKnowledgeSpace(points,graph.edges,1/30,i/30);
    expect([...points.values()].every(p=>[p.x,p.y,p.z,p.vx,p.vy,p.vz].every(Number.isFinite)&&Math.max(Math.abs(p.x),Math.abs(p.y),Math.abs(p.z))<=460)).toBe(true);
    for(const yaw of [-2,0,2])for(const pitch of [-1,0,1]){
      const camera={...defaultSpaceCamera(),yaw,pitch};
      expect([...points.values()].map(p=>projectSpace(p,camera)).every(p=>p.x>30&&p.x<1090&&p.y>30&&p.y<670)).toBe(true);
    }
    const snapshot=structuredClone(points);for(const dt of [NaN,Infinity,0,-1])stepKnowledgeSpace(points,graph.edges,dt,0);
    expect(points).toEqual(snapshot);
  });
});
