import * as T from 'three';
import * as R from './character-rig.js';

// Static contact preview, Y-up metres. No dynamic forces, muscle torque model,
// self-collision or tissue deformation. Forces are normalized to body weight.
export const contactRoles=['left_foot','right_foot','left_hand','right_hand','hip','chest','head','left_elbow','right_elbow','left_knee','right_knee'];
const v=(x,y,z)=>new T.Vector3(x,y,z), up=v(0,1,0), sides=['left','right'];
export const defaults=mode=>mode==='wall'?{left_foot:'floor',right_foot:'floor',left_hand:'wall',right_hand:'wall'}:
  mode==='chair'?{hip:'pad',left_foot:'floor',right_foot:'floor'}:
  ['table','bed'].includes(mode)?{hip:'pad',chest:'pad'}:
  mode==='floor'?{left_foot:'floor',right_foot:'floor'}:{};
// Regional pose retention, NOT a multiplier of actual muscle strength.
export const regionsByJoint={neck:['neck','head'],core:['hip','chest'],
  arms:sides.flatMap(s=>['shoulder','elbow','hand'].map(k=>s+'_'+k)),
  legs:sides.flatMap(s=>['thigh','knee','foot'].map(k=>s+'_'+k))};
export const profiles={
  balanced:{neck:.65,core:.65,arms:.65,legs:.65},
  standing:{neck:.5,core:.8,arms:.25,legs:.85},
  brace:{neck:.35,core:.7,arms:.85,legs:.8},
  squat:{neck:.45,core:.75,arms:.25,legs:.6},
  relaxed:{neck:.15,core:.2,arms:.15,legs:.15}
};
export function settings(mode){return {contacts:defaults(mode),targets:{},friction:.65,depth_m:0,assist:true,engagement:{...profiles.balanced}}}
export function engagement(cfg){return {...profiles.balanced,...cfg.engagement}}
export function postureError(model,original,cfg){
  const e=engagement(cfg),changes={};let cost=0;
  for(const [region,roles] of Object.entries(regionsByJoint)){
    const angles=roles.map(k=>model.rig[k]).filter(i=>Number.isInteger(i)&&original.q[i])
      .map(i=>model.bones[i].quaternion.angleTo(original.q[i]));
    const rms=angles.length?Math.sqrt(angles.reduce((a,x)=>a+x*x,0)/angles.length):0;
    changes[region]=T.MathUtils.radToDeg(rms);
    // Low retention is still regularized; never freely collapse a joint.
    cost+=(.05+e[region]*e[region]*2)*rms*rms;
  }
  return {cost,changes};
}
export function surfaces(s,d){
  const floor={id:'floor',normal:up,origin:v(0,0,0),u:v(1,0,0),w:v(0,0,1),contains:()=>true};
  const list=[floor];
  if(['table','bed','chair'].includes(s.mode)){
    const a=d.aperture_width_m/2,b=d.aperture_length_m/2,h=d.length_m/2-d.head_section_m/2;
    list.push({id:'pad',thickness:d.thickness_m,normal:up,origin:v(0,s.height_m,0),u:v(1,0,0),w:v(0,0,1),
      contains:(x,z)=>Math.abs(x)<=d.width_m/2&&Math.abs(z)<=d.length_m/2&&(!(s.mode==='table'&&a>0&&b>0)||x*x/(a*a)+(z-h)**2/(b*b)>=1)});
  }else if(s.mode==='wall')list.push({id:'wall',normal:v(0,0,-1),origin:v(0,0,s.wall_z_m??.65),u:v(1,0,0),w:up,contains:(x,y)=>Math.abs(x)<=1.2&&y>=0&&y<=2.5});
  return list;
}
export function project(p,s){const d=p.clone().sub(s.origin);return {uv:[d.dot(s.u),d.dot(s.w)],gap:d.dot(s.normal)}}
export function surfacePoint(s,uv){return s.origin.clone().addScaledVector(s.u,uv[0]).addScaledVector(s.w,uv[1])}
export function centerOfMass(model){
  const p=k=>{const b=R.boneFor(model,k);return b?R.pos(b):null};
  const hip=p('hip'),chest=p('chest'),head=p('head');if(!hip||!chest||!head)return null;
  const sum=v(0,0,0);let total=0;
  const add=(a,b,m,t=.5)=>{if(!a||!b)return;sum.addScaledVector(a.clone().lerp(b,t),m);total+=m};
  add(hip,chest,.48,.52);add(head,head,.08);
  for(const s of sides){const get=k=>p(s+'_'+k);
    if(['shoulder','elbow','hand','thigh','knee','foot'].some(k=>!get(k)))return null;
    add(get('shoulder'),get('elbow'),.027,.44);add(get('elbow'),get('hand'),.016,.43);add(get('hand'),get('hand'),.006);
    add(get('thigh'),get('knee'),.10,.43);add(get('knee'),get('foot'),.046,.43);add(get('foot'),get('foot'),.014);
  }
  return total>.95?sum.divideScalar(total):null;
}
const cross=(o,a,b)=>(a[0]-o[0])*(b[1]-o[1])-(a[1]-o[1])*(b[0]-o[0]);
export function hull(points){
  const ps=points.map(p=>p.slice()).sort((a,b)=>a[0]-b[0]||a[1]-b[1]);
  const unique=ps.filter((p,i)=>!i||Math.hypot(p[0]-ps[i-1][0],p[1]-ps[i-1][1])>1e-7);
  if(unique.length<3)return unique;
  const half=arr=>{const h=[];for(const p of arr){while(h.length>=2&&cross(h.at(-2),h.at(-1),p)<=0)h.pop();h.push(p)}return h};
  return [...half(unique).slice(0,-1),...half(unique.slice().reverse()).slice(0,-1)];
}
export function supportMargin(com,poly){
  if(!com||poly.length<3)return null;let m=Infinity;
  for(let i=0;i<poly.length;i++){const a=poly[i],b=poly[(i+1)%poly.length];m=Math.min(m,cross(a,b,[com.x,com.z])/Math.hypot(b[0]-a[0],b[1]-a[1]))}
  return m;
}
// Wrench feasibility with 8-ray inscribed Coulomb cones, unilateral forces.
// NNLS coordinate descent. Residuals (force/BW, torque/(BW*0.5m)) are
// diagnostic, not a proof of infeasibility for an unconverged optimization.
export function equilibrium(com,patches,mu=.65){
  if(!com||!patches.length)return {feasible:false,force:1,moment:0,loads:[],forces:[]};
  const cols=[],owners=[],scale=.5;
  for(let i=0;i<patches.length;i++){
    const p=patches[i],n=p.normal,axis=Math.abs(n.y)>.5?v(1,0,0):up,other=n.clone().cross(axis).normalize();
    for(let j=0;j<8;j++){
      const a=j*Math.PI/4,f=n.clone().addScaledVector(axis,mu*Math.cos(a)).addScaledVector(other,mu*Math.sin(a));
      const m=p.point.clone().sub(com).cross(f).divideScalar(scale);
      cols.push([...f.toArray(),...m.toArray()]);owners.push(i);
    }
  }
  const x=new Float64Array(cols.length),r=[0,-1,0,0,0,0],norms=cols.map(c=>c.reduce((s,z)=>s+z*z,0));
  for(let it=0;it<600;it++){
    let change=0;
    for(let j=0;j<cols.length;j++){const c=cols[j];let dot=0;for(let k=0;k<6;k++)dot+=c[k]*r[k];
      const next=Math.max(0,x[j]-dot/norms[j]),delta=next-x[j];if(!delta)continue;
      x[j]=next;change=Math.max(change,Math.abs(delta));for(let k=0;k<6;k++)r[k]+=delta*c[k];
    }
    if(change<1e-8)break;
  }
  const force=Math.hypot(...r.slice(0,3)),moment=Math.hypot(...r.slice(3))*scale,loads=patches.map(()=>0);
  const forces=patches.map(()=>v(0,0,0));
  x.forEach((a,i)=>{loads[owners[i]]+=a;forces[owners[i]].addScaledVector(v(...cols[i].slice(0,3)),a)});
  return {feasible:force<.015&&moment<.008,force,moment,loads,forces};
}
// Approximate net external moment on distal limb segments about mapped
// joints, normalized by body weight. Not joint strength or individual muscle
// force. Contact force distribution is one feasible solution, not unique.
export function jointEffort(model,patches,forces){
  const out={};
  if(!centerOfMass(model)||patches.length!==forces.length)return out;
  const p=k=>R.pos(R.boneFor(model,k));
  const gravity=(a,b,m,t)=>({point:a.clone().lerp(b,t),force:v(0,-m,0)});
  for(const side of sides){
    const k=part=>side+'_'+part;
    for(const [prox,mid,end,a,b,c] of [
      ['shoulder','elbow','hand',.027,.016,.006],['thigh','knee','foot',.10,.046,.014]
    ]){
      const A=p(k(prox)),B=p(k(mid)),C=p(k(end));
      const distal=[gravity(B,C,b,.43),gravity(C,C,c,0)];
      const proximal=[gravity(A,B,a,.44),...distal];
      for(const [joint,J,parts,roles] of [[prox,A,proximal,[mid,end]],[mid,B,distal,[end,mid]]]){
        const m=v(0,0,0);
        for(const f of parts)m.add(f.point.clone().sub(J).cross(f.force));
        patches.forEach((patch,i)=>{if(roles.includes(patch.role?.replace(side+'_',''))&&patch.role.startsWith(side+'_'))
          m.add(patch.point.clone().sub(J).cross(forces[i]))});
        out[k(joint)]=m.length();
      }
    }
  }
  // Head/neck and spine moments cannot be estimated accurately from our
  // coarse torso segment and mixed tabletop contact; intentionally omitted.
  return out;
}
function segments(model){
  const p=k=>{const b=R.boneFor(model,k);return b&&R.pos(b)};
  const list=[];
  for(const role of contactRoles){
    const a=p(role);if(!a)continue;
    // End effectors use a size-proportional vicinity around the joint; torso
    // regions use their own landmarks. Overlap assigned to nearest landmark.
    const peer=role.endsWith('foot')?p(role.replace('foot','knee')):role.endsWith('hand')?p(role.replace('hand','elbow')):null;
    const limb=peer?a.distanceTo(peer):0;
    const radius=role.endsWith('foot')?Math.max(.13,limb*.72):role.endsWith('hand')?Math.max(.10,limb*.75):
      role==='hip'||role==='chest'?.24:role==='head'?.18:.15;
    list.push({role,a,radius});
  }
  return list;
}
export function collect(model,planes,intentions,tol=.02){
  model.group.updateMatrixWorld(true);
  const regions=segments(model),byRole={},penetrations={},points=[],p=v(0,0,0);
  for(const s of planes)penetrations[s.id]=0;
  for(const [role,id] of Object.entries(intentions)){const s=planes.find(s=>s.id===id);if(s)byRole[role]={s,nearest:null,gap:Infinity,hits:[]}}
  for(const mesh of model.skins){
    // Full evaluated skin check; no mesh proxy or skeleton points counted as contact.
    for(let i=0;i<mesh.geometry.attributes.position.count;i++){
      mesh.getVertexPosition(i,p);p.applyMatrix4(mesh.matrixWorld);
      for(const s of planes){const {uv,gap}=project(p,s);if(s.contains(...uv)&&(s.id!=='pad'||gap>=-s.thickness))penetrations[s.id]=Math.max(penetrations[s.id],-gap)}
      let best=null,min=Infinity;
      for(const a of regions){const dist=p.distanceToSquared(a.a);if(dist<a.radius*a.radius&&dist<min){min=dist;best=a.role}}
      const entry=byRole[best];if(!entry)continue;
      const {uv,gap}=project(p,entry.s);if(!entry.s.contains(...uv))continue;
      if(gap<entry.gap){entry.gap=gap;entry.nearest=uv}
      if(Math.abs(gap)<=tol)entry.hits.push(uv);
    }
  }
  for(const [role,e] of Object.entries(byRole)){
    let ps=hull(e.hits);
    // Keep extreme actual sample locations, not invented corners.
    if(ps.length>12)ps=Array.from({length:12},(_,i)=>ps[Math.floor(i*ps.length/12)]);
    for(const uv of ps)points.push({role,surface:e.s.id,uv,point:surfacePoint(e.s,uv),normal:e.s.normal});
    e.count=e.hits.length;delete e.hits;
  }
  return {byRole,points,penetrations};
}
export function assess(model,support,d,cfg){
  const planes=surfaces(support,d),scan=collect(model,planes,cfg.contacts),com=centerOfMass(model);
  const poly=hull(scan.points.filter(p=>p.normal.y>.9).map(p=>[p.point.x,p.point.z]));
  const margin=supportMargin(com,poly),eq=equilibrium(com,scan.points,cfg.friction);
  const missing=Object.keys(cfg.contacts).filter(k=>!scan.byRole[k]?.count);
  const penetration=Math.max(0,...Object.values(scan.penetrations));
  const targetDrift=Object.entries(cfg.targets??{}).reduce((max,[role,target])=>{
    const e=scan.byRole[role];if(!e||e.s.id!==target.surface)return max;
    const pts=scan.points.filter(p=>p.role===role);
    if(!pts.length)return max;
    // A target may sit inside a contact patch: compare to its hull, not only extreme vertices.
    const h=hull(pts.map(p=>p.uv)),uv=target.uv;
    if(h.length>=3&&h.every((p,i)=>cross(p,h[(i+1)%h.length],uv)>=-1e-7))return max;
    let dist=Infinity;
    for(let i=0;i<h.length;i++){const a=h[i],b=h[(i+1)%h.length],dx=b[0]-a[0],dy=b[1]-a[1],den=dx*dx+dy*dy;
      const t=den?Math.max(0,Math.min(1,((uv[0]-a[0])*dx+(uv[1]-a[1])*dy)/den)):0;
      dist=Math.min(dist,Math.hypot(uv[0]-a[0]-t*dx,uv[1]-a[1]-t*dy));
    }
    return Math.max(max,dist);
  },0);
  const normalLoads={};
  scan.points.forEach((p,i)=>normalLoads[p.role]=(normalLoads[p.role]??0)+(eq.loads[i]??0));
  const complete=!!com&&Object.keys(cfg.contacts).length>0&&!missing.length&&penetration<=.012&&targetDrift<=.035;
  return {...scan,com,poly,margin,eq,normalLoads,missing,penetration,targetDrift,effort:eq.feasible?jointEffort(model,scan.points,eq.forces):{},ok:complete&&eq.feasible};
}
export function capture(model,support,d,cfg){
  const scan=collect(model,surfaces(support,d),cfg.contacts);
  const targets={};for(const [role,e] of Object.entries(scan.byRole))if(e.nearest)targets[role]={surface:e.s.id,uv:e.nearest};
  return targets;
}
function save(model){return {p:model.group.position.clone(),q:model.bones.map(b=>b.quaternion.clone())}}
function restore(model,s){model.group.position.copy(s.p);model.bones.forEach((b,i)=>b.quaternion.copy(s.q[i]));model.group.updateMatrixWorld(true)}
function move(model,delta,limbs,lean=0){
  model.group.position.add(delta);model.group.updateMatrixWorld(true);
  if(lean){
    const f=R.bodyFrame(model),chest=R.boneFor(model,'chest'),head=R.boneFor(model,'head');
    if(!f||!chest||!head)return false;
    const q=new T.Quaternion().setFromAxisAngle(f.x,T.MathUtils.degToRad(lean));
    const h=head.getWorldQuaternion(new T.Quaternion());
    R.rotateWorld(chest,q);
    // Hold head orientation as much as requested; chest correction need not
    // induce equal neck rotation. Never rotate the global body frame here.
    const local=head.parent.getWorldQuaternion(new T.Quaternion()).invert().multiply(h);
    head.quaternion.slerp(local,limbs.headRetention??.65);head.updateWorldMatrix(false,true);
  }
  for(const x of limbs){
    if(!R.solveLimb(x.chain,x.target,x.pole,5))return false;
    const end=x.chain[2],parent=end.parent.getWorldQuaternion(new T.Quaternion());
    end.quaternion.copy(parent.invert().multiply(x.orientation));end.updateWorldMatrix(false,true);
    if(R.pos(end).distanceTo(x.target)>.012)return false;
  }
  return true;
}
// Small corrective translation search with limb IK and exact final skin checks.
// It does not invent contacts or silently commit failure. The caller may inspect
// a candidate and reject it; on failure restore the original pose.
export function solve(model,support,d,cfg){
  if(!centerOfMass(model))throw Error('Map hips, chest, head and both complete limb chains before solving.');
  if(!Object.keys(cfg.contacts).length)throw Error('Select intended support contacts.');
  const original=save(model),planes=surfaces(support,d);
  let best=null,initial=assess(model,support,d,cfg);
  const rank=r=>r.missing.length*2+Math.max(0,r.penetration-.012)*20+r.eq.force*2+r.eq.moment*5+r.targetDrift*5;
  const scan=initial.byRole,limbs=[],targets=cfg.targets??{},hold=engagement(cfg);
  limbs.headRetention=hold.neck;
  for(const [role,e] of Object.entries(scan)){
    const chain=R.chainFor(model,role);if(!chain||!e.nearest)continue;
    const saved=targets[role],uv=saved?.surface===e.s.id?saved.uv:e.nearest;
    if(!e.s.contains(...uv))continue;
    const current=surfacePoint(e.s,e.nearest).addScaledVector(e.s.normal,e.gap);
    const target=surfacePoint(e.s,uv).add(R.pos(chain[2]).sub(current));
    limbs.push({chain,target,pole:R.pos(chain[1]),orientation:chain[2].getWorldQuaternion(new T.Quaternion())});
  }
  // First align the lowest relevant body sample; table/seat support may be
  // on torso while extremities use IK. Do not lower through a surface.
  const pad=planes.find(p=>p.id==='pad');
  const gaps=Object.values(scan).filter(e=>e.s.id===(pad?'pad':'floor')&&Number.isFinite(e.gap)).map(e=>e.gap);
  let dy=gaps.length?-Math.min(...gaps):0;
  dy+=cfg.depth_m||0;
  const shifts=[v(0,dy,0)];
  if(cfg.assist){
    const pts=initial.poly.length?initial.poly:hull(Object.values(scan).filter(e=>e.s.normal.y>.9&&e.nearest).map(e=>e.nearest));
    if(initial.com&&pts.length){const center=pts.reduce((a,p)=>a.add(v(p[0],0,p[1])),v(0,0,0)).divideScalar(pts.length);
      const delta=center.sub(initial.com);delta.y=0;delta.clampLength(0,.12);
      for(const f of [.5,1])shifts.push(v(delta.x*f,dy,delta.z*f));
    }
    // Limited search, not a universal full-body optimizer.
    for(const z of [-.06,.06])shifts.push(v(0,dy,z));
  }
  // An already valid pose with no requested height change needs no adjustment.
  // Users explicitly request a deeper/higher stance using the height control.
  if(initial.ok&&Math.abs(cfg.depth_m||0)<1e-8)
    return {...initial,applied:true,delta:v(0,0,0),changes:postureError(model,original,cfg).changes,candidates:0};
  const candidates=shifts.map(delta=>({delta,lean:0}));
  // For upright or seated posture allow small upper-body adjustments; in a
  // lying pose keep chest/head orientation and let the surface guide placement.
  const frame=R.bodyFrame(model);
  if(cfg.assist&&frame&&Math.abs(frame.y.y)>.60){
    const angle=3+9*(1-hold.core);
    for(const delta of shifts.slice(0,3))for(const sign of [-1,1])candidates.push({delta,lean:angle*sign});
  }
  let tested=0;
  try{
    for(const {delta,lean} of candidates){
      restore(model,original);
      if(!move(model,delta,limbs,lean))continue;
      tested++;
      const r=assess(model,support,d,cfg),posture=postureError(model,original,cfg);
      // Rank feasible candidates by regional retention and movement. Normalized
      // external effort estimates are secondary; not an activation constraint.
      const effort=Object.values(r.effort).reduce((a,x)=>a+x*x,0);
      const score=r.ok?posture.cost+delta.clone().setY(0).lengthSq()*2+.15*effort:rank(r);
      if(!best||Number(r.ok)>Number(best.result.ok)||r.ok===best.result.ok&&score<best.score)
        best={result:r,pose:save(model),score,changes:posture.changes};
    }
    if(best?.result.ok){restore(model,best.pose);return {...best.result,applied:true,delta:model.group.position.clone().sub(original.p),changes:best.changes,candidates:tested}}
    restore(model,original);
    return {...(best?.result??initial),applied:false,initial,delta:v(0,0,0),candidates:tested};
  }catch(e){restore(model,original);throw e}
}
