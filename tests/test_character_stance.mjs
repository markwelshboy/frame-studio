import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import * as T from '../character_pilot/viewer/node_modules/three/build/three.module.js';
const base=new URL('../character_pilot/viewer/node_modules/three/build/three.module.js',import.meta.url).href;
async function source(name,imports={}){
  let code=(await readFile(new URL('../static/'+name,import.meta.url),'utf8')).replace(/from 'three'/,"from '"+base+"'");
  for(const [k,url] of Object.entries(imports))code=code.replace("from './"+k+"'","from '"+url+"'");
  return 'data:text/javascript;base64,'+Buffer.from(code).toString('base64');
}
const rigURL=await source('character-rig.js'),R=await import(rigURL);
const S=await import(await source('character-stance.js',{'character-rig.js':rigURL}));
const v=(x,y,z)=>new T.Vector3(x,y,z);
const floor=(x,z)=>({point:v(x,0,z),normal:v(0,1,0)}), wall=(x,y)=>({point:v(x,y,.6),normal:v(0,0,-1)});
const patches=[floor(-.15,-.08),floor(.15,-.08),floor(-.15,.1),floor(.15,.1)];
assert.ok(S.equilibrium(v(0,.8,0),patches,.5).feasible);
assert.ok(!S.equilibrium(v(0,.8,.4),patches,.5).feasible);
const brace=[...patches,wall(-.15,1),wall(.15,1)];
assert.ok(S.equilibrium(v(0,.8,.25),brace,.65).feasible);
assert.ok(!S.equilibrium(v(0,.8,.25),brace,0).feasible);
assert.ok(!S.equilibrium(v(0,.8,0),[],.65).feasible);
const poly=S.hull([[-.2,-.1],[.2,-.1],[.2,.1],[-.2,.1],[0,0]]);
assert.equal(poly.length,4);assert.ok(S.supportMargin(v(0,1,0),poly)>.09);assert.ok(S.supportMargin(v(0,1,.3),poly)<0);
const group=new T.Group(),bones=[],vertices=[];
function bone(name,p,x,y,z){const b=new T.Bone();b.name=name;b.position.set(x,y,z);p.add(b);bones.push(b);return b}
const hip=bone('pelvis',group,0,.84,0),chest=bone('chest',hip,0,.4,0),head=bone('head',chest,0,.3,0);
for(const [s,x] of [['left',1],['right',-1]]){
  const a=bone(s+'_upperarm',chest,x*.2,0,0),b=bone(s+'_forearm',a,0,-.25,0);bone(s+'_hand',b,0,-.22,0);
  const t=bone(s+'_thigh',hip,x*.12,0,0),k=bone(s+'_calf',t,0,-.4,0),f=bone(s+'_foot',k,0,-.4,0);
  for(const dx of [-.04,.04])for(const z of [-.08,.10])vertices.push([f,v(dx,-.04,z)]);
}
// Tiny deterministic evaluated skin fixture: contact samples transform with the
// foot bones, as real skinned vertices do. Not a full human surface.
const mesh={geometry:{attributes:{position:{count:vertices.length}}},matrixWorld:new T.Matrix4(),getVertexPosition(i,out){out.copy(vertices[i][1]).applyMatrix4(vertices[i][0].matrixWorld)}};
const model={group,bones,skins:[mesh],rig:R.detectRig(bones)};group.updateMatrixWorld(true);
const support={mode:'floor',height_m:.1},d={width_m:.85,length_m:2.1,head_section_m:.36,aperture_width_m:.142,aperture_length_m:.21,thickness_m:.215};
const cfg=S.settings('floor');
assert.ok(S.assess(model,support,d,cfg).ok);
const captured=S.capture(model,support,d,cfg);assert.equal(Object.keys(captured).length,2);
group.position.y=.05;group.updateMatrixWorld(true);
assert.ok(!S.assess(model,support,d,cfg).ok);
const solved=S.solve(model,support,d,cfg);assert.ok(solved.applied);assert.ok(S.assess(model,support,d,cfg).ok);
const before=group.position.clone();const impossible={...cfg,contacts:{...cfg.contacts,left_hand:'floor'},targets:{}};
assert.ok(!S.solve(model,support,d,impossible).applied);assert.ok(group.position.distanceTo(before)<1e-9);
const slab=S.surfaces({mode:'table',height_m:.78},d).find(p=>p.id==='pad');
assert.ok(!slab.contains(0,.87));assert.ok(slab.contains(.2,.87));
const wp=S.surfaces({mode:'wall',wall_z_m:.8},d).find(p=>p.id==='wall');
assert.ok(Math.abs(S.surfacePoint(wp,[.3,1.2]).z-.8)<1e-9);
console.log('Stance: floor balance, outside COM rejection, wall friction feasibility, surface anchors, skin contact solve, failed rollback, table aperture: OK');

// Regional posture retention actually changes the optimization objective;
// it is not simply a UI label. Lower weight penalizes the same correction less.
const starting={q:bones.map(b=>b.quaternion.clone())};
const shoulder=R.boneFor(model,'left_shoulder');
shoulder.rotateX(.3);group.updateMatrixWorld(true);
const flexible=S.postureError(model,starting,{engagement:{...S.profiles.balanced,arms:.1}});
const stiff=S.postureError(model,starting,{engagement:{...S.profiles.balanced,arms:.95}});
assert.ok(stiff.cost>flexible.cost*5);assert.ok(stiff.changes.arms>0);assert.ok(stiff.changes.legs<1e-4);
bones.forEach((b,i)=>b.quaternion.copy(starting.q[i]));group.updateMatrixWorld(true);
const grounded=S.assess(model,support,d,cfg);
assert.ok(grounded.ok);assert.equal(Object.keys(grounded.effort).length,8);
assert.ok(Object.values(grounded.effort).every(x=>Number.isFinite(x)&&x>=0));
const allForces=grounded.eq.forces.reduce((sum,f)=>sum.add(f),v(0,0,0));
assert.ok(allForces.distanceTo(v(0,1,0))<.015);
const anchored={...cfg,targets:S.capture(model,support,d,cfg),engagement:S.profiles.squat,depth_m:-.08};
const oldY=group.position.y;
const deeper=S.solve(model,support,d,anchored);
assert.ok(deeper.applied,'A supported synthetic squat should be achievable');
assert.ok(Math.abs(group.position.y-oldY+.08)<.02);
assert.ok(deeper.changes.legs>5);assert.ok(deeper.candidates>1);
assert.ok(S.assess(model,support,d,anchored).ok);
assert.ok(deeper.targetDrift<=.035);
const noChange=S.solve(model,support,d,{...anchored,depth_m:0});
assert.equal(noChange.candidates,0);
assert.ok(noChange.delta.length()<1e-9);
console.log('Regional retention, net force vectors, external limb moment estimates, anchored squat and idempotent check: OK');
