const clamp=(n,lo,hi)=>Math.min(hi,Math.max(lo,n));
export const MIN_SPACE_ZOOM=.1;
export const defaultSpaceCamera=()=>({yaw:-.3,pitch:.18,zoom:1,panX:0,panY:0});
const hash=s=>{let n=2166136261;for(const c of s)n=Math.imul(n^c.charCodeAt(0),16777619);return n>>>0;};

export function projectSpace(point,camera) {
  const cy=Math.cos(camera.yaw),sy=Math.sin(camera.yaw),cp=Math.cos(camera.pitch),sp=Math.sin(camera.pitch);
  const x=point.x*cy+point.z*sy,z=-point.x*sy+point.z*cy;
  const y=point.y*cp-z*sp,depth=point.y*sp+z*cp;
  const scale=1100/Math.max(250,1100+depth)*camera.zoom;
  return {x:560+camera.panX+x*scale,y:350+camera.panY+y*scale,depth,scale};
}

/** Move in the screen plane at unchanged camera depth, including rotated/zoomed views. */
export function moveSpacePoint(point,dx,dy,camera) {
  if(![dx,dy].every(Number.isFinite))return;
  const {scale}=projectSpace(point,camera),cx=dx/scale,py=dy/scale;
  const y=py*Math.cos(camera.pitch),z=-py*Math.sin(camera.pitch);
  point.x+=cx*Math.cos(camera.yaw)-z*Math.sin(camera.yaw);
  point.y+=y;
  point.z+=cx*Math.sin(camera.yaw)+z*Math.cos(camera.yaw);
  point.vx=point.vy=point.vz=0;
  point.pinned=true;
}

/** Fixed seeds, bounded relaxation; original graph data and relations are never changed. */
export function createKnowledgeSpace(graph) {
  const nodes=[...graph.nodes].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0),points=new Map();
  nodes.forEach((node,i)=>{
    const y=1-2*(i+.5)/Math.max(1,nodes.length),r=Math.sqrt(Math.max(0,1-y*y)),angle=i*2.3999632297;
    points.set(node.id,{x:Math.cos(angle)*r*330,y:y*240,z:Math.sin(angle)*r*250,
      vx:0,vy:0,vz:0,phase:hash(node.id)/4294967296*Math.PI*2,pinned:false});
  });
  for(let i=0;i<90;i++)stepKnowledgeSpace(points,graph.edges,1/60,0,new Set(),false);
  for(const p of points.values())p.vx=p.vy=p.vz=0;
  return points;
}

export function stepKnowledgeSpace(points,edges,dt,time,held=new Set(),ambient=true) {
  if(!Number.isFinite(dt)||dt<=0)return;
  const step=Math.min(dt,.05)*60,entries=[...points],forces=new Map(entries.map(([id])=>[id,{x:0,y:0,z:0}]));
  for(let i=0;i<entries.length;i++)for(let j=i+1;j<entries.length;j++) {
    const [aid,a]=entries[i],[bid,b]=entries[j],dx=a.x-b.x,dy=a.y-b.y,dz=a.z-b.z;
    const d=Math.max(1,Math.hypot(dx,dy,dz)),force=Math.min(2,3000/(d*d));
    const f=forces.get(aid),g=forces.get(bid);
    const strength=force/d;
    f.x+=dx*strength;f.y+=dy*strength;f.z+=dz*strength;
    g.x-=dx*strength;g.y-=dy*strength;g.z-=dz*strength;
  }
  for(const edge of edges) {
    const a=points.get(edge.from),b=points.get(edge.to);if(!a||!b)continue;
    const dx=b.x-a.x,dy=b.y-a.y,dz=b.z-a.z,d=Math.max(1,Math.hypot(dx,dy,dz));
    const force=(d-(edge.kind==='category'?95:140))*.006,f=forces.get(edge.from),g=forces.get(edge.to);
    const strength=force/d;
    f.x+=dx*strength;f.y+=dy*strength;f.z+=dz*strength;
    g.x-=dx*strength;g.y-=dy*strength;g.z-=dz*strength;
  }
  for(const [id,p]of entries) {
    if(p.pinned||held.has(id)){p.vx=p.vy=p.vz=0;continue;}
    const f=forces.get(id),wave=ambient ? .025 : 0;
    for(const [axis,offset]of [['x',0],['y',1.8],['z',3.6]]) {
      const velocity=`v${axis}`;
      const breeze=Math.sin(time*.55+p.phase+offset)*wave;
      p[velocity]=clamp((p[velocity]+(f[axis]-p[axis]*.0007+breeze)*step)*Math.pow(.87,step),-2.2,2.2);
      p[axis]=clamp(p[axis]+p[velocity]*step,-460,460);
    }
    // Keep the free cloud inside the default camera frame at every orbit angle.
    const radius=Math.hypot(p.x,p.y,p.z);
    if(radius>300){
      const ratio=300/radius;p.x*=ratio;p.y*=ratio;p.z*=ratio;
      const outward=Math.max(0,(p.vx*p.x+p.vy*p.y+p.vz*p.z)/90000);
      p.vx-=outward*p.x;p.vy-=outward*p.y;p.vz-=outward*p.z;
    }
  }
}
