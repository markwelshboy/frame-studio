import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {GLTFExporter} from 'three/addons/exporters/GLTFExporter.js';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {clone as cloneRig} from 'three/addons/utils/SkeletonUtils.js';
import {copy,freshState,snapshot,measure,applyPose,createTable} from '/character-lab.js';

const $=id=>document.getElementById(id);
let catalogData,trial,pose,model,standingBounds,selection=0,selectedReference=null;
let view='orbit',camera,controls,orthoHalf=1,helper,markers,table,labData,state,activeJoint=-1;
let activePanel='align',showingSource=false,dirty=false,loadedRevision=null,saving=false;
const scene=new THREE.Scene();scene.background=new THREE.Color(0x181d25);
const renderer=new THREE.WebGLRenderer({antialias:true});
renderer.setPixelRatio(Math.min(devicePixelRatio,2));
renderer.outputColorSpace=THREE.SRGBColorSpace;
renderer.toneMapping=THREE.ACESFilmicToneMapping;renderer.toneMappingExposure=1.2;
$('canvasHost').appendChild(renderer.domElement);
scene.add(new THREE.HemisphereLight(0xe2ecff,0x57514b,2));
for(const [pos,intensity,color] of [[[3,4,4],3.1,0xffe9d4],[[-3,2,-3],2.1,0xb8d8ff]]){
  const light=new THREE.DirectionalLight(color,intensity);light.position.set(...pos);scene.add(light);
}
const grid=new THREE.Group();
for(const [divs,col,y] of [[40,0x343d49,-.002],[8,0x566570,-.001]]){
  const g=new THREE.GridHelper(4,divs,col,col);g.position.y=y;grid.add(g);
}
scene.add(grid);
const loader=new GLTFLoader(),caps=s=>s.charAt(0).toUpperCase()+s.slice(1);
const cm=n=>Number.isFinite(n)?(n*100).toFixed(1)+' cm':'—';
const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
const rounded=(n,d=4)=>Number(n.toFixed(d));
function message(t='',error=false){$('labMessage').textContent=t;$('labMessage').classList.toggle('error',error)}
function status(title,detail=''){
  $('empty').hidden=!title;$('empty').querySelector('strong').textContent=title||'';
  $('empty').querySelector('span').textContent=detail;
}
function render(){if(camera)renderer.render(scene,camera)}
function resize(){
  const {clientWidth:w,clientHeight:h}=$('canvasHost');if(!w||!h)return;
  renderer.setSize(w,h,false);
  if(camera?.isPerspectiveCamera){camera.aspect=w/h;camera.updateProjectionMatrix()}
  if(camera?.isOrthographicCamera){camera.left=-orthoHalf*w/h;camera.right=orthoHalf*w/h;camera.top=orthoHalf;camera.bottom=-orthoHalf;camera.updateProjectionMatrix()}
  render();
}
new ResizeObserver(resize).observe($('canvasHost'));
function dispose(root){
  const geometries=new Set(),materials=new Set(),textures=new Set();
  root.traverse(o=>{
    if(o.geometry)geometries.add(o.geometry);
    for(const m of [].concat(o.material||[])){materials.add(m);for(const v of Object.values(m))if(v?.isTexture)textures.add(v)}
    if(o.isSkinnedMesh)o.skeleton?.dispose();
  });
  geometries.forEach(g=>g.dispose());materials.forEach(m=>m.dispose());textures.forEach(t=>t.dispose());
}
function removeModel(){
  if(helper){scene.remove(helper);dispose(helper);helper=null}
  if(markers){scene.remove(markers);dispose(markers);markers=null}
  if(table){scene.remove(table);dispose(table);table=null}
  if(model){scene.remove(model.group);dispose(model.group);model=null}
  render();
}
function checkGLB(buffer){
  const d=new DataView(buffer);
  if(d.byteLength<20||d.getUint32(0,true)!==0x46546c67||d.getUint32(4,true)!==2||d.getUint32(8,true)!==d.byteLength||d.getUint32(16,true)!==0x4e4f534a)throw Error('Not a valid glTF 2.0 binary');
  const length=d.getUint32(12,true);if(length>buffer.byteLength-20)throw Error('Invalid GLB JSON chunk');
  const doc=JSON.parse(new TextDecoder().decode(new Uint8Array(buffer,20,length)));
  for(const item of [...(doc.buffers||[]),...(doc.images||[])])
    if(item.uri&&!/^data:/i.test(item.uri))throw Error('GLB must contain its own resources');
}
async function readModel(info){
  const res=await fetch(info.url);if(!res.ok)throw Error('Failed to read '+info.id+' GLB ('+res.status+')');
  const buffer=await res.arrayBuffer();checkGLB(buffer);
  const gltf=await loader.parseAsync(buffer,''),root=gltf.scene,defaultPose=snapshot(root);
  if(gltf.animations.length){
    const mixer=new THREE.AnimationMixer(root);
    mixer.clipAction(gltf.animations[0]).play();mixer.setTime(0);
  }
  root.updateMatrixWorld(true);
  const skins=[],bones=new Set();
  root.traverse(o=>{
    if(o.isSkinnedMesh){skins.push(o);o.skeleton.bones.forEach(b=>bones.add(b));o.frustumCulled=false}
    else if(o.isMesh)o.visible=false;
  });
  if(!skins.length){dispose(root);throw Error('This GLB has no skinned body mesh')}
  const {bounds}=measure({root,skins}),raw=bounds.getSize(new THREE.Vector3());
  if(![raw.x,raw.y,raw.z].every(x=>Number.isFinite(x)&&x>0)){dispose(root);throw Error('Invalid posed body bounds')}
  return {root,skins,bounds,raw,bones:[...bones],clips:gltf.animations.length,defaultPose,sourcePose:snapshot(root)};
}
function basis(){return labData?.calibration?.raw_height_m??standingBounds?.y??null}
function factor(metric=state?.metric){return metric&&basis()?trial.height_m/basis():1}
function sourceState(){
  const s=freshState(state.support.height_m);
  s.metric=state.metric;s.support=copy(state.support);s.translation_m=[...state.translation_m];return s;
}
function showDisplay(){
  if(model)model.skins.forEach(m=>{m.visible=$('mesh').checked;for(const mat of [].concat(m.material)){mat.wireframe=$('wire').classList.contains('selected');mat.needsUpdate=true}});
  if(helper)helper.visible=$('skeleton').checked||activePanel==='joint';
  if(markers)markers.visible=activePanel==='joint'&&!showingSource;
  grid.visible=$('grid').checked;render();
}
function updateMarkers(){
  if(!model||!markers)return;
  model.group.updateMatrixWorld(true);
  for(const m of markers.children){
    const bone=model.bones[m.userData.index];
    bone.getWorldPosition(m.position);
    m.material.color.set(m.userData.index===activeJoint?0xffc56b:0x64c8b5);
    m.scale.setScalar(m.userData.index===activeJoint?1.6:1);
  }
}
function updateJointInfo(){
  const b=model?.bones[activeJoint];
  $('jointName').textContent=b?boneLabel(activeJoint):'No joint selected';
  if(b){
    const pos=b.getWorldPosition(new THREE.Vector3());
    const len=b.parent?.isBone?pos.distanceTo(b.parent.getWorldPosition(new THREE.Vector3())):null;
    const gap=state.support.mode==='none'?null:pos.y-(state.support.mode==='table'?state.support.height_m:0);
    $('jointInfo').textContent=(len===null?'Root / helper joint':'Parent segment: '+cm(len))+(gap===null?'':' · Height above surface: '+cm(gap));
  }else $('jointInfo').textContent='Select a joint to see its parent segment length.';
  $('jointCount').textContent=model?model.bones.length+' joints · '+Object.keys(state.joints).length+' edited':'—';
}
function updateMeasurement(){
  if(!model)return;
  const size=model.current.bounds.getSize(new THREE.Vector3()),s=factor();
  $('dimX').textContent=cm(size.x);$('dimY').textContent=cm(size.y);$('dimZ').textContent=cm(size.z);
  $('scale').textContent=s.toFixed(5)+'×';$('joints').textContent=model.bones.length;
  $('rawHeight').textContent=standingBounds?cm(standingBounds.y):'—';
  $('heightBasis').textContent=basis()?cm(basis()):'—';
  $('scaleNote').textContent=basis()?(labData?.calibration?'Corrected standing':'Original posed standing')+' · '+(trial.height_m/basis()).toFixed(5)+'× for every pose.':'Standing calibration unavailable.';
  $('measurementNote').textContent=(showingSource?'Source comparison · ':state.metric&&basis()?'Metric preview · ':'Raw glTF units · ')+'Posed mesh bounds, not anatomical measurements. Grid: 10 cm.';
  const c=model.current.gap,clear=$('clearance');
  clear.textContent=c===null?'—':cm(Math.abs(c)<.0005?0:c);
  clear.classList.toggle('penetrating',c!==null&&c<-.001);clear.classList.toggle('contact',c!==null&&Math.abs(c)<.003);
  $('contactNote').textContent=state.support.mode==='none'?'Set a support surface to measure clearance.':
    c===null?'No vertices over the support surface.':c<-.001?'Penetration: '+cm(-c)+' below the surface. Adjust the joints or lift the body.':
    'Lowest body vertex '+cm(Math.max(c,0))+' above the surface. Flat-plane check; no soft-body physics.';
  updateJointInfo();
}
function setTable(){
  if(!table||!state)return;
  table.visible=state.support.mode==='table';
  table.position.y=state.support.height_m;
  table.userData.pad.material.opacity=state.support.xray?.22:.92;
  table.userData.pad.material.depthWrite=!state.support.xray;
}
function apply({fit=false}={}){
  if(!model)return;
  const shown=showingSource?sourceState():state;
  applyPose(model,shown,factor(shown.metric));
  setTable();
  model.current=measure(model,state.support,labData.table);
  updateMarkers();updateMeasurement();showDisplay();
  if(fit)setView(view);else render();
}
function setView(mode){
  view=mode;
  document.querySelectorAll('[data-view]').forEach(b=>b.classList.toggle('selected',b.dataset.view===mode));
  if(!model)return;
  controls?.dispose();
  const bounds=model.current.bounds.clone();
  if(table?.visible){
    const d=labData.table,h=state.support.height_m;
    bounds.expandByPoint(new THREE.Vector3(-d.width_m/2,h-d.thickness_m,-d.length_m/2));
    bounds.expandByPoint(new THREE.Vector3(d.width_m/2,h,d.length_m/2));
  }
  const size=bounds.getSize(new THREE.Vector3()),center=bounds.getCenter(new THREE.Vector3());
  const radius=Math.max(size.length()/2,.05),aspect=Math.max(.15,$('canvasHost').clientWidth/Math.max(1,$('canvasHost').clientHeight));
  const directions={front:[0,0,1],back:[0,0,-1],left:[-1,0,0],right:[1,0,0],top:[0,1,.0001]};
  if(mode==='orbit'){
    camera=new THREE.PerspectiveCamera(38,aspect,.005,100);
    const fov=THREE.MathUtils.degToRad(38),minFov=Math.min(fov,2*Math.atan(Math.tan(fov/2)*aspect));
    camera.position.copy(center).addScaledVector(new THREE.Vector3(1,.4,2).normalize(),radius/Math.sin(minFov/2)*1.12);
  }else{
    const horizontal=mode==='left'||mode==='right'?size.z:size.x,vertical=mode==='top'?size.z:size.y;
    orthoHalf=Math.max(vertical/2,horizontal/(2*aspect),.05)*1.2;
    camera=new THREE.OrthographicCamera(-orthoHalf*aspect,orthoHalf*aspect,orthoHalf,-orthoHalf,.005,100);
    camera.position.copy(center).addScaledVector(new THREE.Vector3(...directions[mode]).normalize(),Math.max(radius*3,2));
  }
  camera.lookAt(center);
  controls=new OrbitControls(camera,renderer.domElement);
  controls.target.copy(center);controls.enableRotate=mode==='orbit';controls.enableDamping=false;
  controls.minDistance=.05;controls.maxDistance=30;controls.minZoom=.15;controls.maxZoom=10;
  controls.addEventListener('change',render);controls.update();
  $('viewAxes').textContent={orbit:'Perspective · Y up',front:'Front · looking along −Z',back:'Rear · looking along +Z',left:'Left · looking along +X',right:'Right · looking along −X',top:'Top · looking along −Y'}[mode];
  resize();
}
function button(label,detail,active,fn){
  const b=document.createElement('button');b.type='button';b.textContent=label;
  b.classList.toggle('selected',active);b.setAttribute('aria-pressed',String(active));
  if(detail){const span=document.createElement('span');span.textContent=detail;b.append(span)}
  b.onclick=fn;return b;
}
function refreshLists(){
  $('trialList').replaceChildren(...catalogData.trials.map(t=>button(t.id,t.models.length+' pose'+(t.models.length===1?'':'s')+' · '+cm(t.height_m),t.id===trial?.id,()=>{if(t.id!==trial?.id&&canLeave())selectTrial(t)})));
  $('poseList').replaceChildren(...(trial?.models||[]).map(p=>button(caps(p.id),(p.bytes/1048576).toFixed(1)+' MB',p.id===pose?.id,()=>{if(p.id!==pose?.id&&canLeave())choosePose(p)})));
}
function showReference(ref){
  selectedReference=ref;
  $('refImage').hidden=!ref;$('refEmpty').hidden=!!ref;$('refOpen').disabled=!ref;
  $('refEmpty').textContent='No reference selected';
  $('refName').textContent=ref?ref.role+' · '+ref.name:'No matching reference';
  if(ref)$('refImage').src=ref.url;else $('refImage').removeAttribute('src');
  document.querySelectorAll('.ref-item').forEach(b=>b.classList.toggle('selected',b.dataset.ref===ref?.id));
}
function references(){
  const refs=[...(pose?.driver?[pose.driver]:[]),...(trial?.references||[])];
  $('refList').replaceChildren(...refs.map(ref=>{
    const b=document.createElement('button');b.className='ref-item';b.dataset.ref=ref.id;b.title=ref.role+' · '+ref.name;
    const i=document.createElement('img');i.src=ref.url;i.alt=ref.name;i.loading='lazy';
    const s=document.createElement('span');s.textContent=ref.role.endsWith('driver')?'Pose driver':ref.name;b.append(i,s);b.onclick=()=>showReference(ref);return b;
  }));
  $('refNote').textContent=trial?.missing_reference_count?trial.missing_reference_count+' reference(s) unavailable inside the configured local root.':'';
  showReference(refs[0]||null);
}
$('refOpen').onclick=()=>{if(selectedReference){$('largePhoto').src=selectedReference.url;$('photoDialog').showModal()}};
$('closePhoto').onclick=()=>$('photoDialog').close();
$('refImage').onerror=()=>{$('refEmpty').textContent='Reference could not be loaded';$('refEmpty').hidden=false;$('refImage').hidden=true};
function setDirty(value){
  dirty=value;$('dirtyBadge').classList.toggle('dirty',value);
  $('dirtyBadge').textContent=value?'Unsaved edits':loadedRevision?'Saved revision':'Source';
}
function canLeave(){return !saving&&(!dirty||confirm('Discard unsaved Character Lab edits?'))}
window.addEventListener('beforeunload',e=>{if(dirty||saving){e.preventDefault();e.returnValue=''}});
function boneLabel(i){const n=model?.bones[i]?.name;return (n||'Joint')+' · '+i}
function refreshJointList(){
  const q=$('jointSearch').value.trim().toLowerCase(),options=[];
  if(model)model.bones.forEach((b,i)=>{
    if(q&&!boneLabel(i).toLowerCase().includes(q)&&i!==activeJoint)return;
    const o=document.createElement('option');o.value=i;o.textContent=boneLabel(i)+(state.joints[i]?' •':'');options.push(o);
  });
  $('jointSelect').replaceChildren(...options);
  $('jointSelect').value=activeJoint>=0?String(activeJoint):'';
}
function setJoint(i){
  activeJoint=Number.isInteger(i)&&model?.bones[i]?i:-1;
  refreshJointList();syncControls();updateMarkers();updateJointInfo();render();
}
function panel(name){
  activePanel=name;
  document.querySelectorAll('[data-panel]').forEach(b=>b.classList.toggle('selected',b.dataset.panel===name));
  for(const p of ['align','joint','refs'])$('panel-'+p).hidden=p!==name;
  $('viewHelp').textContent=name==='joint'?'Click a joint · Drag to orbit · Scroll to zoom':'Drag to orbit · Right drag to pan · Scroll to zoom';
  showDisplay();
}
document.querySelectorAll('[data-panel]').forEach(b=>b.onclick=()=>panel(b.dataset.panel));
function fieldset(container,labels,step,min,max,onchange){
  const result=[];
  for(let i=0;i<3;i++){
    const l=document.createElement('label');l.textContent=labels[i];
    const n=document.createElement('input');n.type='number';n.step=step;n.min=min;n.max=max;n.disabled=true;
    n.setAttribute('aria-label',labels[i]);n.addEventListener('change',()=>{
      if(!model||showingSource)return;
      const v=n.valueAsNumber;
      if(!Number.isFinite(v)){syncControls();return}
      onchange(i,clamp(v,min,max));
    });l.append(n);$(container).append(l);result.push(n);
  }return result;
}
const rotationInputs=fieldset('rotationFields',['Pitch · X','Yaw · Y','Roll · Z'],5,-180,180,(i,v)=>edit(()=>state.rotation_deg[i]=v));
const translationInputs=fieldset('translationFields',['X · lateral','Y · vertical','Z · length'],1,-500,500,(i,v)=>edit(()=>state.translation_m[i]=v/100));
const jointInputs=fieldset('jointFields',['Local X','Local Y','Local Z'],5,-180,180,(i,v)=>edit(()=>{
  if(activeJoint<0)return;
  const a=state.joints[activeJoint]||[0,0,0];a[i]=v;
  if(a.every(x=>x===0))delete state.joints[activeJoint];else state.joints[activeJoint]=a;
}));
function syncControls(){
  const ready=!!model&&!saving,editable=ready&&!showingSource;
  for(const id of ['saveRevision','exportGLB','resetAlignment','pitchMinus','pitchPlus','baseSource','baseDefault','resetAll','jointSearch','jointSelect','resetJoints','supportHeight','xray'])$(id).disabled=!editable;
  $('compare').disabled=!ready;$('compare').textContent=showingSource?'Show edited':'Show source';$('compare').classList.toggle('selected',showingSource);
  $('metric').disabled=!editable||!basis();
  $('calibrate').disabled=!editable||pose?.id!=='standing';
  $('resetCalibration').disabled=!editable||pose?.id!=='standing'||!labData?.calibration;
  $('loadCalibrationPose').disabled=$('resetCalibration').disabled;
  $('snap').disabled=!editable||state?.support.mode==='none';
  $('resetJoint').disabled=!editable||activeJoint<0;
  document.querySelectorAll('[data-support]').forEach(b=>{b.disabled=!editable;b.classList.toggle('selected',b.dataset.support===state?.support.mode)});
  if(!state)return;
  $('metric').checked=state.metric;
  rotationInputs.forEach((n,i)=>{n.disabled=!editable;n.value=rounded(state.rotation_deg[i],3)});
  translationInputs.forEach((n,i)=>{n.disabled=!editable;n.value=rounded(state.translation_m[i]*100,3)});
  jointInputs.forEach((n,i)=>{n.disabled=!editable||activeJoint<0;n.value=state.joints[activeJoint]?.[i]??0});
  $('tableControls').hidden=state.support.mode!=='table';
  $('supportHeight').value=rounded(state.support.height_m*100,3);$('xray').checked=state.support.xray;
  $('baseSource').classList.toggle('selected',state.pose_base==='source');
  $('baseDefault').classList.toggle('selected',state.pose_base==='default');
}
function edit(fn,{fit=false}={}){
  if(!model||showingSource||saving)return;
  fn();setDirty(true);syncControls();refreshJointList();apply({fit});
}
$('pitchMinus').onclick=()=>edit(()=>state.rotation_deg[0]=clamp(state.rotation_deg[0]-5,-180,180));
$('pitchPlus').onclick=()=>edit(()=>state.rotation_deg[0]=clamp(state.rotation_deg[0]+5,-180,180));
$('resetAlignment').onclick=()=>edit(()=>{state.rotation_deg=[0,0,0];state.translation_m=[0,0,0]},{fit:true});
$('resetAll').onclick=()=>{if(!model||!canLeave())return;showingSource=false;state=freshState(labData.table.height_m);loadedRevision=null;setDirty(false);refreshRevisions();syncControls();refreshJointList();apply({fit:true});message('Restored original pose.')};
$('baseSource').onclick=()=>edit(()=>state.pose_base='source',{fit:true});
$('baseDefault').onclick=()=>edit(()=>state.pose_base='default',{fit:true});
$('metric').onchange=()=>edit(()=>state.metric=$('metric').checked,{fit:true});
document.querySelectorAll('[data-support]').forEach(b=>b.onclick=()=>edit(()=>state.support.mode=b.dataset.support,{fit:true}));
$('supportHeight').onchange=()=>{const v=$('supportHeight').valueAsNumber;if(Number.isFinite(v))edit(()=>state.support.height_m=clamp(v/100,.1,2));else syncControls()};
$('xray').onchange=()=>edit(()=>state.support.xray=$('xray').checked);
$('snap').onclick=()=>{
  if(!model||model.current.gap===null){message('No body vertices over the selected support.',true);return}
  const y=state.translation_m[1]-model.current.gap;
  if(Math.abs(y)>5){message('Snap would exceed the placement range.',true);return}
  edit(()=>state.translation_m[1]=rounded(y,6),{fit:true});message('Lowest vertex over support aligned. Inspect the torso, limbs and face opening for remaining gaps.');
};
$('jointSearch').oninput=refreshJointList;
$('jointSelect').onchange=()=>setJoint($('jointSelect').value===''?-1:Number($('jointSelect').value));
$('resetJoint').onclick=()=>edit(()=>delete state.joints[activeJoint]);
$('resetJoints').onclick=()=>edit(()=>state.joints={});
$('compare').onclick=()=>{if(!model)return;showingSource=!showingSource;syncControls();apply();message(showingSource?'Showing the uncorrected reconstruction at the same placement and scale.':'Showing edited pose.')};
let pointerStart;
renderer.domElement.addEventListener('pointerdown',e=>{pointerStart=[e.clientX,e.clientY,e.button]});
renderer.domElement.addEventListener('pointerup',e=>{
  if(activePanel!=='joint'||!markers?.visible||!camera||!pointerStart||pointerStart[2]!==0||Math.hypot(e.clientX-pointerStart[0],e.clientY-pointerStart[1])>5)return;
  const rect=renderer.domElement.getBoundingClientRect(),ray=new THREE.Raycaster();
  ray.setFromCamera(new THREE.Vector2((e.clientX-rect.left)/rect.width*2-1,1-(e.clientY-rect.top)/rect.height*2),camera);
  const hit=ray.intersectObjects(markers.children,false)[0];
  if(hit)setJoint(hit.object.userData.index);
});
async function labRequest(payload){
  const res=await fetch('/api/character-lab',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
    trial:trial.id,pose:pose.id,source_sha256:labData.source_sha256,state:copy(state),...payload})});
  const data=await res.json();if(!res.ok)throw Error(data.error||'Character Lab operation failed');return data;
}
function refreshRevisions(){
  const rows=labData?.revisions||[];$('revisionCount').textContent=rows.length;
  $('revisionNote').textContent=rows.length?'Revisions are immutable. Loading one does not affect the source GLB.':'Save a revision to keep your corrections locally.';
  $('revisionList').replaceChildren(...rows.map(r=>{
    const b=button(r.name,(r.stale?'Source has changed · ': '')+new Date(r.created).toLocaleString(),r.id===loadedRevision,()=>loadRevision(r));
    b.disabled=r.stale;return b;
  }));
}
function loadRevision(r){
  if(!model||!canLeave()||r.stale)return;
  if(Object.keys(r.state.joints).some(i=>!model.bones[Number(i)])){message('Revision does not match this rig.',true);return}
  state=copy(r.state);showingSource=false;loadedRevision=r.id;setDirty(false);syncControls();refreshJointList();refreshRevisions();apply({fit:true});
  message(r.scale_basis_m!==basis()?'Loaded revision using the current trial calibration; original scale basis was '+cm(r.scale_basis_m)+'.':'Loaded '+r.name+'.');
}
async function saveOperation(fn){
  if(saving)return;saving=true;syncControls();
  try{await fn()}catch(e){message(e.message,true)}finally{saving=false;syncControls()}
}
$('saveRevision').onclick=()=>{if(!model)return;$('revisionName').value=caps(pose.id)+' '+new Date().toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});$('saveDialog').showModal();$('revisionName').select()};
$('cancelSave').onclick=()=>$('saveDialog').close();
$('saveForm').onsubmit=e=>{
  e.preventDefault();const name=$('revisionName').value.trim();if(!name)return;
  $('saveDialog').close();
  saveOperation(async()=>{
    const data=await labRequest({action:'revision',name,scale_basis_m:basis()});
    labData.revisions.unshift(data.revision);loadedRevision=data.revision.id;setDirty(false);refreshRevisions();message('Saved '+name+' locally.');
  });
};
$('calibrate').onclick=()=>{
  if(!model||showingSource||pose.id!=='standing')return;
  const s=factor(),dims=model.current.bounds.getSize(new THREE.Vector3()).divideScalar(s);
  if(dims.y<=Math.max(dims.x,dims.z)){message('The standing pose is not plausibly upright.',true);return}
  if(!confirm('Use this corrected standing vertical height ('+cm(dims.y)+') to set the shared scale for ALL poses in this trial? Confirm the head, spine and knees are in a natural upright stance.'))return;
  saveOperation(async()=>{
    const data=await labRequest({action:'calibration',confirmed:true,raw_extents_m:dims.toArray()});
    labData.calibration=data.calibration;state.metric=true;setDirty(true);apply({fit:true});message('Shared height calibration saved. Save a pose revision to retain this standing correction.');
  });
};
$('loadCalibrationPose').onclick=()=>{
  if(!model||!labData?.calibration||pose.id!=='standing'||!canLeave())return;
  const saved=copy(labData.calibration.state);
  if(!saved||Object.keys(saved.joints||{}).some(i=>!model.bones[Number(i)])){message('Calibration posture does not match this rig.',true);return}
  state=saved;state.metric=true;loadedRevision=null;setDirty(true);syncControls();refreshJointList();refreshRevisions();apply({fit:true});
  message('Loaded the standing posture used for shared calibration.');
};
$('resetCalibration').onclick=()=>{
  if(!model||!confirm('Reset the shared scale to the original reconstructed standing height for all poses?'))return;
  saveOperation(async()=>{await labRequest({action:'reset_calibration'});labData.calibration=null;state.metric=true;setDirty(true);apply({fit:true});message('Original height basis restored.')});
};
$('exportGLB').onclick=()=>saveOperation(async()=>{
  // Clone only the edited rig. Preserve source skin weights/inverse bind matrices;
  // never export the lab table, markers or unrelated helper meshes.
  const rig=cloneRig(model.group),remove=[];
  rig.traverse(o=>{
    if(o.isMesh&&!o.isSkinnedMesh)remove.push(o);
    else if(o.isSkinnedMesh)o.visible=true;
  });
  remove.forEach(o=>o.removeFromParent());
  const material=new THREE.MeshStandardMaterial({color:0xb6b8bd,roughness:.86,metalness:0});
  rig.traverse(o=>{if(o.isSkinnedMesh)o.material=material});
  rig.updateMatrixWorld(true);
  try{
    const buffer=await new GLTFExporter().parseAsync(rig,{binary:true,onlyVisible:false,trs:true,animations:[]});
    const name=trial.id+'-'+pose.id+'-corrected.glb',url=URL.createObjectURL(new Blob([buffer],{type:'model/gltf-binary'}));
    const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),10000);
    message('Exported '+name+' (current posed rig, no table or animation).');
  }finally{material.dispose();rig.traverse(o=>{if(o.isSkinnedMesh)o.skeleton.dispose()})}
});
async function choosePose(p){
  pose=p;const token=++selection,activeTrial=trial;
  state=null;labData=null;loadedRevision=null;showingSource=false;activeJoint=-1;setDirty(false);
  refreshLists();references();removeModel();syncControls();refreshRevisions();message();
  $('title').textContent=trial.id+' · '+caps(p.id);$('subtitle').textContent='Loading posed body geometry…';
  $('poseInfo').textContent=caps(p.id);$('fileSize').textContent=(p.bytes/1048576).toFixed(1)+' MB';
  ['dimX','dimY','dimZ','joints','scale','clearance','heightBasis'].forEach(id=>$(id).textContent='—');
  status('Loading '+p.id+' model…','Decoding and evaluating the skinned geometry locally.');
  let data=null;
  try{
    const resp=await fetch('/api/character-lab?'+new URLSearchParams({trial:activeTrial.id,pose:p.id}));
    const lab=await resp.json();if(!resp.ok)throw Error(lab.error||'Lab configuration unavailable');
    data=await readModel(p);if(token!==selection){dispose(data.root);return}
    if(p.id==='standing')standingBounds=data.raw.y>Math.max(data.raw.x,data.raw.z)?data.raw.clone():null;
    else if(!standingBounds){
      const stand=activeTrial.models.find(x=>x.id==='standing');
      if(stand){
        try{
          const d=await readModel(stand);
          if(token===selection&&d.raw.y>Math.max(d.raw.x,d.raw.z))standingBounds=d.raw.clone();
          dispose(d.root);
        }catch(e){console.warn('Standing calibration unavailable',e)}
      }
    }
    if(token!==selection){dispose(data.root);return}
    const group=new THREE.Group(),anchor=new THREE.Group();group.add(anchor);anchor.add(data.root);scene.add(group);
    const material=new THREE.MeshStandardMaterial({color:0xb6b8bd,roughness:.86,metalness:0,side:THREE.DoubleSide});
    for(const m of data.skins){for(const mat of [].concat(m.material))mat.dispose();m.material=material}
    model={...data,group,anchor};labData=lab;state=freshState(lab.table.height_m);
    helper=new THREE.SkeletonHelper(group);helper.material.color.set(0x80e5bc);helper.material.depthTest=false;helper.material.depthWrite=false;helper.renderOrder=20;helper.frustumCulled=false;scene.add(helper);
    markers=new THREE.Group();const geo=new THREE.SphereGeometry(.012,10,8);
    model.bones.forEach((b,i)=>{const m=new THREE.Mesh(geo,new THREE.MeshBasicMaterial({color:0x64c8b5,depthTest:false,depthWrite:false}));m.renderOrder=21;m.userData.index=i;markers.add(m)});
    scene.add(markers);table=createTable(lab.table);scene.add(table);
    $('tableSize').textContent=cm(lab.table.length_m)+' × '+cm(lab.table.width_m);
    $('tableSource').textContent=lab.table.source+' · Head at +Z. Simplified footprint/aperture.';
    $('subtitle').textContent=data.bones.length+' joint'+(data.bones.length===1?'':'s')+' · '+data.clips+' animation clip'+(data.clips===1?'':'s')+' · evaluated pose';
    $('jointSearch').value='';refreshJointList();refreshRevisions();status(null);
    syncControls();apply({fit:true});
  }catch(e){if(token===selection){if(data&&!model)dispose(data.root);removeModel();syncControls();status('Could not load '+p.id,e.message);$('subtitle').textContent='Model unavailable';console.error(e)}}
}
function selectTrial(t){
  trial=t;standingBounds=null;$('height').textContent=cm(t.height_m);$('rawHeight').textContent='—';
  choosePose(t.models.find(p=>p.id==='standing')||t.models[0]);
}
async function refreshCatalog(){
  if(!canLeave())return;
  try{
    const res=await fetch('/api/characters');if(!res.ok)throw Error('Catalog unavailable');
    catalogData=await res.json();$('root').textContent=catalogData.root;
    $('catalogMessage').textContent=catalogData.skipped.map(t=>t.name+': '+t.error).join(' · ');
    if(!catalogData.trials.length){++selection;removeModel();trial=pose=null;state=null;setDirty(false);refreshLists();references();syncControls();status('No character trials found','Put trial directories containing manifest.json and GLBs under the displayed root.');return}
    selectTrial(catalogData.trials.find(t=>t.id===trial?.id)||catalogData.trials.at(-1));
  }catch(e){status('Could not read local trials',e.message)}
}
$('refresh').onclick=refreshCatalog;
for(const id of ['mesh','skeleton','grid'])$(id).onchange=showDisplay;
for(const id of ['wire','solid'])$(id).onclick=()=>{$('wire').classList.toggle('selected',id==='wire');$('solid').classList.toggle('selected',id==='solid');showDisplay()};
document.querySelectorAll('[data-view]').forEach(b=>b.onclick=()=>setView(b.dataset.view));
$('fit').onclick=()=>setView(view);
syncControls();await refreshCatalog();
