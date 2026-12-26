import * as T from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {measure} from '/character-lab.js';
import {mhrProfile} from '/character-rig.js';

const $=id=>document.getElementById(id), viewNames={front:'Front',left:'Left / side',rear:'Rear',three_quarter:'Three-quarter'};
const modeNames={raw:'Raw',shape:'Shape only','shape-proportions':'Shape + proportions',silhouette:'Silhouette fit (24)',source:'Original shape + proportions',corrected:'Fused neutral · unscaled',calibrated:'Fused neutral · calibrated'};
const notes={views:'Four independent raw poses, automatic FoV. No shared shape or proportions applied.',fov:'Front and side independently, Auto plus 15°, 20°, 25°, 30°, 40°. No shared shape applied.',shape:'One pose prediction, four variants. Shape profile from all four views at Auto FoV. Silhouette uses the node’s inferred border mask (no supplied segmentation).',neutral:'Experimental two-view pose fusion using the front mesh and lateral alignment, plus sagittal directions from the side. Preserves front shape and bone lengths before uniform height calibration. No GPU submission.'};
let data=null, selectedTrial=null, entries=new Map(), direction='left', busy=false, lastNeutral=null;
const loader=new GLTFLoader(), el=(tag,text)=>{const x=document.createElement(tag);if(text!=null)x.textContent=text;return x};
const asset=(r,name)=>'/extraction-assets/'+r.id+'/'+encodeURIComponent(name);
function opt(value,label){const o=el('option',label);o.value=value;return o}
function updateOptions(select,options,preferred){if(JSON.stringify([...select.options].map(o=>[o.value,o.textContent]))===JSON.stringify(options))return;const old=select.value;select.replaceChildren(...options.map(([v,l])=>opt(v,l)));if(options.some(([v])=>v===old))select.value=old;else if(preferred!=null&&options.some(([v])=>v===preferred))select.value=preferred;}
function trial(){return data?.trials.find(t=>t.id===$('trial').value)}
function setupRefs(){
 const t=trial();selectedTrial=t?.id;$('refs').replaceChildren();
 for(const [v,label] of Object.entries(viewNames)){
  const labelEl=el('label');labelEl.className='field';labelEl.append(el('span',label));
  const row=el('div');row.className='ref';const select=el('select');select.id='ref-'+v;
  const refs=t?.references??[];const pattern={front:/front/i,left:/left|side|profile/i,rear:/rear|back/i,three_quarter:/three|3.?4|quarter/i}[v];
  const match=refs.find(r=>pattern.test(r.name));updateOptions(select,[['','Select reference…'],...refs.map(r=>[r.id,r.name])]);
  if(match)select.value=match.id;
  const img=el('img');img.alt=label;const preview=()=>{const r=refs.find(r=>r.id===select.value);img.hidden=!r;if(r)img.src=r.url;validate()};select.onchange=preview;
  row.append(select,img);labelEl.append(row);$('refs').append(labelEl);preview();
 }
 validate();
}
function validate(){
 const neutral=$('batch').value==='neutral';
 $('refs').hidden=neutral;$('neutralOptions').hidden=!neutral;
 const pairs=(data?.neutral_pairs??[]).filter(p=>p.trial===trial()?.id);
 updateOptions($('neutralPair'),pairs.length?pairs.map(p=>[p.front+'/'+p.left,'Front '+new Date(p.front_created*1000).toLocaleString()+' / Left '+new Date(p.left_created*1000).toLocaleString()]):[['','Run Batch C for front and left at Auto FoV first']]);
 const refs=Object.keys(viewNames).map(v=>$('ref-'+v)?.value);
 $('run').disabled=busy||!!data?.active||!trial()||(neutral?!$('neutralPair').value:(refs.some(v=>!v)||new Set(refs).size!==4));
 $('run').textContent=neutral?'Reconstruct locally':'Run '+($('batch').value==='fov'?12:4)+' extractions';
 $('worker').textContent=neutral?'Local CPU · cached GLBs only':(data?.target?'Pinned '+data.target.name+' · '+data.target.pod_id:'Unpinned ComfyUI tunnel')+' · '+(data?.url??'');
 $('batchNote').textContent=notes[$('batch').value];$('shapeOptions').hidden=$('batch').value!=='shape';
}
function describe(r,c){if(r.batch==='neutral')return c.mode==='source'?viewNames[c.view]+' · '+modeNames[c.mode]:modeNames[c.mode];return viewNames[c.view]+' · '+(c.fov?c.fov+'°':'Auto')+' · '+modeNames[c.mode]}
function listResults(){
 const t=trial();entries=new Map();
 if(t){
  const standing=t.models.find(m=>m.id==='standing');
  if(standing)entries.set('baseline/'+t.id,{url:standing.url,label:'Original trial · Standing',ref:standing.driver});
 }
 for(const r of data.runs.filter(r=>r.trial===t?.id)){
  for(const c of r.candidates.filter(c=>c.status==='completed')){
   const key=r.id+'/'+c.id;
   entries.set(key,{url:asset(r,c.id+'.glb'),label:describe(r,c)+' · '+new Date(r.created*1000).toLocaleString(),ref:{url:asset(r,r.inputs[c.view].file),name:r.inputs[c.view].name},calibrated:c.mode==='calibrated'});
  }
 }
 const options=[['','Select result…'],...[...entries].map(([k,e])=>[k,e.label])];
 const beforeA=$('a').value,beforeB=$('b').value;
 updateOptions($('a'),options);updateOptions($('b'),options);
 if(!$('a').value&&entries.size)$('a').value=entries.keys().next().value;
 if(!$('b').value&&entries.size>1)$('b').value=[...entries.keys()][1];
 if(beforeA!==$('a').value||panels.a.key!==$('a').value)load('a');
 if(beforeB!==$('b').value||panels.b.key!==$('b').value)load('b');
}
function listRuns(){
 const open=new Set([...$('runs').querySelectorAll('details[open]')].map(d=>d.dataset.id));
 $('runs').replaceChildren();
 for(const r of data.runs.filter(r=>r.trial===trial()?.id)){
  const detail=el('details');detail.dataset.id=r.id;detail.open=open.has(r.id)||r.id===data.active||(!open.size&&r.batch==='neutral'&&r.id===data.runs.find(x=>x.trial===r.trial&&x.batch==='neutral')?.id);
  detail.append(el('summary',r.batch.toUpperCase()+' · '+new Date(r.created*1000).toLocaleString()+' · '+r.status+' · '+r.candidates.filter(c=>c.status==='completed').length+'/'+r.candidates.length));
  if(r.diagnostics){
   const d=r.diagnostics,cm=x=>(x*100).toFixed(1)+' cm',deg=x=>x.toFixed(1)+'°';
   const p=el('p','Height: '+cm(d.front.height_m)+' → '+cm(d.corrected.height_m)+' → '+cm(d.calibrated.height_m)+' · head forward: '+cm(d.front.head_forward_m)+' → '+cm(d.corrected.head_forward_m)+' · lateral: '+deg(d.front.coronal_deg)+' → '+deg(d.corrected.coronal_deg)+' · scale '+d.scale_factor.toFixed(5)+'×');p.className='muted';detail.append(p);
   detail.append(el('p','Sole clearance (unscaled, left/right): '+d.corrected.sole_clearance_m.map(x=>x==null?'n/a':(x*1000).toFixed(1)+' mm').join(' / ')));
   for(const w of d.warnings??[]){const p=el('p',w);p.className='hint';detail.append(p)}
  }
  if(r.batch==='neutral'&&r.status==='completed'){
   const adopted=trial()?.canonical?.run_id===r.id;
   const btn=el('button',adopted?'Canonical body selected':'Use as canonical body');
   btn.disabled=adopted||!!data.active;
   btn.onclick=()=>{if(confirm('Use the unscaled fused standing body in Character Lab? Original reconstructions and saved revisions remain intact.'))submit({action:'adopt',id:r.id,trial:r.trial,confirmed:true})};
   detail.append(btn);
   if(adopted){const link=el('a',' Open Character Lab');link.href='/characters';detail.append(link)}
  }
  if(r.error){const p=el('p',r.error);p.className='error';detail.append(p)}
  if(r.prompt_id)detail.append(el('p','Prompt: '+r.prompt_id));
  if(r.prompt_id&&['interrupted','failed','partial'].includes(r.status)){
   const btn=el('button','Retrieve original submission');btn.disabled=!!data.active||!data.target||JSON.stringify(r.target)!==JSON.stringify(data.target)||r.url!==data.url;btn.onclick=()=>submit({action:'resume',id:r.id});detail.append(btn);
  }
  const table=el('table');table.className='results';const head=el('tr');for(const h of ['Candidate','Status','Compare'])head.append(el('th',h));table.append(head);
  for(const c of r.candidates){const tr=el('tr');tr.append(el('td',describe(r,c)),el('td',c.status+(c.error?' · '+c.error:'')));const td=el('td');
   if(c.status==='completed'){for(const key of ['a','b']){const b=el('button',key.toUpperCase());b.onclick=()=>{$(key).value=r.id+'/'+c.id;load(key)};td.append(b)}const link=el('a',' GLB');link.href=asset(r,c.id+'.glb');link.download=c.id+'.glb';td.append(link)}
   tr.append(td);table.append(tr);
  }detail.append(table);$('runs').append(detail);
 }
 if(!$('runs').children.length)$('runs').append(el('p','No debug batches for this trial.'));
}
async function refresh(){
 try{const response=await fetch('/api/extraction-debug');if(!response.ok)throw Error('Debug API unavailable');data=await response.json();
 updateOptions($('trial'),data.trials.map(t=>[t.id,t.id]));if(selectedTrial!==$('trial').value)setupRefs();
 const activeRun=data.runs.find(r=>r.id===data.active);$('status').textContent=data.active?(activeRun?.batch==='neutral'?'Local reconstruction · ':'Running on worker · ')+(activeRun?.status??'preparing'):'Ready · explicit submission only';
 validate();listResults();listRuns();
 if(lastNeutral){const r=data.runs.find(x=>x.id===lastNeutral);if(r&&!['solving','preparing'].includes(r.status)){if(r.status==='completed'&&r.trial===trial()?.id){$('a').value=r.id+'/front-source';$('b').value=r.id+'/neutral-corrected';load('a');load('b');}lastNeutral=null;}}
 }catch(e){$('error').textContent=e.message}
}
async function submit(payload){
 if(busy)return;busy=true;validate();$('error').textContent='';
 try{const res=await fetch('/api/extraction-debug',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});const j=await res.json();if(!res.ok)throw Error(j.error??res.statusText);if(payload.batch==='neutral')lastNeutral=j.id;await refresh();if(payload.action==='adopt')$('status').textContent='Canonical body saved locally.'}
 catch(e){$('error').textContent=e.message}finally{busy=false;validate()}
}
$('trial').onchange=()=>{setupRefs();listResults();listRuns()};$('batch').onchange=validate;$('neutralPair').onchange=validate;
$('run').onclick=()=>{if($('batch').value==='neutral'){const [front_run,left_run]=$('neutralPair').value.split('/');return submit({action:'start',batch:'neutral',trial:trial().id,front_run,left_run})}return submit({action:'start',trial:trial().id,batch:$('batch').value,driver:$('driver').value,fov:Number($('fov').value),refs:Object.fromEntries(Object.keys(viewNames).map(v=>[v,$('ref-'+v).value]))})};
function pane(key){
 const suffix=key.toUpperCase(),host=$('scene'+suffix),scene=new T.Scene();scene.background=new T.Color('#181d25');
 const renderer=new T.WebGLRenderer({antialias:true});renderer.setPixelRatio(Math.min(devicePixelRatio,2));host.prepend(renderer.domElement);
 const camera=new T.OrthographicCamera(-1,1,1,-1,.01,100);scene.add(new T.HemisphereLight(0xffffff,0x68717e,2.2));
 const light=new T.DirectionalLight(0xffffff,2.5);light.position.set(3,4,3);scene.add(light);scene.add(new T.GridHelper(4,40,0x687789,0x394655));
 const panel={key:null,host,scene,renderer,camera,model:null,token:0,metric:null,suffix};
 new ResizeObserver(()=>renderAll()).observe(host);return panel;
}
const panels={a:pane('a'),b:pane('b')};
function dispose(root){root?.traverse(o=>{if(o.isMesh){o.geometry?.dispose();for(const m of [].concat(o.material??[]))m.dispose()}})}
async function load(key){
 const p=panels[key],id=$(key).value,e=entries.get(id),token=++p.token;p.key=id;
 if(p.model){p.scene.remove(p.model);dispose(p.model);p.model=null}p.metric=null;
 const message=p.host.querySelector('p');message.hidden=false;message.textContent=e?'Loading posed mesh…':'Select a result';
 $('metrics'+p.suffix).textContent='';const ref=$('driver'+p.suffix);ref.replaceChildren();if(e?.ref){const img=el('img');img.src=e.ref.url;img.alt='Pose driver';ref.append(img,el('span',e.ref.name))}
 renderAll();if(!e)return;
 try{
  const r=await fetch(e.url);if(!r.ok)throw Error('GLB download failed');const buf=await r.arrayBuffer();
  const d=new DataView(buf);if(d.byteLength<20||d.getUint32(0,true)!==0x46546c67||d.getUint32(4,true)!==2||d.getUint32(8,true)!==d.byteLength||d.getUint32(16,true)!==0x4e4f534a||d.getUint32(12,true)>d.byteLength-20)throw Error('Invalid GLB');
  const doc=JSON.parse(new TextDecoder().decode(new Uint8Array(buf,20,d.getUint32(12,true))));
  if([...(doc.buffers??[]),...(doc.images??[])].some(x=>x.uri&&!/^data:/i.test(x.uri)))throw Error('External GLB resources not allowed');
  const gltf=await loader.parseAsync(buf,'');const root=gltf.scene;
  if(token!==p.token){dispose(root);return}
  if(gltf.animations.length){const mixer=new T.AnimationMixer(root);mixer.clipAction(gltf.animations[0]).play();mixer.setTime(0)}
  const skins=[],bones=new Set();root.traverse(o=>{if(o.isSkinnedMesh){skins.push(o);o.skeleton.bones.forEach(b=>bones.add(b));o.frustumCulled=false;for(const m of [].concat(o.material??[])){m.color?.set(0xc5c8cf);m.map=null}}else if(o.isMesh)o.visible=false});
  const list=[...bones],rig=mhrProfile(list)?.rig;if(!skins.length||!rig){dispose(root);throw Error('Unrecognized MHR hierarchy; cannot compare anatomical views')}
  const group=new T.Group();group.add(root);group.updateMatrixWorld(true);
  const pos=role=>list[rig[role]].getWorldPosition(new T.Vector3());
  const axis=pos('left_thigh').sub(pos('right_thigh'));if(Math.hypot(axis.x,axis.z)<.01){dispose(root);throw Error('Cannot determine horizontal body orientation')}
  group.rotation.y=Math.atan2(axis.z,axis.x);group.updateMatrixWorld(true);
  const bounds=measure({root,skins,group}).bounds, size=bounds.getSize(new T.Vector3()),hip=pos('hip'),head=pos('head');
  if(![size.x,size.y,size.z].every(x=>Number.isFinite(x)&&x>0)){dispose(root);throw Error('Invalid body bounds')}
  group.position.set(-hip.x,-bounds.min.y,-hip.z);group.updateMatrixWorld(true);
  // Positive Z is forward after the anatomical left-right axis has been aligned.
  p.metric={height:size.y,headOffset:head.z-hip.z,width:size.x,depth:size.z,extent:Math.max(Math.abs(bounds.min.x-hip.x),Math.abs(bounds.max.x-hip.x),Math.abs(bounds.min.z-hip.z),Math.abs(bounds.max.z-hip.z))};
  p.model=group;p.scene.add(group);message.hidden=true;
  const cm=x=>(x*100).toFixed(1)+' cm';
  $('metrics'+p.suffix).textContent=(e.calibrated?'Calibrated height ':'Mesh height ')+cm(size.y)+' · width '+cm(size.x)+' · depth '+cm(size.z)+' · head joint forward of pelvis '+cm(p.metric.headOffset);
  renderAll();
 }catch(e){if(token===p.token){message.hidden=false;message.textContent=e.message}}
}
function renderAll(){
 if(!panels.a||!panels.b)return;
 const height=Math.max(2.05,...Object.values(panels).map(p=>(p.metric?.height??0)*1.15));
 const extent=Math.max(.6,...Object.values(panels).map(p=>(p.metric?.extent??0)*1.12));
 // Shared vertical framing, expanded for both if either panel needs more width.
 const span=Math.max(height,...Object.values(panels).map(p=>2*extent/(Math.max(1,p.host.clientWidth)/Math.max(1,p.host.clientHeight))));
 for(const p of Object.values(panels)){
  const w=p.host.clientWidth,h=p.host.clientHeight;if(!w||!h)continue;
  const c=p.camera,s=span/2,center=span/2-.06;c.left=-s*w/h;c.right=s*w/h;c.top=s;c.bottom=-s;
  c.position.set(direction==='left'?6:0,center,direction==='rear'?-6:direction==='front'?6:0);c.lookAt(0,center,0);c.updateProjectionMatrix();p.renderer.setSize(w,h,false);p.renderer.render(p.scene,c);
 }
}
for(const key of ['a','b'])$(key).onchange=()=>load(key);
for(const b of $('views').querySelectorAll('button'))b.onclick=()=>{direction=b.dataset.view;for(const other of $('views').querySelectorAll('button'))other.classList.toggle('selected',b===other);renderAll()};
await refresh();setInterval(refresh,3500);
