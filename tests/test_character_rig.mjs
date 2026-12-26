import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import * as T from '../character_pilot/viewer/node_modules/three/build/three.module.js';
const base=new URL('../character_pilot/viewer/node_modules/three/build/three.module.js',import.meta.url).href;
async function source(name){return import('data:text/javascript;base64,'+Buffer.from((await readFile(new URL('../static/'+name,import.meta.url),'utf8')).replace(/from 'three'/,"from '"+base+"'")).toString('base64'))}
const R=await source('character-rig.js'),L=await source('character-lab.js');
const group=new T.Group(),anchor=new T.Group(),root=new T.Group();group.add(anchor);anchor.add(root);const bones=[];
function bone(name,parent,x,y,z){const b=new T.Bone();b.name=name;b.position.set(x,y,z);parent.add(b);bones.push(b);return b}
const hip=bone('pelvis',root,0,0,0),chest=bone('chest',hip,0,.4,0),head=bone('head',chest,0,.3,0);
for(const [s,x] of [['left',1],['right',-1]]){const a=bone(s+'_upperarm',chest,x*.2,0,0),b=bone(s+'_forearm',a,x*.25,-.05,0);bone(s+'_hand',b,x*.22,0,0);const t=bone(s+'_thigh',hip,x*.1,0,0),k=bone(s+'_calf',t,0,-.4,0);bone(s+'_foot',k,0,-.4,.02)}
group.updateMatrixWorld(true);
const model={group,anchor,root,bones,rig:R.detectRig(bones),defaultPose:L.snapshot(root),sourcePose:L.snapshot(root),bounds:new T.Box3(new T.Vector3(-.6,-.8,-.1),new T.Vector3(.6,.7,.1)),raw:new T.Vector3(1.2,1.5,.2)};
assert.equal(Object.keys(model.rig).length,15);
const c=R.chainFor(model,'left_hand'), lengths=[R.pos(c[0]).distanceTo(R.pos(c[1])),R.pos(c[1]).distanceTo(R.pos(c[2]))];
const target=R.pos(c[0]).add(new T.Vector3(.2,-.2,.1));
assert.ok(R.solveLimb(c,target));assert.ok(R.pos(c[2]).distanceTo(target)<1e-6);
assert.ok(Math.abs(R.pos(c[0]).distanceTo(R.pos(c[1]))-lengths[0])<1e-9);
assert.ok(Math.abs(R.pos(c[1]).distanceTo(R.pos(c[2]))-lengths[1])<1e-9);
const mirrored=R.mirrorPoint(model,target);assert.ok(Math.abs(mirrored.x+target.x)<1e-9);
const saved=R.capturePreset(model),old=c[0].quaternion.clone();L.restore(model.defaultPose);group.updateMatrixWorld(true);assert.ok(R.applyPreset(model,saved,'arms')>=6);assert.ok(c[0].quaternion.angleTo(old)<1e-6);
const state=L.freshState();R.recordOffsets(model,state);assert.ok(Object.keys(state.joints).length>0);L.applyPose(model,state,1);assert.ok(c[0].quaternion.angleTo(old)<1e-6);
assert.ok(R.seedPose(model,R.templates['Prone · arms alongside']));assert.ok(R.alignOrientation(model,'prone'));const f=R.bodyFrame(model);assert.ok(f.y.z>.999);assert.ok(f.z.y<-.999);
console.log('Semantic rig, IK lengths/reach, mirror, preset roundtrip, orientation: OK');

// ComfyUI serializes the native joint indices in bone_NNN names.
const mr=new T.Group(),mb=Array.from({length:127},(_,i)=>{const b=new T.Bone();b.name='bone_'+String(i).padStart(3,'0');mr.add(b);return b});
const mp=[[1,0],[2,1],[3,2],[4,3],[18,1],[19,18],[20,19],[34,1],[35,34],[36,35],[37,36],[38,37],[39,38],[40,39],[41,40],[42,41],[73,37],[74,73],[75,74],[76,75],[77,76],[109,37],[112,109]];
for(const [c,p] of mp)mb[p].add(mb[c]);
const reversed=[...mb].reverse(),profile=R.mhrProfile(reversed),mapped=R.detectRig(reversed);
assert.ok(profile);assert.equal(Object.keys(mapped).length,16);
assert.equal(reversed[mapped.hip],mb[1]);assert.equal(reversed[mapped.left_hand],mb[77]);assert.equal(reversed[mapped.right_hand],mb[42]);
assert.equal(reversed[mapped.head],mb[112]);assert.equal(R.anatomicalName(profile,mapped.left_elbow),'l_lowarm');
for(const role of ['left_hand','right_hand','left_foot','right_foot'])assert.ok(R.chainFor({bones:reversed,rig:mapped},role));
mb[0].add(mb[74]);assert.equal(R.mhrProfile(reversed),null);assert.equal(Object.keys(R.detectRig(reversed)).length,0);
console.log('MHR numbered rig: verified hierarchy, shuffled order, 16 controls and rejection of invalid topology: OK');
