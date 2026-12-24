import { MIN_SPACE_ZOOM } from './knowledge-space.js';

const prefix='cucsuc.knowledge-space.v1:';
const bounded=(value,limit)=>typeof value==='number'&&Number.isFinite(value)&&Math.abs(value)<=limit;
const validCamera=c=>c&&bounded(c.yaw,Math.PI)&&bounded(c.pitch,1.2)&&bounded(c.zoom,3)&&c.zoom>=MIN_SPACE_ZOOM&&bounded(c.panX,900)&&bounded(c.panY,600);

/** Merge only current graph IDs. Missing, stale or unavailable browser storage is harmless. */
export function restoreKnowledgeSpace(storage,scope,space,flat,cameras) {
  if(!storage||!scope)return false;
  try {
    const raw=storage.getItem(prefix+scope);if(!raw||raw.length>150000)return false;
    const saved=JSON.parse(raw);if(saved.version!==1||!Array.isArray(saved.space)||!Array.isArray(saved.flat))return false;
    for(const row of saved.space.slice(0,200)){
      if(!Array.isArray(row)||row.length!==5)continue;
      const [id,x,y,z,pinned]=row;
      if(space.has(id)&&[x,y,z].every(v=>bounded(v,10000))&&typeof pinned==='boolean')Object.assign(space.get(id),{x,y,z,pinned,vx:0,vy:0,vz:0});
    }
    for(const row of saved.flat.slice(0,200)){
      if(!Array.isArray(row)||row.length!==3)continue;
      const [id,x,y]=row;
      if(flat.has(id)&&bounded(x,1120)&&bounded(y,700))Object.assign(flat.get(id),{x,y});
    }
    for(const mode of ['3d','2d'])if(validCamera(saved.cameras?.[mode])){
      const {yaw,pitch,zoom,panX,panY}=saved.cameras[mode];Object.assign(cameras[mode],{yaw,pitch,zoom,panX,panY});
    }
    return true;
  } catch {return false;}
}

/** Save view geometry only; mode/motion intentionally reopen as 3D/automatic. */
export function saveKnowledgeSpace(storage,scope,space,flat,cameras,now=Date.now()) {
  if(!storage||!scope)return false;
  try {
    const views=Object.fromEntries(Object.entries(cameras).map(([mode,c])=>[mode,{...c,yaw:Math.abs(c.yaw)<=Math.PI?c.yaw:Math.atan2(Math.sin(c.yaw),Math.cos(c.yaw))}]));
    const saved={version:1,at:now,cameras:views,
      space:[...space].slice(0,200).map(([id,p])=>[id,p.x,p.y,p.z,p.pinned]),
      flat:[...flat].slice(0,200).map(([id,p])=>[id,p.x,p.y])};
    storage.setItem(prefix+scope,JSON.stringify(saved));
    // Bound storage growth without touching any other application keys.
    const entries=[];
    for(let i=0;i<storage.length;i++){
      const key=storage.key(i);if(!key?.startsWith(prefix)||key===prefix+scope)continue;
      let at=0;try {at=Number(JSON.parse(storage.getItem(key)).at)||0;}catch { /* Invalid older view is evictable. */ }
      entries.push({key,at});
    }
    entries.sort((a,b)=>b.at-a.at);
    for(const entry of entries.slice(49))storage.removeItem(entry.key);
    return true;
  } catch {return false;}
}
