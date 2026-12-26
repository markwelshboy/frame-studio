import * as T from 'three';

// Semantic rig adapter. Use verified rig-specific topology before name aliases.
const sides=['left','right'];
const aliases={hip:['hips','pelvis','root'],chest:['chest','spine3','spine03','upperchest','spine2','spine02','thorax'],head:['head'],neck:['neck','neck1'],shoulder:['upperarm','upperarm1','shoulder','humerus'],elbow:['forearm','lowerarm','elbow','radius'],hand:['hand','wrist'],thigh:['thigh','upperleg','upleg','hip','femur'],knee:['calf','lowerleg','leg','knee','shin','tibia'],foot:['foot','ankle']};
export const roles=['hip','chest','neck','head',...sides.flatMap(s=>['shoulder','elbow','hand','thigh','knee','foot'].map(k=>s+'_'+k))];
export const label=k=>k.replaceAll('_',' ').replace(/^./,s=>s.toUpperCase());
function clean(n){return n.toLowerCase().replace(/^mixamorig[:_]?/,'').replace(/(?:[_ .-]joint|[_ .-]bone)$/,'').replace(/[^a-z0-9]/g,'')}
// Meta SAM3D Body MHR joint order (body_world prepended).
// https://github.com/facebookresearch/sam-3d-body/issues/34
// ComfyUI glb_skeletal.py exports the actual rig joint index as bone_NNN;
// skel_joint_parents is the anatomical hierarchy (glb_shared.py).
const MHR={
  hip:[1,'root'],chest:[37,'c_spine3'],neck:[109,'c_neck'],head:[112,'c_head'],
  left_shoulder:[74,'l_uparm'],left_elbow:[75,'l_lowarm'],left_hand:[77,'l_wrist'],
  left_thigh:[2,'l_upleg'],left_knee:[3,'l_lowleg'],left_foot:[4,'l_foot'],
  right_shoulder:[39,'r_uparm'],right_elbow:[40,'r_lowarm'],right_hand:[42,'r_wrist'],
  right_thigh:[18,'r_upleg'],right_knee:[19,'r_lowleg'],right_foot:[20,'r_foot']
};
const mhrNames={0:'body_world',34:'c_spine0',35:'c_spine1',36:'c_spine2',38:'r_clavicle',41:'r_wrist_twist',73:'l_clavicle',76:'l_wrist_twist',...Object.fromEntries(Object.values(MHR))};
export function mhrProfile(bones){
  if(bones.length!==127)return null;
  // Check numbering, not the Three.js traversal order. Reject unknown skeletons.
  const indexed=new Map();
  bones.forEach((b,i)=>{const m=/^bone_(\d{3})$/.exec(b.name);if(m)indexed.set(Number(m[1]),i)});
  if(indexed.size===127&&[...Array(127).keys()].every(k=>indexed.has(k))){
    const at=n=>bones[indexed.get(n)];
    const direct=[[1,0],[2,1],[3,2],[4,3],[18,1],[19,18],[20,19],[34,1],[35,34],[36,35],[37,36],[38,37],[39,38],[40,39],[73,37],[74,73],[75,74],[109,37]];
    const chains=[[40,42],[75,77],[109,112]];
    if(!at(0).parent?.isBone&&direct.every(([c,p])=>at(c).parent===at(p))&&chains.every(([a,b])=>ancestor(at(a),at(b))))
      return {kind:'MHR · SAM3D Body',indices:indexed,rig:Object.fromEntries(Object.entries(MHR).map(([k,[n]])=>[k,indexed.get(n)]))};
  }
  // Also accept exporters preserving native MHR names, with validated chains.
  const named=new Map(bones.map((b,i)=>[b.name,i]));
  if(named.has('body_world')&&Object.values(MHR).every(([,n])=>named.has(n))){
    const rig=Object.fromEntries(Object.entries(MHR).map(([k,[,n]])=>[k,named.get(n)]));
    const at=k=>bones[rig[k]], pairs=[['hip','chest'],['chest','neck'],['neck','head'],
      ...sides.flatMap(s=>[['chest',s+'_shoulder'],[s+'_shoulder',s+'_elbow'],[s+'_elbow',s+'_hand'],['hip',s+'_thigh'],[s+'_thigh',s+'_knee'],[s+'_knee',s+'_foot']])];
    if(ancestor(bones[named.get('body_world')],at('hip'))&&pairs.every(([a,b])=>ancestor(at(a),at(b))))
      return {kind:'MHR · SAM3D Body',indices:new Map(Object.entries(mhrNames).filter(([,n])=>named.has(n)).map(([k,n])=>[Number(k),named.get(n)])),rig};
  }
  return null;
}
export function anatomicalName(profile,i){
  if(!profile)return null;
  for(const [n,index] of profile.indices)if(index===i)return mhrNames[n]??null;
  return null;
}
export function detectRig(bones){
  const profile=mhrProfile(bones);if(profile)return {...profile.rig};
  const m={};
  for(const role of roles){
    const [side,part]=role.includes('_')?role.split('_'):[null,role];
    const keys=aliases[part].flatMap(a=>side?[side+a,a+side,side[0]+a,a+side[0]]:[a]);
    for(const key of keys){const i=bones.findIndex(b=>clean(b.name)===key);if(i>=0&&!Object.values(m).includes(i)){m[role]=i;break}}
  }return m;
}
export const counterpart=k=>k.startsWith('left_')?'right_'+k.slice(5):k.startsWith('right_')?'left_'+k.slice(6):null;
export const boneFor=(model,role)=>model.bones[model.rig[role]];
export const pos=b=>b.getWorldPosition(new T.Vector3());
function ancestor(a,b){for(let p=b?.parent;p;p=p.parent)if(p===a)return true;return false}
export function chainFor(model,role){
  const [s,p]=(role??'').split('_');
  if(!sides.includes(s))return null;
  const parts=p==='hand'?['shoulder','elbow','hand']:p==='foot'?['thigh','knee','foot']:null;
  if(!parts)return null;
  const chain=parts.map(k=>boneFor(model,s+'_'+k));
  return chain.every(Boolean)&&ancestor(chain[0],chain[1])&&ancestor(chain[1],chain[2])?chain:null;
}
export function rotateWorld(b,q){
  const parent=b.parent?.getWorldQuaternion(new T.Quaternion())??new T.Quaternion();
  b.quaternion.premultiply(parent.clone().invert().multiply(q).multiply(parent)).normalize();
  b.updateWorldMatrix(false,true);
}
export function aim(b,child,direction){
  const current=pos(child).sub(pos(b));
  if(current.lengthSq()<1e-10||direction.lengthSq()<1e-10)return;
  rotateWorld(b,new T.Quaternion().setFromUnitVectors(current.normalize(),direction.clone().normalize()));
}
// Analytic two-link IK: preserve segment lengths, current bend plane, and
// constrain flexion away from singularity. A pole can be moved explicitly.
export function solveLimb(chain,target,pole=null,minBend=0){
  const [a,b,c]=chain,A=pos(a),B=pos(b),C=pos(c),l1=A.distanceTo(B),l2=B.distanceTo(C);
  if(Math.min(l1,l2)<1e-6)return false;
  const axis=target.clone().sub(A);let distance=axis.length();
  if(distance<1e-7){axis.copy(C).sub(A);if(axis.lengthSq()<1e-12)axis.set(0,1,0)}axis.normalize();
  // 0–155 degrees flexion (approximate constraint, not anatomical calibration).
  const min=Math.sqrt(l1*l1+l2*l2+2*l1*l2*Math.cos(T.MathUtils.degToRad(155)));
  const max=Math.sqrt(l1*l1+l2*l2+2*l1*l2*Math.cos(T.MathUtils.degToRad(T.MathUtils.clamp(minBend,0,45))));
  distance=T.MathUtils.clamp(distance,Math.max(min,Math.abs(l1-l2)+1e-6),Math.min(max,l1+l2-1e-6));
  const along=(l1*l1-l2*l2+distance*distance)/(2*distance),h=Math.sqrt(Math.max(0,l1*l1-along*along));
  const side=(pole??B).clone().sub(A);side.addScaledVector(axis,-side.dot(axis));
  if(side.lengthSq()<1e-10){side.set(0,0,1);if(Math.abs(side.dot(axis))>.95)side.set(1,0,0);side.addScaledVector(axis,-side.dot(axis))}side.normalize();
  const elbow=A.clone().addScaledVector(axis,along).addScaledVector(side,h),end=A.clone().addScaledVector(axis,distance);
  aim(a,b,elbow.sub(A));aim(b,c,end.sub(pos(b)));return true;
}
export function bodyFrame(model){
  const l=boneFor(model,'left_shoulder'),r=boneFor(model,'right_shoulder'),h=boneFor(model,'hip'),head=boneFor(model,'head');
  if(!l||!r||!h||!head)return null;
  const origin=pos(h),x=pos(l).sub(pos(r)).normalize(),y=pos(head).sub(origin);y.addScaledVector(x,-y.dot(x)).normalize();
  const z=x.clone().cross(y).normalize();if(z.lengthSq()<.9)return null;
  return {origin,x,y,z};
}
export function mirrorPoint(model,p){const f=bodyFrame(model);return f?p.clone().addScaledVector(f.x,-2*p.clone().sub(f.origin).dot(f.x)):null}
export function mirrorVector(model,v){const f=bodyFrame(model);return f?v.clone().addScaledVector(f.x,-2*v.dot(f.x)):null}
export function recordOffsets(model,state){
  const base=state.pose_base==='default'?model.defaultPose:model.sourcePose;
  const e=new T.Euler();state.joints={};
  model.bones.forEach((b,i)=>{const ref=base.get(b);if(!ref)return;const q=ref.quaternion.clone().invert().multiply(b.quaternion).normalize();if(Math.abs(q.w)>1-1e-10)return;e.setFromQuaternion(q,'XYZ');state.joints[i]=[e.x,e.y,e.z].map(T.MathUtils.radToDeg)});
}
export function capturePreset(model){
  const bones={};for(const [role,i] of Object.entries(model.rig)){const b=model.bones[i],ref=model.defaultPose.get(b);if(ref)bones[role]={name:b.name,q:ref.quaternion.clone().invert().multiply(b.quaternion).normalize().toArray()}}
  return bones;
}
export function applyPreset(model,bones,scope='all',blend=1){
  let n=0;for(const [role,data] of Object.entries(bones)){
    if(scope==='arms'&&!/shoulder|elbow|hand/.test(role)||scope==='legs'&&!/thigh|knee|foot/.test(role)||scope==='head'&&!/neck|head/.test(role))continue;
    const b=boneFor(model,role);if(!b||b.name!==data.name)continue;const ref=model.defaultPose.get(b);if(!ref)continue;
    b.quaternion.slerp(ref.quaternion.clone().multiply(new T.Quaternion(...data.q).normalize()),blend).normalize();n++;
  }model.group.updateMatrixWorld(true);return n;
}
// Pose seeds are direction targets in the anatomical body frame (X left, Y head, Z forward).
export const templates={
  'Standing relaxed':{orientation:'upright',arms:[[.15,-1,0],[0,-1,0]],legs:[[.05,-1,0],[0,-1,0]]},
  'Prone · arms alongside':{orientation:'prone',arms:[[.1,-1,0],[0,-1,0]],legs:[[.05,-1,0],[0,-1,0]]},
  'Prone · arms bent':{orientation:'prone',arms:[[.9,-.3,0],[.05,.8,.1]],legs:[[.05,-1,0],[0,-1,0]]},
  'Supine · arms alongside':{orientation:'supine',arms:[[.1,-1,0],[0,-1,0]],legs:[[.05,-1,0],[0,-1,0]]},
  'Deep squat':{orientation:'upright',arms:[[.12,-.15,1],[0,.05,1]],legs:[[.15,-.35,1],[0,-.65,-.75]]},
  'Wall brace':{orientation:'upright',arms:[[.12,-.15,1],[0,.05,1]],legs:[[.05,-1,-.15],[0,-1,0]]},
  'Seated':{orientation:'upright',arms:[[.12,-1,0],[0,-.2,.95]],legs:[[.08,0,1],[0,-1,0]]},
  'Side lying':{orientation:'side',arms:[[.2,-.8,.4],[0,.2,.8]],legs:[[.03,-.9,.45],[0,-.9,-.4]]}
};
export function seedPose(model,template,scope='all',blend=1){
  const f=bodyFrame(model);if(!f)return false;
  const world=(v,s)=>f.x.clone().multiplyScalar(v[0]*s).addScaledVector(f.y,v[1]).addScaledVector(f.z,v[2]);
  let count=0;
  for(const [kind,parts,end] of [['arms',['shoulder','elbow','hand'],'hand'],['legs',['thigh','knee','foot'],'foot']]){
    if(scope!=='all'&&scope!==kind)continue;
    for(const side of sides){const chain=chainFor(model,side+'_'+end);if(!chain)continue;const sign=side==='left'?1:-1;
      for(let j=0;j<2;j++){const b=chain[j],child=chain[j+1],old=b.quaternion.clone();aim(b,child,world(template[kind][j],sign));b.quaternion.slerp(old,1-blend);b.updateWorldMatrix(false,true)}count++;
    }
  }return count>0;
}
export function frameOrientation(model){const f=bodyFrame(model);return f?new T.Quaternion().setFromRotationMatrix(new T.Matrix4().makeBasis(f.x,f.y,f.z)).toArray():null}
export function alignToFrame(model,q){const f=frameOrientation(model);if(!f)return false;model.group.quaternion.premultiply(new T.Quaternion(...q).normalize().multiply(new T.Quaternion(...f).invert())).normalize();model.group.updateMatrixWorld(true);return true}
export function alignOrientation(model,orientation){
  const f=bodyFrame(model);if(!f)return false;
  const desired={upright:[[1,0,0],[0,1,0],[0,0,1]],prone:[[1,0,0],[0,0,1],[0,-1,0]],supine:[[-1,0,0],[0,0,1],[0,1,0]],side:[[0,1,0],[0,0,1],[1,0,0]]}[orientation];if(!desired)return false;
  const basis=v=>new T.Quaternion().setFromRotationMatrix(new T.Matrix4().makeBasis(...v));
  const q=basis(desired.map(v=>new T.Vector3(...v))).multiply(basis([f.x,f.y,f.z]).invert());model.group.quaternion.premultiply(q).normalize();model.group.updateMatrixWorld(true);return true;
}
