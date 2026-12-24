import { describe, expect, it } from 'vitest';
import { defaultSpaceCamera, createKnowledgeSpace, moveSpacePoint } from '../src/admin/web/knowledge-space.js';
import { restoreKnowledgeSpace, saveKnowledgeSpace } from '../src/admin/web/knowledge-space-state.js';

function memoryStorage(){
  const data=new Map<string,string>();
  return {get length(){return data.size;},key:(i:number)=>[...data.keys()][i]??null,
    getItem:(key:string)=>data.get(key)??null,setItem:(key:string,value:string)=>{data.set(key,value);},removeItem:(key:string)=>{data.delete(key);}};
}
function scene(ids=['a','b']){
  return {space:createKnowledgeSpace({nodes:ids.map(id=>({id})),edges:[]}),flat:new Map(ids.map(id=>[id,{x:500,y:300}])),
    cameras:{'3d':defaultSpaceCamera(),'2d':defaultSpaceCamera()}};
}

describe('browser-local knowledge scene continuity',()=>{
  it('restores a dragged node and camera independently for each account/group',()=>{
    const storage=memoryStorage(),a=scene(),b=scene();
    a.cameras['3d']={yaw:1,pitch:.7,zoom:.1,panX:30,panY:40};
    moveSpacePoint(a.space.get('a'),80,45,a.cameras['3d']);
    a.flat.get('a')!.x=720;
    expect(saveKnowledgeSpace(storage,'account:group-a',a.space,a.flat,a.cameras)).toBe(true);
    b.cameras['3d'].zoom=.25;saveKnowledgeSpace(storage,'account:group-b',b.space,b.flat,b.cameras);
    const restored=scene();expect(restoreKnowledgeSpace(storage,'account:group-a',restored.space,restored.flat,restored.cameras)).toBe(true);
    expect(restored).toEqual(a);
    expect(restoreKnowledgeSpace(storage,'account:group-b',restored.space,restored.flat,restored.cameras)).toBe(true);
    expect(restored).toEqual(b);
  });
  it('merges surviving IDs, seeds new nodes and preserves layout reset across remounts',()=>{
    const storage=memoryStorage(),old=scene();moveSpacePoint(old.space.get('a'),80,45,old.cameras['3d']);
    saveKnowledgeSpace(storage,'group',old.space,old.flat,old.cameras);
    const next=scene(['a','c']),newNode={...next.space.get('c')};
    restoreKnowledgeSpace(storage,'group',next.space,next.flat,next.cameras);
    expect([...next.space.keys()]).toEqual(['a','c']);expect(next.space.get('a')).toEqual(old.space.get('a'));expect(next.space.get('c')).toEqual(newNode);
    const reset=scene(['a','c']);saveKnowledgeSpace(storage,'group',reset.space,reset.flat,reset.cameras);
    restoreKnowledgeSpace(storage,'group',next.space,next.flat,next.cameras);expect(next).toEqual(reset);
  });
  it('ignores corrupt, invalid or blocked storage without corrupting the rendered scene',()=>{
    const storage=memoryStorage(),view=scene(),original=structuredClone(view);
    saveKnowledgeSpace(storage,'group',view.space,view.flat,view.cameras);
    const key=storage.key(0)!;
    for(const raw of ['{broken','null',JSON.stringify({version:1,space:[['a','bad',0,0,true]],flat:[['a',0,null]],cameras:{'3d':{...defaultSpaceCamera(),zoom:10000}}})]){
      storage.setItem(key,raw);restoreKnowledgeSpace(storage,'group',view.space,view.flat,view.cameras);expect(view).toEqual(original);
    }
    const blocked={getItem:()=>{throw Error('blocked');},setItem:()=>{throw Error('quota');}};
    expect(restoreKnowledgeSpace(blocked,'group',view.space,view.flat,view.cameras)).toBe(false);
    expect(saveKnowledgeSpace(blocked,'group',view.space,view.flat,view.cameras)).toBe(false);expect(view).toEqual(original);
  });
  it('bounds retained groups without changing unrelated application storage',()=>{
    const storage=memoryStorage(),view=scene();storage.setItem('other-app','keep');
    for(let i=0;i<55;i++)saveKnowledgeSpace(storage,`group-${i}`,view.space,view.flat,view.cameras,i);
    expect(storage.length).toBe(51);expect(storage.getItem('other-app')).toBe('keep');
    expect(restoreKnowledgeSpace(storage,'group-0',view.space,view.flat,view.cameras)).toBe(false);
    expect(restoreKnowledgeSpace(storage,'group-54',view.space,view.flat,view.cameras)).toBe(true);
  });
});
