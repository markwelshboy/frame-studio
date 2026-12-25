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
