import * as THREE from 'three';

const rad=THREE.MathUtils.degToRad;
export const copy=s=>JSON.parse(JSON.stringify(s));
export function freshState(height=.78){
  return {pose_base:'source',rotation_deg:[0,0,0],translation_m:[0,0,0],metric:true,
    joints:{},support:{mode:'none',height_m:height,xray:false}};
}
export function snapshot(root){
  const map=new Map();
  root.traverse(o=>map.set(o,{position:o.position.clone(),quaternion:o.quaternion.clone(),scale:o.scale.clone(),
    morph:o.morphTargetInfluences?.slice()}));
  return map;
}
export function restore(map){
  for(const [o,t] of map){
    o.position.copy(t.position);o.quaternion.copy(t.quaternion);o.scale.copy(t.scale);
    if(t.morph)o.morphTargetInfluences.splice(0,t.morph.length,...t.morph);
  }
}
export function measure(model, support=null, dimensions=null){
  model.group?.updateMatrixWorld(true);
  if(!model.group)model.root.updateMatrixWorld(true);
  const bounds=new THREE.Box3(),v=new THREE.Vector3();
  let min=Infinity,count=0,below=0;
  const table=['table','bed','chair'].includes(support?.mode), floor=['floor','wall'].includes(support?.mode),
    top=table?support.height_m:0, w=dimensions?.width_m/2,l=dimensions?.length_m/2,
    head=l-dimensions?.head_section_m/2, hx=dimensions?.aperture_width_m/2,hz=dimensions?.aperture_length_m/2;
  for(const mesh of model.skins){
    for(let i=0;i<mesh.geometry.attributes.position.count;i++){
      mesh.getVertexPosition(i,v);v.applyMatrix4(mesh.matrixWorld);bounds.expandByPoint(v);
      if(floor||(table&&Math.abs(v.x)<=w&&Math.abs(v.z)<=l&&(support.mode!=='table'||((v.x/hx)**2+((v.z-head)/hz)**2>=1)))){
        const gap=v.y-top;
        min=Math.min(min,gap);count++;if(gap<-.001)below++;
      }
    }
  }
  return {bounds,gap:count?min:null,below,count};
}
export function applyPose(model,state,s){
  const base=state.pose_base==='default'?model.defaultPose:model.sourcePose;
  restore(base);
  const q=new THREE.Quaternion();
  for(const [index,angles] of Object.entries(state.joints)){
    const bone=model.bones[Number(index)];if(!bone)continue;
    q.setFromEuler(new THREE.Euler(...angles.map(rad),'XYZ'));
    bone.quaternion.multiply(q).normalize();
  }
  const c=model.bounds.getCenter(new THREE.Vector3());
  model.anchor.position.copy(c).negate();
  model.group.scale.setScalar(s);
  model.group.rotation.set(...state.rotation_deg.map(rad),'YXZ');
  model.group.position.set(0,model.raw.y*s/2,0).add(new THREE.Vector3(...state.translation_m));
  model.group.updateMatrixWorld(true);
}
export function createTable(d){
  // Laboratory table coordinates: width X, vertical Y, long axis Z, head +Z.
  // Match room metadata dimensions; simplify the actual rounded pad geometry.
  const w=d.width_m/2,l=d.length_m/2;
  const shape=new THREE.Shape();
  shape.moveTo(-w,-l);shape.lineTo(w,-l);shape.lineTo(w,l);shape.lineTo(-w,l);shape.closePath();
  const hole=new THREE.Path();
  if(d.aperture_width_m>0)hole.absellipse(0,l-d.head_section_m/2,d.aperture_width_m/2,d.aperture_length_m/2,0,Math.PI*2,true);
  if(d.aperture_width_m>0)shape.holes.push(hole);
  const geometry=new THREE.ExtrudeGeometry(shape,{depth:d.thickness_m,bevelEnabled:false,curveSegments:40});
  // Extrusion extends downward from top (positive local Z -> negative world Y).
  geometry.rotateX(Math.PI/2);
  const pad=new THREE.Mesh(geometry,new THREE.MeshStandardMaterial({
    color:0xb7aaa0,roughness:1,side:THREE.DoubleSide,transparent:true,opacity:.82}));
  const group=new THREE.Group();group.add(pad);
  const lineMat=new THREE.LineBasicMaterial({color:0xbdd7d7,transparent:true,opacity:.8});
  function line(points){const g=new THREE.BufferGeometry().setFromPoints(points.map(([x,z])=>new THREE.Vector3(x,.002,z)));group.add(new THREE.Line(g,lineMat));}
  line([[-w,-l],[w,-l],[w,l],[-w,l],[-w,-l]]);
  if(d.aperture_width_m>0)line([[-w,l-d.head_section_m],[w,l-d.head_section_m]]);
  const oval=[];
  for(let i=0;i<=64;i++){let a=i*Math.PI/32;oval.push([Math.cos(a)*d.aperture_width_m/2,l-d.head_section_m/2+Math.sin(a)*d.aperture_length_m/2]);}
  if(d.aperture_width_m>0)line(oval);
  group.userData.pad=pad;
  return group;
}
