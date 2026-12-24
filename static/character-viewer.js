import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';

const $=id=>document.getElementById(id);
let catalogData,trial,pose,model,standingBounds,selection=0,selectedReference=null;
let view='orbit',camera,controls,orthoHalf=1,helper;
const scene=new THREE.Scene();
scene.background=new THREE.Color(0x181d25);
const renderer=new THREE.WebGLRenderer({antialias:true});
renderer.setPixelRatio(Math.min(devicePixelRatio,2));
renderer.outputColorSpace=THREE.SRGBColorSpace;
renderer.toneMapping=THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure=1.2;
$('canvasHost').appendChild(renderer.domElement);
const fill=new THREE.HemisphereLight(0xe2ecff,0x57514b,2.0);
scene.add(fill);
for(const [pos,intensity,color] of [[[3,4,4],3.1,0xffe9d4],[[-3,2,-3],2.1,0xb8d8ff]]) {
  const light=new THREE.DirectionalLight(color,intensity); light.position.set(...pos);scene.add(light);
}
const grid=new THREE.Group();
for(const [divs,col,y] of [[40,0x343d49,-.002],[8,0x566570,-.001]]) {
  const g=new THREE.GridHelper(4,divs,col,col);g.position.y=y;grid.add(g);
}
scene.add(grid);
const loader=new GLTFLoader();
const caps=s=>s.charAt(0).toUpperCase()+s.slice(1);
const cm=n=>Number.isFinite(n)?(n*100).toFixed(1)+' cm':'—';
function status(title,detail='') {
  $('empty').hidden=!title;
  $('empty').querySelector('strong').textContent=title||'';
  $('empty').querySelector('span').textContent=detail;
}
function render(){if(camera)renderer.render(scene,camera)}
function resize() {
  const {clientWidth:w,clientHeight:h}=$('canvasHost');if(!w||!h)return;
  renderer.setSize(w,h,false);
  if(camera?.isPerspectiveCamera){camera.aspect=w/h;camera.updateProjectionMatrix()}
  if(camera?.isOrthographicCamera){camera.left=-orthoHalf*w/h;camera.right=orthoHalf*w/h;camera.top=orthoHalf;camera.bottom=-orthoHalf;camera.updateProjectionMatrix()}
  render();
}
new ResizeObserver(resize).observe($('canvasHost'));
function dispose(root) {
  const geometries=new Set(),materials=new Set(),textures=new Set();
  root.traverse(o=>{
    if(o.geometry)geometries.add(o.geometry);
    for(const m of [].concat(o.material||[])){
      materials.add(m);for(const v of Object.values(m))if(v?.isTexture)textures.add(v)
    }
    if(o.isSkinnedMesh)o.skeleton?.dispose();
  });
  geometries.forEach(g=>g.dispose());materials.forEach(m=>m.dispose());textures.forEach(t=>t.dispose());
}
function removeModel() {
  if(helper){scene.remove(helper);helper.geometry.dispose();helper.material.dispose();helper=null}
  if(model){scene.remove(model.group);dispose(model.group);model=null}
  render();
}
function checkGLB(buffer) {
  const d=new DataView(buffer);
  if(d.byteLength<20||d.getUint32(0,true)!==0x46546c67||d.getUint32(4,true)!==2||d.getUint32(8,true)!==d.byteLength||d.getUint32(16,true)!==0x4e4f534a)
    throw Error('Not a valid glTF 2.0 binary');
  const length=d.getUint32(12,true);
  if(length>buffer.byteLength-20)throw Error('Invalid GLB JSON chunk');
  const doc=JSON.parse(new TextDecoder().decode(new Uint8Array(buffer,20,length)));
  for(const item of [...(doc.buffers||[]),...(doc.images||[])])
    if(item.uri&&!/^data:/i.test(item.uri))throw Error('GLB must contain its own resources; external URLs are not loaded');
}
async function readModel(info) {
  const res=await fetch(info.url);if(!res.ok)throw Error('Failed to read '+info.id+' GLB ('+res.status+')');
  const buffer=await res.arrayBuffer();checkGLB(buffer);
  const gltf=await loader.parseAsync(buffer,'');
  const root=gltf.scene;
  // Sample the earliest frame of the first clip, matching the pilot's posed export.
  if(gltf.animations.length){
    const mixer=new THREE.AnimationMixer(root);
    const action=mixer.clipAction(gltf.animations[0]);
    action.play();mixer.setTime(0);
  }
  root.updateMatrixWorld(true);
  const skins=[],joints=new Set(),bounds=new THREE.Box3();
  root.traverse(o=>{if(o.isSkinnedMesh){skins.push(o);o.skeleton.bones.forEach(b=>joints.add(b));o.frustumCulled=false;}else if(o.isMesh){o.visible=false}});
  if(!skins.length){dispose(root);throw Error('This GLB has no skinned body mesh')}
  const v=new THREE.Vector3();
  for(const mesh of skins){
    for(let n=0;n<mesh.geometry.attributes.position.count;n++){
      mesh.getVertexPosition(n,v);v.applyMatrix4(mesh.matrixWorld);bounds.expandByPoint(v)
    }
  }
  const raw=bounds.getSize(new THREE.Vector3());
  if(![raw.x,raw.y,raw.z].every(x=>Number.isFinite(x)&&x>0)){dispose(root);throw Error('Invalid posed body bounds')}
  return {root,skins,bounds,raw,joints:joints.size,clips:gltf.animations.length};
}
function factor(){
  if(!$('metric').checked||!standingBounds)return 1;
  return trial.height_m/standingBounds.y;
}
function applyScale(){
  if(!model)return;
  const s=factor(),c=model.bounds.getCenter(new THREE.Vector3());
  model.group.scale.setScalar(s);
  // Center for inspection, placing the lowest body point on the display grid.
  // This translation is never written back to the character files.
  model.group.position.set(-c.x*s,-model.bounds.min.y*s,-c.z*s);
  model.group.updateMatrixWorld(true);
  const size=model.raw.clone().multiplyScalar(s);
  $('dimX').textContent=cm(size.x);$('dimY').textContent=cm(size.y);$('dimZ').textContent=cm(size.z);
  $('scale').textContent=s.toFixed(5)+'×';$('joints').textContent=model.joints;
  $('rawHeight').textContent=standingBounds?cm(standingBounds.y):'—';
  $('scaleNote').textContent=standingBounds
    ?'Same '+(trial.height_m/standingBounds.y).toFixed(5)+'× factor for every pose.'
    :'Standing model is absent or not upright; calibration unavailable.';
  $('measurementNote').textContent=($('metric').checked&&standingBounds?'Height-calibrated preview · ':'Raw glTF units · ')+'Posed mesh bounds, not anatomical measurements. Grid: 10 cm squares.';
  setView(view);
}
function showDisplay(){
  if(model)model.skins.forEach(m=>{m.visible=$('mesh').checked;for(const mat of [].concat(m.material)){mat.wireframe=$('wire').classList.contains('selected');mat.needsUpdate=true}});
  if(helper)helper.visible=$('skeleton').checked;
  grid.visible=$('grid').checked;render();
}
function setView(mode) {
  view=mode;
  document.querySelectorAll('[data-view]').forEach(b=>b.classList.toggle('selected',b.dataset.view===mode));
  if(!model)return;
  controls?.dispose();
  const size=model.raw.clone().multiplyScalar(factor()),center=new THREE.Vector3(0,size.y/2,0);
  const radius=Math.max(size.length()/2,.05),aspect=Math.max(.15,$('canvasHost').clientWidth/Math.max(1,$('canvasHost').clientHeight));
  const directions={front:[0,0,1],back:[0,0,-1],left:[-1,0,0],right:[1,0,0],top:[0,1,.0001]};
  if(mode==='orbit'){
    camera=new THREE.PerspectiveCamera(38,aspect,.005,100);
    const fov=THREE.MathUtils.degToRad(38),minFov=Math.min(fov,2*Math.atan(Math.tan(fov/2)*aspect));
    camera.position.copy(center).addScaledVector(new THREE.Vector3(1,.4,2).normalize(),radius/Math.sin(minFov/2)*1.12);
  }else{
    const horizontal=mode==='left'||mode==='right'?size.z:size.x;
    const vertical=mode==='top'?size.z:size.y;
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
  $('trialList').replaceChildren(...catalogData.trials.map(t=>button(t.id,t.models.length+' pose'+(t.models.length===1?'':'s')+' · '+cm(t.height_m),t.id===trial?.id,()=>selectTrial(t))));
  $('poseList').replaceChildren(...(trial?.models||[]).map(p=>button(caps(p.id),(p.bytes/1048576).toFixed(1)+' MB',p.id===pose?.id,()=>choosePose(p))));
}
function showReference(ref){
  selectedReference=ref;
  $('refImage').hidden=!ref;$('refEmpty').hidden=!!ref;$('refOpen').disabled=!ref;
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
async function choosePose(p) {
  pose=p;const token=++selection,activeTrial=trial;
  refreshLists();references();removeModel();
  $('title').textContent=trial.id+' · '+caps(p.id);$('subtitle').textContent='Loading posed body geometry…';
  $('poseInfo').textContent=caps(p.id);$('fileSize').textContent=(p.bytes/1048576).toFixed(1)+' MB';
  $('metric').disabled=true;['dimX','dimY','dimZ','joints','scale'].forEach(id=>$(id).textContent='—');
  status('Loading '+p.id+' model…','Decoding and evaluating the skinned geometry locally.');
  try{
    const data=await readModel(p);
    if(token!==selection){dispose(data.root);return}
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
    const group=new THREE.Group();group.add(data.root);scene.add(group);
    // Neutral material for shape inspection, independent of baked appearance.
    const material=new THREE.MeshStandardMaterial({color:0xb6b8bd,roughness:.86,metalness:0,side:THREE.DoubleSide});
    for(const m of data.skins){for(const mat of [].concat(m.material))mat.dispose();m.material=material}
    model={...data,group};
    helper=new THREE.SkeletonHelper(group);helper.material.color.set(0x80e5bc);helper.material.depthTest=false;helper.material.depthWrite=false;helper.renderOrder=20;helper.frustumCulled=false;scene.add(helper);
    $('metric').disabled=!standingBounds;
    $('subtitle').textContent=data.joints+' joints · '+data.clips+' animation clip'+(data.clips===1?'':'s')+' · evaluated pose';
    status(null);applyScale();showDisplay();
  }catch(e){if(token===selection){status('Could not load '+p.id,e.message);$('subtitle').textContent='Model unavailable';console.error(e)}}
}
function selectTrial(t){
  trial=t;standingBounds=null;$('height').textContent=cm(t.height_m);$('rawHeight').textContent='—';
  choosePose(t.models.find(p=>p.id==='standing')||t.models[0]);
}
async function refreshCatalog(){
  try{
    const res=await fetch('/api/characters');if(!res.ok)throw Error('Catalog unavailable');
    catalogData=await res.json();$('root').textContent=catalogData.root;
    const msg=catalogData.skipped.map(t=>t.name+': '+t.error).join(' · ');
    $('catalogMessage').textContent=msg;
    if(!catalogData.trials.length){++selection;removeModel();trial=pose=null;refreshLists();references();status('No character trials found','Put pilot trial directories containing manifest.json and GLBs under the displayed root.');return}
    selectTrial(catalogData.trials.find(t=>t.id===trial?.id)||catalogData.trials.at(-1));
  }catch(e){status('Could not read local trials',e.message)}
}
$('refresh').onclick=refreshCatalog;
$('metric').onchange=applyScale;
for(const id of ['mesh','skeleton','grid'])$(id).onchange=showDisplay;
for(const id of ['wire','solid'])$(id).onclick=()=>{$('wire').classList.toggle('selected',id==='wire');$('solid').classList.toggle('selected',id==='solid');showDisplay()};
document.querySelectorAll('[data-view]').forEach(b=>b.onclick=()=>setView(b.dataset.view));
$('fit').onclick=()=>setView(view);
await refreshCatalog();
