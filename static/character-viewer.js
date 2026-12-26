import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {GLTFExporter} from 'three/addons/exporters/GLTFExporter.js';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {clone as cloneRig} from 'three/addons/utils/SkeletonUtils.js';
import {copy,freshState,snapshot,measure,applyPose,createTable} from '/character-lab.js';
import * as R from '/character-rig.js';
import * as S from '/character-stance.js';

const $=id=>document.getElementById(id);
let catalogData,trial,pose,model,standingBounds,selection=0,selectedReference=null;
let view='orbit',camera,controls,orthoHalf=1,helper,markers,table,labData,state,activeJoint=-1;
let activePanel='pose',showingSource=false,dirty=false,loadedRevision=null,saving=false;
let history=[],future=[],bodyMarkers,drag=null,stanceViz=null,stanceReport=null,mappingRole=null;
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
const canonicalFamily=id=>id==='canonical'||id?.startsWith('canonical-');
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
  clearStance();
  if(bodyMarkers){scene.remove(bodyMarkers);dispose(bodyMarkers);bodyMarkers=null}
  if(helper){scene.remove(helper);dispose(helper);helper=null}
  if(markers){scene.remove(markers);dispose(markers);markers=null}
  if(table){scene.remove(table);dispose(table);table=null}
  if(model){scene.remove(model.group);dispose(model.group);model=null}
  $('rigMapping').replaceChildren();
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
  if(helper)helper.visible=$('skeleton').checked||activePanel==='joint'||(activePanel==='pose'&&!!mappingRole&&!showingSource);
  if(markers)markers.visible=(activePanel==='joint'||(activePanel==='pose'&&!!mappingRole))&&!showingSource;
  if(bodyMarkers)bodyMarkers.visible=activePanel==='pose'&&!showingSource&&!mappingRole;
  grid.visible=$('grid').checked;render();
}
function updateMarkers(){
  if(!model||!markers)return;
  model.group.updateMatrixWorld(true);
  if(bodyMarkers)for(const m of bodyMarkers.children){const b=R.boneFor(model,m.userData.role);m.visible=!!b;if(b){b.getWorldPosition(m.position);m.material.color.set(state.pins?.[m.userData.role]?0xf0be75:m.userData.role===$('bodyControl').value?0xa6f5de:0x55cdb5)}}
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
    const gap=state.support.mode==='none'?null:pos.y-(['floor','wall'].includes(state.support.mode)?0:state.support.height_m);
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
  $('scaleNote').textContent=basis()?(labData?.calibration?'Corrected standing':canonicalFamily(pose?.id)?'Fused neutral standing':'Original posed standing')+' · '+(trial.height_m/basis()).toFixed(5)+'×'+(canonicalFamily(pose?.id)?' for canonical body.':' for original reconstructions.'):'Standing calibration unavailable.';
  $('measurementNote').textContent=(showingSource?'Source comparison · ':state.metric&&basis()?'Metric preview · ':'Raw glTF units · ')+'Posed mesh bounds, not anatomical measurements. Grid: 10 cm.';
  const c=model.current.gap,clear=$('clearance');
  clear.textContent=c===null?'—':cm(Math.abs(c)<.0005?0:c);
  clear.classList.toggle('penetrating',c!==null&&c<-.001);clear.classList.toggle('contact',c!==null&&Math.abs(c)<.003);
  $('contactNote').textContent=state.support.mode==='none'?'Set a support surface to measure clearance.':
    c===null?'No vertices over the support surface.':c<-.001?'Penetration: '+cm(-c)+' below the surface. Adjust the joints or lift the body.':
    'Lowest body vertex '+cm(Math.max(c,0))+' above the surface. Flat-plane check; no soft-body physics.';
  updateJointInfo();
}
function supportDimensions(){
  if(state.support.mode==='bed')return {...labData.table,length_m:2,width_m:1.5,thickness_m:.25,aperture_width_m:0,head_section_m:0};
  if(state.support.mode==='chair')return {...labData.table,length_m:.5,width_m:.5,thickness_m:.1,aperture_width_m:0,head_section_m:0};
  return labData.table;
}
function setTable(){
  if(!state)return;
  const mode=state.support.mode;
  if(!table||table.userData.mode!==mode){if(table){scene.remove(table);dispose(table)}
    if(mode==='wall'){
      table=new THREE.Group();const pad=new THREE.Mesh(new THREE.BoxGeometry(2.4,2.5,.10),new THREE.MeshStandardMaterial({color:0x8d989d,transparent:true,opacity:.32,depthWrite:false}));
      pad.position.set(0,1.25,.05);table.add(pad);table.userData.pad=pad;
    }else table=createTable(supportDimensions());
    table.userData.mode=mode;scene.add(table)}
  table.visible=['table','chair','bed','wall'].includes(mode);
  table.position.set(0,mode==='wall'?0:state.support.height_m,mode==='wall'?(state.support.wall_z_m??.65):0);
  table.userData.pad.material.opacity=mode==='wall'?.32:state.support.xray?.22:.92;
  table.userData.pad.material.depthWrite=mode!=='wall'&&!state.support.xray;
}
function apply({fit=false}={}){
  if(!model)return;
  const shown=showingSource?sourceState():state;
  applyPose(model,shown,factor(shown.metric));
  setTable();
  if(!drag){clearStance();model.current=measure(model,state.support,supportDimensions());updateMeasurement();drawStance()}
  updateMarkers();showDisplay();
  if(fit)setView(view);else render();
}
function setView(mode){
  view=mode;
  document.querySelectorAll('[data-view]').forEach(b=>b.classList.toggle('selected',b.dataset.view===mode));
  if(!model)return;
  controls?.dispose();
  const bounds=model.current.bounds.clone();
  if(table?.visible&&state.support.mode==='wall'){
    bounds.expandByPoint(new THREE.Vector3(-1.2,0,state.support.wall_z_m??.65));bounds.expandByPoint(new THREE.Vector3(1.2,2.5,state.support.wall_z_m??.65));
  }else if(table?.visible){
    const d=supportDimensions(),h=state.support.height_m;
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
  $('poseList').replaceChildren(...(trial?.models||[]).map(p=>button(p.label||caps(p.id),(p.bytes/1048576).toFixed(1)+' MB',p.id===pose?.id,()=>{if(p.id!==pose?.id&&canLeave())choosePose(p)})));
}
function refreshTransfer(){
  const drivers=(trial?.models||[]).filter(p=>['prone','poseography'].includes(p.id));
  const panel=$('transferPanel'),select=$('transferDriver'),old=select.value;
  panel.hidden=!trial?.canonical||!drivers.length;
  select.replaceChildren(...drivers.map(p=>{const o=document.createElement('option');o.value=p.id;o.textContent=p.label||caps(p.id);return o}));
  if(drivers.some(p=>p.id===old))select.value=old;
  else if(drivers.some(p=>p.id===pose?.id))select.value=pose.id;
  $('transferNote').textContent=pose?.transfer?'Transferred pose · original character dimensions retained. Inspect alignment before placement.':'Uses driver joint rotations, not its body shape.';
  $('transferPose').disabled=panel.hidden||!model||saving;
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
function boneLabel(i){const n=model?.bones[i]?.name,a=R.anatomicalName(model?.profile,i);return (a&&a!==n?a+' · '+n:n||'Joint')+' · '+i}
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
  if(name!=='pose'){mappingRole=null;syncMappingPick()}
  activePanel=name;
  document.querySelectorAll('[data-panel]').forEach(b=>b.classList.toggle('selected',b.dataset.panel===name));
  for(const p of ['pose','align','stance','joint','refs'])$('panel-'+p).hidden=p!==name;
  $('viewHelp').textContent=name==='pose'?'Drag a control point · Empty space orbits':name==='joint'?'Click a joint · Drag to orbit · Scroll to zoom':'Drag to orbit · Right drag to pan · Scroll to zoom';
  showDisplay();drawStance();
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
const rotationInputs=fieldset('rotationFields',['Pitch · X','Yaw · Y','Roll · Z'],5,-180,180,(i,v)=>edit(()=>{state.rotation_deg[i]=v;state.pins={}}));
const translationInputs=fieldset('translationFields',['X · lateral','Y · vertical','Z · length'],1,-500,500,(i,v)=>edit(()=>{state.translation_m[i]=v/100;state.pins={}}));
const jointInputs=fieldset('jointFields',['Local X','Local Y','Local Z'],5,-180,180,(i,v)=>edit(()=>{
  if(activeJoint<0)return;
  const a=state.joints[activeJoint]||[0,0,0];a[i]=v;
  if(a.every(x=>x===0))delete state.joints[activeJoint];else state.joints[activeJoint]=a;
}));
function syncControls(){
  const ready=!!model&&!saving,editable=ready&&!showingSource;
  $('transferPose').disabled=!ready||!trial?.canonical||!$('transferDriver').value;
  for(const id of ['saveRevision','exportGLB','resetAlignment','pitchMinus','pitchPlus','baseSource','baseDefault','resetAll','jointSearch','jointSelect','resetJoints','supportHeight','xray'])$(id).disabled=!editable;
  $('compare').disabled=!ready;$('compare').textContent=showingSource?'Show edited':'Show source';$('compare').classList.toggle('selected',showingSource);
  $('metric').disabled=!editable||!basis();
  $('calibrate').disabled=!editable||!['standing','canonical'].includes(pose?.id);
  $('resetCalibration').disabled=!editable||!['standing','canonical'].includes(pose?.id)||!labData?.calibration;
  $('loadCalibrationPose').disabled=$('resetCalibration').disabled;
  $('snap').disabled=!editable||state?.support.mode==='none';
  $('resetJoint').disabled=!editable||activeJoint<0;
  document.querySelectorAll('[data-support]').forEach(b=>{b.disabled=!editable;b.classList.toggle('selected',b.dataset.support===state?.support.mode)});
  if(!state){syncBody();for(const id of ['stanceDefaults','captureContacts','clearContacts','friction','stanceDepth','stanceAssist','checkStance','solveStance','wallZ','engagementProfile'])$(id).disabled=true;$('stanceContacts').replaceChildren();$('engagementControls').replaceChildren();return}
  $('metric').checked=state.metric;
  rotationInputs.forEach((n,i)=>{n.disabled=!editable;n.value=rounded(state.rotation_deg[i],3)});
  translationInputs.forEach((n,i)=>{n.disabled=!editable;n.value=rounded(state.translation_m[i]*100,3)});
  jointInputs.forEach((n,i)=>{n.disabled=!editable||activeJoint<0;n.value=state.joints[activeJoint]?.[i]??0});
  $('wallControl').hidden=state.support.mode!=='wall';$('wallZ').value=(state.support.wall_z_m??.65)*100;$('wallZ').disabled=!editable;
  $('tableControls').hidden=!['table','bed','chair'].includes(state.support.mode);
  $('placeAnchor').disabled=!editable||['none','wall'].includes(state.support.mode)||!state.metric||!basis();
  $('tableSize').textContent=labData?cm(supportDimensions().length_m)+' × '+cm(supportDimensions().width_m):'';
  $('tableSource').textContent=state.support.mode==='table'?labData?.table.source+' · Head at +Z.':'Generic local support proxy; not a scene object.';
  syncBody();syncStance();
  $('supportHeight').value=rounded(state.support.height_m*100,3);$('xray').checked=state.support.xray;
  $('baseSource').classList.toggle('selected',state.pose_base==='source');
  $('baseDefault').classList.toggle('selected',state.pose_base==='default');
}
function edit(fn,{fit=false}={}){
  if(!model||showingSource||saving)return;
  remember();fn();setDirty(true);syncControls();refreshJointList();apply({fit});
}
$('pitchMinus').onclick=()=>edit(()=>{state.rotation_deg[0]=clamp(state.rotation_deg[0]-5,-180,180);state.pins={}});
$('pitchPlus').onclick=()=>edit(()=>{state.rotation_deg[0]=clamp(state.rotation_deg[0]+5,-180,180);state.pins={}});
$('resetAlignment').onclick=()=>edit(()=>{state.rotation_deg=[0,0,0];state.translation_m=[0,0,0];state.pins={}},{fit:true});
$('resetAll').onclick=()=>{if(!model||!canLeave())return;showingSource=false;state=freshState(labData.table.height_m);state.rig={...model.rig};state.pins={};history=[];future=[];loadedRevision=null;setDirty(false);refreshRevisions();syncControls();refreshJointList();apply({fit:true});message('Restored original pose.')};
$('baseSource').onclick=()=>edit(()=>{state.pose_base='source';state.pins={}},{fit:true});
$('baseDefault').onclick=()=>edit(()=>{state.pose_base='default';state.pins={}},{fit:true});
$('metric').onchange=()=>edit(()=>{state.metric=$('metric').checked;state.pins={}},{fit:true});
document.querySelectorAll('[data-support]').forEach(b=>b.onclick=()=>edit(()=>{state.support.mode=b.dataset.support;state.support.height_m=({table:labData.table.height_m,bed:.55,chair:.45,floor:.1,wall:.1,none:labData.table.height_m})[b.dataset.support];state.pins={};state.stance=S.settings(state.support.mode)},{fit:true}));
$('wallZ').onchange=()=>{const n=$('wallZ').valueAsNumber;if(Number.isFinite(n))edit(()=>{state.support.wall_z_m=clamp(n/100,-2,2);state.pins={}},{fit:true})};
$('supportHeight').onchange=()=>{const v=$('supportHeight').valueAsNumber;if(Number.isFinite(v))edit(()=>state.support.height_m=clamp(v/100,.1,2));else syncControls()};
$('xray').onchange=()=>edit(()=>state.support.xray=$('xray').checked);
$('snap').onclick=()=>{
  if(!model||model.current.gap===null){message('No body vertices over the selected support.',true);return}
  const y=state.translation_m[1]-model.current.gap;
  if(Math.abs(y)>5){message('Snap would exceed the placement range.',true);return}
  edit(()=>{state.translation_m[1]=rounded(y,6);state.pins={}},{fit:true});message('Lowest vertex over support aligned. Inspect the torso, limbs and face opening for remaining gaps.');
};
$('jointSearch').oninput=refreshJointList;
$('jointSelect').onchange=()=>setJoint($('jointSelect').value===''?-1:Number($('jointSelect').value));
$('resetJoint').onclick=()=>edit(()=>delete state.joints[activeJoint]);
$('resetJoints').onclick=()=>edit(()=>state.joints={});
$('compare').onclick=()=>{if(!model)return;showingSource=!showingSource;syncControls();apply();message(showingSource?'Showing the uncorrected reconstruction at the same placement and scale.':'Showing edited pose.')};
let pointerStart;
renderer.domElement.addEventListener('pointerdown',e=>{pointerStart=[e.clientX,e.clientY,e.button]});
renderer.domElement.addEventListener('pointerup',e=>{
  if((activePanel!=='joint'&&!(activePanel==='pose'&&mappingRole))||!markers?.visible||!camera||!pointerStart||pointerStart[2]!==0||Math.hypot(e.clientX-pointerStart[0],e.clientY-pointerStart[1])>5)return;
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
  state=copy(r.state);model.rig=state.rig??R.detectRig(model.bones);history=[];future=[];refreshMapping();showingSource=false;loadedRevision=r.id;setDirty(false);syncControls();refreshJointList();refreshRevisions();apply({fit:true});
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
  if(!model||showingSource||!['standing','canonical'].includes(pose.id))return;
  const s=factor(),dims=model.current.bounds.getSize(new THREE.Vector3()).divideScalar(s);
  if(dims.y<=Math.max(dims.x,dims.z)){message('The standing pose is not plausibly upright.',true);return}
  if(!confirm('Use this corrected standing vertical height ('+cm(dims.y)+') to set the scale for '+(pose.id==='canonical'?'the canonical body':'the original reconstructions')+'? Confirm the head, spine and knees are in a natural upright stance.'))return;
  saveOperation(async()=>{
    const data=await labRequest({action:'calibration',confirmed:true,raw_extents_m:dims.toArray()});
    labData.calibration=data.calibration;state.metric=true;setDirty(true);apply({fit:true});message('Shared height calibration saved. Save a pose revision to retain this standing correction.');
  });
};
$('loadCalibrationPose').onclick=()=>{
  if(!model||!labData?.calibration||!['standing','canonical'].includes(pose.id)||!canLeave())return;
  const saved=copy(labData.calibration.state);
  if(!saved||Object.keys(saved.joints||{}).some(i=>!model.bones[Number(i)])){message('Calibration posture does not match this rig.',true);return}
  state=saved;model.rig=state.rig??R.detectRig(model.bones);refreshMapping();state.metric=true;loadedRevision=null;setDirty(true);syncControls();refreshJointList();refreshRevisions();apply({fit:true});
  message('Loaded the standing posture used for shared calibration.');
};
$('resetCalibration').onclick=()=>{
  if(!model||!confirm('Reset to the unedited standing height for '+(pose.id==='canonical'?'the canonical body':'the original reconstructions')+'?'))return;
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
  state=null;labData=null;history=[];future=[];loadedRevision=null;showingSource=false;activeJoint=-1;mappingRole=null;$('rigReportText').hidden=true;$('rigReport').textContent='Copy rig diagnostics';setDirty(false);
  refreshLists();refreshTransfer();references();removeModel();syncControls();refreshRevisions();message();
  $('title').textContent=trial.id+' · '+(p.label||caps(p.id));$('subtitle').textContent='Loading posed body geometry…';
  $('poseInfo').textContent=p.label||caps(p.id);$('fileSize').textContent=(p.bytes/1048576).toFixed(1)+' MB';
  ['dimX','dimY','dimZ','joints','scale','clearance','heightBasis'].forEach(id=>$(id).textContent='—');
  status('Loading '+p.id+' model…','Decoding and evaluating the skinned geometry locally.');
  let data=null;
  try{
    const resp=await fetch('/api/character-lab?'+new URLSearchParams({trial:activeTrial.id,pose:p.id}));
    const lab=await resp.json();if(!resp.ok)throw Error(lab.error||'Lab configuration unavailable');
    data=await readModel(p);if(token!==selection){dispose(data.root);return}
    if(['standing','canonical'].includes(p.id))standingBounds=data.raw.y>Math.max(data.raw.x,data.raw.z)?data.raw.clone():null;
    else {
      standingBounds=null;
      const stand=activeTrial.models.find(x=>x.id===(canonicalFamily(p.id)?'canonical':'standing'));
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
    const inspection=R.inspectMhr(data.bones);model={...data,group,anchor,profile:inspection.profile,rigInspection:inspection};labData=lab;state=freshState(lab.table.height_m);model.rig=R.detectRig(model.bones);state.rig={...model.rig};state.pins={};
    bodyMarkers=new THREE.Group();const bg=new THREE.SphereGeometry(.019,14,10);
    R.roles.forEach(role=>{const m=new THREE.Mesh(bg,new THREE.MeshBasicMaterial({color:0x55cdb5,depthTest:false,depthWrite:false}));m.userData.role=role;m.renderOrder=23;bodyMarkers.add(m)});
    scene.add(bodyMarkers);refreshMapping();refreshPresets();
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
  choosePose(t.models.find(p=>p.id===t.preferred_pose)||t.models.find(p=>p.id==='standing')||t.models[0]);
}
async function refreshCatalog(){
  if(!canLeave())return;
  try{
    const res=await fetch('/api/characters');if(!res.ok)throw Error('Catalog unavailable');
    catalogData=await res.json();$('root').textContent=catalogData.root;
    $('catalogMessage').textContent=catalogData.skipped.map(t=>t.name+': '+t.error).join(' · ');
    if(!catalogData.trials.length){++selection;removeModel();trial=pose=null;state=null;setDirty(false);refreshLists();refreshTransfer();references();syncControls();status('No character trials found','Put trial directories containing manifest.json and GLBs under the displayed root.');return}
    selectTrial(catalogData.trials.find(t=>t.id===trial?.id)||catalogData.trials.at(-1));
  }catch(e){status('Could not read local trials',e.message)}
}
$('refresh').onclick=refreshCatalog;
$('transferPose').onclick=()=>{
  if(!model||!trial?.canonical||!canLeave())return;
  const driver_pose=$('transferDriver').value;
  if(!driver_pose)return;
  saveOperation(async()=>{
    $('transferNote').textContent='Transferring joint rotations locally…';
    try{
      const result=await labRequest({action:'transfer_pose',driver_pose,canonical_sha256:trial.canonical.sha256});
      const res=await fetch('/api/characters');if(!res.ok)throw Error('Pose saved; refresh the trial catalog.');
      catalogData=await res.json();
      trial=catalogData.trials.find(t=>t.id===trial.id);
      const next=trial.models.find(p=>p.id===result.pose);
      if(!next)throw Error('Transferred pose is not available in the catalog.');
      await choosePose(next);
      message('Transferred '+caps(driver_pose)+' onto the canonical body. Driver orientation retained; use Place / Stance to refine contact.');
    }catch(e){$('transferNote').textContent=e.message;throw e}
  });
};
for(const id of ['mesh','skeleton','grid'])$(id).onchange=showDisplay;
for(const id of ['wire','solid'])$(id).onclick=()=>{$('wire').classList.toggle('selected',id==='wire');$('solid').classList.toggle('selected',id==='solid');showDisplay()};
document.querySelectorAll('[data-view]').forEach(b=>b.onclick=()=>setView(b.dataset.view));
$('fit').onclick=()=>setView(view);
// Semantic posing and local pose library.
function remember(){history.push(copy(state));if(history.length>50)history.shift();future=[]}
function restoreEdit(s){state=s;model.rig=state.rig??R.detectRig(model.bones);refreshMapping();syncControls();refreshJointList();setDirty(true);apply()}
$('undo').onclick=()=>{if(!history.length||!model)return;future.push(copy(state));restoreEdit(history.pop())};
$('redo').onclick=()=>{if(!future.length||!model)return;history.push(copy(state));restoreEdit(future.pop())};
function syncMappingPick(){
  const ready=!!model&&!showingSource&&!saving;
  $('mappingPick').hidden=!mappingRole||!ready;
  if(mappingRole&&ready){
    const mapped=Object.entries(model.rig).find(([role,i])=>role!==mappingRole&&i===activeJoint);
    $('mappingCandidate').textContent=R.label(mappingRole)+' → '+(activeJoint<0?'Click a joint in the viewport':boneLabel(activeJoint))+(mapped?' (already '+R.label(mapped[0])+')':'');
    $('assignJoint').disabled=activeJoint<0||!!mapped||model.rig[mappingRole]===activeJoint;
    $('viewHelp').textContent='Click a joint to inspect · Drag empty space to orbit';
  }else if(activePanel==='pose')$('viewHelp').textContent='Drag a control point · Empty space orbits';
  for(const b of $('rigMapping').querySelectorAll('button')){b.disabled=!ready;b.classList.toggle('selected',b.dataset.role===mappingRole)}
}
function pickRole(role){
  mappingRole=role;setJoint(model.rig[role]??-1);showDisplay();
}
function closeMappingPick(){mappingRole=null;syncMappingPick();showDisplay()}
$('mappingDetails').ontoggle=()=>{if(!$('mappingDetails').open)closeMappingPick()};
$('closePick').onclick=closeMappingPick;
function assignRole(role,i){
  const duplicate=Object.entries(model.rig).find(([k,v])=>k!==role&&v===i);
  if(i>=0&&duplicate){message('Joint is already assigned to '+R.label(duplicate[0])+'. Clear that role first.',true);refreshMapping();syncBody();return}
  edit(()=>{const m={...model.rig};if(i<0)delete m[role];else m[role]=i;model.rig=m;state.rig={...m};state.pins={};refreshMapping()});
}
$('assignJoint').onclick=()=>{if(mappingRole&&activeJoint>=0)assignRole(mappingRole,activeJoint)};
function refreshMapping(){
  if(!model){$('rigMapping').replaceChildren();return}const fields=[];
  for(const role of R.roles){
    const l=document.createElement('div');l.className='mapping-row';
    const locate=document.createElement('button');locate.type='button';locate.className='small';locate.textContent=R.label(role);locate.dataset.role=role;locate.title='Locate or pick '+R.label(role);locate.onclick=()=>pickRole(role);
    const sel=document.createElement('select');sel.setAttribute('aria-label',R.label(role));
    sel.add(new Option('Unmapped',''));model.bones.forEach((b,i)=>sel.add(new Option(boneLabel(i),String(i))));
    sel.value=model.rig[role]??'';sel.onchange=()=>{mappingRole=role;setJoint(sel.value===''?-1:Number(sel.value));assignRole(role,activeJoint)};
    l.append(locate,sel);fields.push(l)
  }
  $('rigMapping').replaceChildren(...fields);
  const prev=$('bodyControl').value;$('bodyControl').replaceChildren(...R.roles.filter(k=>R.boneFor(model,k)).map(k=>new Option(R.label(k),k)));
  if(R.boneFor(model,prev))$('bodyControl').value=prev;else if(R.boneFor(model,'left_hand'))$('bodyControl').value='left_hand';
  syncMappingPick();
}
$('autoMap').onclick=()=>{
  if(!model||showingSource||saving)return;
  const inspection=R.inspectMhr(model.bones),next=R.detectRig(model.bones);
  model.profile=inspection.profile;model.rigInspection=inspection;
  if(!Object.keys(next).length){syncBody();return}
  if(R.roles.every(role=>model.rig[role]===next[role])){syncBody();return}
  edit(()=>{mappingRole=null;model.rig=next;state.rig={...next};state.pins={};refreshMapping()});
};
$('rigReport').onclick=async()=>{
  if(!model)return;
  const report=JSON.stringify(R.rigDiagnostics(model.bones),null,2);
  const output=$('rigReportText');output.value=report;
  try{await navigator.clipboard.writeText(report);$('rigReport').textContent='Diagnostics copied';}
  catch(e){output.hidden=false;output.focus();output.select();$('rigReport').textContent='Select and copy diagnostics';}
};
function syncBody(){
  const ready=!!model&&!showingSource&&!saving,role=$('bodyControl').value,has=ready&&!!R.boneFor(model,role);
  $('rigStatus').textContent=model?(model.profile?model.profile.kind+' · ':'')+Object.keys(model.rig).length+' / '+R.roles.length+' anatomical controls mapped':'No character loaded';
  const count=Object.keys(model?.rig??{}).length;
  const diagnostic=model?.rigInspection;
  $('rigStatus').classList.toggle('error',!!model&&!count);
  $('mappingStatus').textContent=model?(model.profile?diagnostic.reason:count?count+' controls mapped by name or manually.':diagnostic?.reason||'No recognized rig.'): '';
  $('mappingStatus').classList.toggle('error',!!model&&!count);
  $('rigReport').hidden=!model||!!model.profile;
  if(model?.profile||!model)$('rigReportText').hidden=true;
  $('bodyControl').disabled=!ready||!count;$('undo').disabled=!ready||!history.length;$('redo').disabled=!ready||!future.length;
  $('autoMap').disabled=!ready;$('importPresets').disabled=!ready;$('exportPresets').disabled=!ready;$('savePreset').disabled=!ready||!Object.keys(model.rig).length;
  $('copyMirror').disabled=!has||!R.chainFor(model,role)||!R.chainFor(model,R.counterpart(role)??'');
  $('pinControl').disabled=!has||!R.chainFor(model,role);$('clearPins').disabled=!ready||!Object.keys(state?.pins??{}).length;
  $('pinControl').textContent=state?.pins?.[role]?'Unpin':'Pin control';
  $('pinNote').textContent=Object.keys(state?.pins??{}).map(R.label).join(', ')||'No pinned hands or feet';
  for(const b of $('bodyMoves').children)b.disabled=!has||(!R.chainFor(model,role)&&!/(elbow|knee|hip)/.test(role))||!!state?.pins?.[role];
  for(const b of $('bodyRotations').children)b.disabled=!has;
  for(const s of $('rigMapping').querySelectorAll('select'))s.disabled=!ready;
  syncMappingPick();
  for(const b of $('presetList').querySelectorAll('button'))b.disabled=!ready;
}
function satisfyPins(skip=null){
  for(const [key,p] of Object.entries(state.pins??{})){if(key===skip)continue;const c=R.chainFor(model,key);if(c)R.solveLimb(c,new THREE.Vector3(...p))}
}
function commitRig(){R.recordOffsets(model,state);state.rig={...model.rig};setDirty(true);if(drag){clearStance();updateMarkers();render();return}syncControls();refreshJointList();apply()}
function moveBody(role,target,mirror=$('mirror').checked){
  const b=R.boneFor(model,role);if(!b||state.pins?.[role])return;
  let chain=R.chainFor(model,role);
  if(chain)R.solveLimb(chain,target);
  else if(/elbow|knee/.test(role)){
    const end=role.replace('elbow','hand').replace('knee','foot');chain=R.chainFor(model,end);
    if(chain)R.solveLimb(chain,R.pos(chain[2]),target);
  }else if(role==='hip'){
    const delta=target.clone().sub(R.pos(b));state.translation_m=state.translation_m.map((x,i)=>clamp(x+delta.getComponent(i),-5,5));model.group.position.add(delta);model.group.updateMatrixWorld(true);
  }
  const other=R.counterpart(role),m=mirror&&other?R.mirrorPoint(model,target):null;
  if(m&&!state.pins?.[other]){
    const oc=R.chainFor(model,other);if(oc)R.solveLimb(oc,m,chain?R.mirrorPoint(model,R.pos(chain[1])):null);
    else if(/elbow|knee/.test(other)){const cc=R.chainFor(model,other.replace('elbow','hand').replace('knee','foot'));if(cc)R.solveLimb(cc,R.pos(cc[2]),m)}
  }
  satisfyPins(role);commitRig();
}
$('bodyControl').onchange=()=>{syncBody();updateMarkers();render()};
for(const [axis,sign,name] of [['x',1,'Left'],['x',-1,'Right'],['y',1,'Headwards'],['y',-1,'Footwards'],['z',1,'Forward'],['z',-1,'Back']]){
  $('bodyMoves').append(button(name,null,false,()=>{const role=$('bodyControl').value,b=R.boneFor(model,role),f=R.bodyFrame(model);if(!b||!f)return;remember();moveBody(role,R.pos(b).addScaledVector(f[axis],sign*clamp(Number($('bodyStep').value)||5,1,30)/100))}));
}
for(const [axis,sign,name] of [['x',1,'Bend +'],['x',-1,'Bend −'],['y',1,'Twist +'],['y',-1,'Twist −'],['z',1,'Out +'],['z',-1,'Out −']]){
  $('bodyRotations').append(button(name,null,false,()=>{const role=$('bodyControl').value,b=R.boneFor(model,role),f=R.bodyFrame(model);if(!b||!f)return;remember();R.rotateWorld(b,new THREE.Quaternion().setFromAxisAngle(f[axis],sign*Math.PI/36));
    const other=$('mirror').checked&&R.counterpart(role),ob=other&&R.boneFor(model,other);if(ob){const v=R.mirrorVector(model,f[axis]);if(v)R.rotateWorld(ob,new THREE.Quaternion().setFromAxisAngle(v,-sign*Math.PI/36))}satisfyPins();commitRig()}));
}
$('pinControl').onclick=()=>edit(()=>{const k=$('bodyControl').value,b=R.boneFor(model,k);state.pins??={};if(state.pins[k])delete state.pins[k];else if(b)state.pins[k]=R.pos(b).toArray()});
$('clearPins').onclick=()=>edit(()=>state.pins={});
$('copyMirror').onclick=()=>{const role=$('bodyControl').value,other=R.counterpart(role),c=R.chainFor(model,role),d=other&&R.chainFor(model,other);if(!c||!d||state.pins?.[other])return;const target=R.mirrorPoint(model,R.pos(c[2])),pole=R.mirrorPoint(model,R.pos(c[1]));if(!target||!pole)return;remember();R.solveLimb(d,target,pole);satisfyPins(other);commitRig()};
function rayFor(e){const rect=renderer.domElement.getBoundingClientRect(),r=new THREE.Raycaster();r.setFromCamera(new THREE.Vector2((e.clientX-rect.left)/rect.width*2-1,1-(e.clientY-rect.top)/rect.height*2),camera);return r}
renderer.domElement.addEventListener('pointerdown',e=>{
  if(e.button!==0||activePanel!=='pose'||!model||showingSource||!bodyMarkers?.visible)return;
  const r=rayFor(e),hit=r.intersectObjects(bodyMarkers.children.filter(m=>m.visible),false)[0];if(!hit)return;
  const role=hit.object.userData.role;$('bodyControl').value=role;syncBody();updateMarkers();render();
  e.stopImmediatePropagation();e.preventDefault();
  if(state.pins?.[role]||(!R.chainFor(model,role)&&!/(elbow|knee|hip)/.test(role)))return;
  const b=R.boneFor(model,role),point=R.pos(b),plane=new THREE.Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(new THREE.Vector3()),point),start=r.ray.intersectPlane(plane,new THREE.Vector3());
  if(!start)return;remember();drag={role,plane,offset:point.sub(start),pointer:e.pointerId};controls.enabled=false;renderer.domElement.setPointerCapture(e.pointerId);
},true);
renderer.domElement.addEventListener('pointermove',e=>{if(!drag||e.pointerId!==drag.pointer)return;e.stopImmediatePropagation();const p=rayFor(e).ray.intersectPlane(drag.plane,new THREE.Vector3());if(p)moveBody(drag.role,p.add(drag.offset))},true);
function endDrag(e){if(!drag||e.pointerId!==drag.pointer)return;drag=null;controls.enabled=true;syncControls();refreshJointList();apply();if(renderer.domElement.hasPointerCapture(e.pointerId))renderer.domElement.releasePointerCapture(e.pointerId);e.stopImmediatePropagation()}
for(const k of ['pointerup','pointercancel','lostpointercapture'])renderer.domElement.addEventListener(k,endDrag,true);
function setGlobalRotation(){state.rotation_deg=[model.group.rotation.x,model.group.rotation.y,model.group.rotation.z].map(v=>clamp(THREE.MathUtils.radToDeg(v),-180,180))}
function refreshPresets(){
  const rows=[];
  for(const [name,t] of Object.entries(R.templates))rows.push(button(name,'Pose seed',false,()=>{
    if(!model)return;const scope=$('poseScope').value,blend=Number($('poseBlend').value)/100;
    if(scope==='head'){message('Head-only requires a saved pose.',true);return}remember();
    if(!R.seedPose(model,t,scope,blend)){history.pop();message('Map hips, head, shoulders and limb chains first.',true);return}
    if(scope==='all'&&blend===1&&R.alignOrientation(model,t.orientation))setGlobalRotation();state.pins={};commitRig();message('Applied pose seed; inspect orientation and adjust contacts.');
  }));
  for(const p of labData?.presets??[])rows.push(button(p.name,'Saved pose',false,()=>{
    remember();const scope=$('poseScope').value,blend=Number($('poseBlend').value)/100,n=R.applyPreset(model,p.bones,scope,blend);
    if(!n){history.pop();message('No compatible semantic bone names in this rig.',true);return}
    if(scope==='all'&&blend===1){if(p.frame&&R.alignToFrame(model,p.frame))setGlobalRotation();else{state.rotation_deg=p.orientation;model.group.rotation.set(...state.rotation_deg.map(THREE.MathUtils.degToRad),'YXZ')}}state.pins={};commitRig();message('Applied '+n+' compatible controls; verify rest-axis compatibility.');
  }));$('presetList').replaceChildren(...rows);
}
$('exportPresets').onclick=()=>{const blob=new Blob([JSON.stringify(labData?.presets??[],null,2)],{type:'application/json'});const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='frame-studio-poses.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),10000)};
$('importPresets').onchange=()=>{const file=$('importPresets').files[0];$('importPresets').value='';if(!file||!model)return;saveOperation(async()=>{if(file.size>1024*1024)throw Error('Pose library file too large');const rows=JSON.parse(await file.text());if(!Array.isArray(rows)||rows.length>100)throw Error('Expected up to 100 native pose presets');let count=0;try{for(const preset of rows){const data=await labRequest({action:'preset',preset});labData.presets.push(data.preset);count++}}finally{refreshPresets();message('Imported '+count+' presets.')}})};
$('poseBlend').oninput=()=>$('blendValue').textContent=$('poseBlend').value+'%';
$('savePreset').onclick=()=>{const name=prompt('Name for shared pose preset');if(!name?.trim())return;saveOperation(async()=>{const data=await labRequest({action:'preset',preset:{name,bones:R.capturePreset(model),orientation:state.rotation_deg,frame:R.frameOrientation(model)}});labData.presets.push(data.preset);refreshPresets();message('Saved reusable pose locally.')})};
$('placeAnchor').onclick=()=>{
  if(!model||!state.metric||!basis())return;const anchor=$('placementAnchor').value,orientation=$('placementOrientation').value,mode=state.support.mode;
  const b=R.boneFor(model,anchor==='head'?'head':'hip');if(!b){message('Map the selected anchor joint first.',true);return}
  remember();if(orientation!=='keep'&&!R.alignOrientation(model,orientation)){history.pop();message('Map hips, head and shoulders first.',true);return}setGlobalRotation();
  const d=supportDimensions(),p=R.pos(b),z=anchor==='head'&&mode==='table'?d.length_m/2-d.head_section_m/2:0;
  const delta=new THREE.Vector3(-p.x,0,z-p.z);state.translation_m=state.translation_m.map((x,i)=>clamp(x+delta.getComponent(i),-5,5));state.pins={};apply();
  if(model.current.gap!==null)state.translation_m[1]=clamp(state.translation_m[1]-model.current.gap,-5,5);
  commitRig();setView(view);message('Aligned anchor and lowest overlapping vertex. This is geometric placement, not gravity settling.');
};
// Surface-relative static contact preview. All changes live in normal pose revisions.
function stanceConfig(){return state?.stance??S.settings(state?.support.mode)}
function stanceReady(){return !!model&&!showingSource&&!saving&&state?.metric&&!!basis()&&state.support.mode!=='none'}
function clearStance(){
  stanceReport=null;if(stanceViz){scene.remove(stanceViz);dispose(stanceViz);stanceViz=null}
  $('stanceResult').textContent='Check a pose to inspect support.';$('stanceResult').className='stance-result';
  $('stanceMetrics').replaceChildren();$('stanceRows').replaceChildren();$('effortRows').replaceChildren();$('changesRows').replaceChildren();$('effortSection').hidden=true;$('changesSection').hidden=true;
}
function syncStance(){
  const cfg=stanceConfig(),ready=stanceReady();
  for(const id of ['stanceDefaults','captureContacts','clearContacts','friction','stanceDepth','stanceAssist','checkStance','solveStance'])$(id).disabled=!ready;
  $('friction').value=cfg.friction;$('frictionValue').textContent=cfg.friction.toFixed(2);
  $('stanceDepth').value=cfg.depth_m*100;$('stanceAssist').checked=cfg.assist;
  $('anchorNote').textContent=Object.keys(cfg.targets).length+' captured anchors · surface-relative';
  const options=state.support.mode==='none'?[]:S.surfaces(state.support,supportDimensions()).map(p=>p.id);
  const rows=[];
  for(const role of S.contactRoles){
    const l=document.createElement('label');l.textContent=R.label(role);
    const sel=document.createElement('select');sel.setAttribute('aria-label',R.label(role)+' support');
    for(const [name,value] of [['Off',''],...options.map(s=>[s==='pad'?'Pad / seat':caps(s),s])])sel.add(new Option(name,value));
    sel.value=cfg.contacts[role]??'';sel.disabled=!ready||!R.boneFor(model,role);
    sel.onchange=()=>edit(()=>{state.stance=copy(stanceConfig());if(sel.value)state.stance.contacts[role]=sel.value;else delete state.stance.contacts[role];delete state.stance.targets[role]});
    l.append(sel);rows.push(l);
  }
  $('stanceContacts').replaceChildren(...rows);
  const e=S.engagement(cfg),controls=[];
  const matched=Object.entries(S.profiles).find(([_,p])=>Object.keys(p).every(k=>p[k]===e[k]));
  $('engagementProfile').value=matched?.[0]??'custom';$('engagementProfile').disabled=!ready;
  for(const [region,name] of Object.entries({neck:'Head & neck',core:'Core & spine',arms:'Arms & shoulders',legs:'Hips & legs'})){
    const label=document.createElement('label'),val=document.createElement('span'),input=document.createElement('input');
    label.className='field-title';label.textContent=name;label.htmlFor='engage-'+region;val.textContent=Math.round(e[region]*100)+'%';label.append(val);
    input.id='engage-'+region;input.type='range';input.min=0;input.max=100;input.step=5;input.value=Math.round(e[region]*100);input.disabled=!ready;
    input.oninput=()=>val.textContent=input.value+'%';
    input.onchange=()=>edit(()=>{state.stance=copy(stanceConfig());state.stance.engagement={...S.engagement(state.stance),[region]:Number(input.value)/100}});
    controls.push(label,input);
  }
  $('engagementControls').replaceChildren(...controls);
}
function drawStance(){
  if(stanceViz){scene.remove(stanceViz);dispose(stanceViz);stanceViz=null}
  if(!model||showingSource||activePanel!=='stance'||!$('stanceOverlay').checked)return;
  stanceViz=new THREE.Group();
  function dot(p,color,r=.012){const m=new THREE.Mesh(new THREE.SphereGeometry(r,12,8),new THREE.MeshBasicMaterial({color,depthTest:false,depthWrite:false}));m.position.copy(p);m.renderOrder=30;stanceViz.add(m)}
  function line(pts,color){if(pts.length<2)return;const l=new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts),new THREE.LineBasicMaterial({color,depthTest:false,depthWrite:false}));l.renderOrder=29;stanceViz.add(l)}
  const cfg=stanceConfig(),planes=S.surfaces(state.support,supportDimensions());
  for(const t of Object.values(cfg.targets)){const s=planes.find(p=>p.id===t.surface);if(s)dot(S.surfacePoint(s,t.uv),0x79b4fc,.016)}
  if(stanceReport){
    for(const p of stanceReport.points)dot(p.point,0x69d5b7);
    const c=stanceReport.com;if(c){dot(c,0xf1bc70,.023);line([c,new THREE.Vector3(c.x,0,c.z)],0xf1bc70)}
    // Horizontal support hull is projected to floor, including elevated pads.
    const poly=stanceReport.poly.map(p=>new THREE.Vector3(p[0],.004,p[1]));if(poly.length>2)line([...poly,poly[0]],0x69d5b7);
  }
  scene.add(stanceViz);render();
}
function showStance(r,caption,overlay=true,passed=r.ok){
  stanceReport=overlay?r:null;
  const el=$('stanceResult');el.textContent=caption;el.className='stance-result '+(passed?'ok':'warn');
  const rows=[['Force residual',(r.eq.force*100).toFixed(1)+'% BW'],['Moment residual',(r.eq.moment*100).toFixed(2)+'% BW·m'],['Max plane overlap',cm(r.penetration)],['Anchor drift',cm(r.targetDrift)],['Horizontal margin (proj.)',r.margin===null?'—':cm(r.margin)]];
  $('stanceMetrics').replaceChildren(...rows.flatMap(([k,val])=>{const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=k;dd.textContent=val;return [dt,dd]}));
  $('stanceRows').replaceChildren(...Object.entries(stanceConfig().contacts).map(([role,id])=>{const div=document.createElement('div'),a=document.createElement('span'),b=document.createElement('span'),e=r.byRole[role];a.textContent=R.label(role)+' · '+id;b.textContent=e?.count?'Contact · '+Math.round((r.normalLoads[role]??0)*100)+'% BW normal':Number.isFinite(e?.gap)?cm(e.gap)+' gap':'Off surface';b.className=e?.count?'ok':'warn';div.append(a,b);return div}));
  function detailRows(id,section,entries,formatter){
    $(section).hidden=!entries.length;
    $(id).replaceChildren(...entries.map(([key,value])=>{const row=document.createElement('div'),a=document.createElement('span'),b=document.createElement('span');a.textContent=R.label(key);b.textContent=formatter(value);row.append(a,b);return row}));
  }
  detailRows('effortRows','effortSection',r.ok?Object.entries(r.effort??{}):[],x=>x.toFixed(3)+' BW·m');
  detailRows('changesRows','changesSection',Object.entries(r.changes??{}),x=>x.toFixed(1)+'° RMS');
  drawStance();
}
$('engagementProfile').onchange=()=>{const profile=S.profiles[$('engagementProfile').value];if(profile)edit(()=>{state.stance=copy(stanceConfig());state.stance.engagement={...profile}})};
$('stanceDefaults').onclick=()=>edit(()=>{state.stance=S.settings(state.support.mode)});
$('clearContacts').onclick=()=>edit(()=>{state.stance=copy(stanceConfig());state.stance.targets={}});
$('captureContacts').onclick=()=>{
  if(!stanceReady())return;const targets=S.capture(model,state.support,supportDimensions(),stanceConfig());
  edit(()=>{state.stance=copy(stanceConfig());state.stance.targets=targets});message('Captured '+Object.keys(targets).length+' surface anchor(s).');
};
for(const [id,key,read] of [['friction','friction',()=>Number($('friction').value)],['stanceDepth','depth_m',()=>clamp($('stanceDepth').valueAsNumber/100,-.15,.15)],['stanceAssist','assist',()=>$('stanceAssist').checked]]){
  $(id).onchange=()=>{const val=read();if(typeof val==='number'&&!Number.isFinite(val))return;edit(()=>{state.stance=copy(stanceConfig());state.stance[key]=val})};
}
$('friction').oninput=()=>$('frictionValue').textContent=Number($('friction').value).toFixed(2);
$('stanceOverlay').onchange=drawStance;
$('checkStance').onclick=()=>{if(!stanceReady())return;try{const r=S.assess(model,state.support,supportDimensions(),stanceConfig());showStance(r,r.ok?'Static contact check passed':'Contact / equilibrium check not satisfied');}catch(e){message(e.message,true)}};
$('solveStance').onclick=()=>{
  if(!stanceReady())return;
  const cfg=copy(stanceConfig());
  // Existing semantic pins must also be respected: don't override them silently.
  if(Object.keys(state.pins??{}).length){message('Clear semantic pose pins before solving surface-relative contacts.',true);return}
  try{
    const r=S.solve(model,state.support,supportDimensions(),cfg);
    if(!r.applied){showStance(r.initial,'No feasible correction found. Original pose retained.',true,false);message('Try moving the body nearer the intended surfaces, adjusting the contact selection or reducing the height change.',true);return}
    if(r.candidates===0){showStance(r,'Static contact check passed · no correction needed');return}
    const translation=state.translation_m.map((x,i)=>x+r.delta.getComponent(i));
    if(translation.some(x=>Math.abs(x)>5)){apply();message('Correction exceeds placement range.',true);return}
    const next=copy(state);next.stance=copy(cfg);next.stance.depth_m=0;next.translation_m=translation;
    R.recordOffsets(model,next);next.rig={...model.rig};
    applyPose(model,next,factor(next.metric));
    const check=S.assess(model,next.support,supportDimensions(),cfg);
    if(!check.ok){apply();showStance(check,'Serialized correction did not satisfy contact checks; original retained.',false,false);return}
    remember();state=next;setDirty(true);syncControls();refreshJointList();apply();
    showStance({...check,changes:r.changes},'Static contact check passed · correction applied');message('Selected a feasible correction with regional posture preferences. Height change reset to zero for the next solve.');
  }catch(e){apply();message(e.message,true)}
};
syncControls();await refreshCatalog();
