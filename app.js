(function(){
const $=s=>document.querySelector(s);
const GAME=window.FOUNDRY_GAME||null;
const canvas=$('#vp'), wrap=$('#vpwrap');
const r2=n=>Math.round(n*1000)/1000;
const D2R=THREE.MathUtils.degToRad, R2D=THREE.MathUtils.radToDeg;

/* ---------- console ---------- */
function log(msg,kind){
  const d=document.createElement('div'); if(kind) d.className=kind;
  d.textContent=new Date().toLocaleTimeString([], {hour12:false})+'  '+msg;
  if(kind==='err')console.warn(msg);
  const l=$('#log'); l.appendChild(d); while(l.children.length>200) l.firstChild.remove(); l.scrollTop=l.scrollHeight;
}
$('#bClear').onclick=()=>{$('#log').innerHTML=''};
function toast(m){const t=$('#toast');t.textContent=m;t.classList.add('on');clearTimeout(toast.h);toast.h=setTimeout(()=>t.classList.remove('on'),2000)}
function setStatus(s){$('#status').textContent=s}

/* ---------- renderer / scene ---------- */
const renderer=new THREE.WebGLRenderer({canvas,antialias:true});
renderer.setPixelRatio(Math.min(devicePixelRatio,2));
renderer.xr.enabled=true; renderer.xr.setReferenceSpaceType('local-floor');
renderer.shadowMap.enabled=true; renderer.shadowMap.type=THREE.PCFSoftShadowMap;
const scene=new THREE.Scene();
let composer=null,bloomPass=null,vigPass=null;
const camera=new THREE.PerspectiveCamera(60,1,0.05,300);
const rig=new THREE.Group(); rig.add(camera); scene.add(rig);

const env=new THREE.Group(); scene.add(env);
env.add(new THREE.HemisphereLight(0xffffff,0x445566,0.7));
const sun=new THREE.DirectionalLight(0xffffff,0.7); sun.position.set(5,9,4);
sun.castShadow=true; sun.shadow.mapSize.set(2048,2048);
Object.assign(sun.shadow.camera,{left:-12,right:12,top:12,bottom:-12,near:1,far:30}); sun.shadow.bias=-0.0005;
env.add(sun);
const grid=new THREE.GridHelper(20,20,0x7a8798,0x4a5565); env.add(grid);
const floor=new THREE.Mesh(new THREE.PlaneGeometry(60,60),new THREE.MeshStandardMaterial({color:0x8893a2,roughness:1,transparent:true,opacity:.45}));
floor.rotation.x=-Math.PI/2; floor.position.y=-0.002; floor.receiveShadow=true; env.add(floor);

const world=new THREE.Group(); scene.add(world);
const entities=[]; let selected=null, playing=false, counter=0;
const modelCache=new Map(); let prefabs={};
const settings={sky:'',gravity:-9.8,shadows:true,bloom:false,bloomStrength:.6,vignette:false,filmic:false,fog:false};
let themeBg='#0e1218';
const selBox=new THREE.BoxHelper(new THREE.Object3D(),0xffc933); selBox.visible=false; scene.add(selBox);

/* ---------- gizmo (created before pointer handlers so it sees events first) ---------- */
const tc=new THREE.TransformControls(camera,canvas); scene.add(tc);
let snapOn=false;
tc.addEventListener('objectChange',()=>{if(selected){selBox.setFromObject(selected);syncTransformFields()}});
tc.addEventListener('mouseUp',()=>commit());
function setMode(m){
  tc.setMode(m); [['translate','#mT'],['rotate','#mR'],['scale','#mS']].forEach(([k,id])=>$(id).classList.toggle('on',k===m));
}
$('#mT').onclick=()=>setMode('translate'); $('#mR').onclick=()=>setMode('rotate'); $('#mS').onclick=()=>setMode('scale');
$('#bSnap').onclick=()=>{
  snapOn=!snapOn; $('#bSnap').classList.toggle('on',snapOn);
  tc.setTranslationSnap(snapOn?.5:null); tc.setRotationSnap(snapOn?D2R(15):null); tc.setScaleSnap(snapOn?.25:null);
};

/* ---------- entities ---------- */
const TYPES={
  box:{label:'Cube',geo:()=>new THREE.BoxGeometry(1,1,1)},
  sphere:{label:'Sphere',geo:()=>new THREE.SphereGeometry(.5,32,20)},
  cylinder:{label:'Cylinder',geo:()=>new THREE.CylinderGeometry(.5,.5,1,32)},
  cone:{label:'Cone',geo:()=>new THREE.ConeGeometry(.5,1,32)},
  torus:{label:'Torus',geo:()=>new THREE.TorusGeometry(.4,.14,16,40)},
  plane:{label:'Plane',geo:()=>new THREE.PlaneGeometry(1,1)},
  light:{label:'Light'}, camera:{label:'Camera'}, model:{label:'Model'}
};
const SCRIPT_TEMPLATE=`// Runs in Play mode. self = this object (THREE.Object3D).
// api: log(msg), key('Space'), time, find(name), impulse(obj,x,y,z), setColor(obj,'#hex'),
//      spawn(prefabName,x,y,z), destroy(obj), play(obj,'blip'|'chime'|'drum'), raycast([x,y,z],[dx,dy,dz]), THREE,
//      navTo(obj,x,z,speed,dt) walks around static colliders, path([x,z],[x,z]), setParam(obj,'name',v), setState(obj,'name'), state(obj),
//      hud(text) shows text on screen, save(key,value) and load(key,default) keep game data on this device
function start(self, api) {
}
function update(self, dt, api) {
  // self.rotation.y += dt;
}
function collide(self, other, api) {
}
`;
const DEF_AUDIO={sound:'none',trigger:'start',vol:.6};
const DEF_PART={on:false,color:'#ffffff',rate:30,speed:1,size:.06,life:1.2};
const DEF_ANIM={on:false,dur:2,loop:true};
const DEF_ANIMATOR={enabled:false,start:'',states:[],transitions:[]};
const DEF_MAT={rough:.55,metal:.1,emissive:'#000000',ei:0,opacity:1};
function applyMat(o){const m=o.material,x=o.userData.mat;if(!m||!m.isMeshStandardMaterial)return;m.roughness=x.rough;m.metalness=x.metal;m.emissive.set(x.emissive);m.emissiveIntensity=x.ei;m.opacity=x.opacity;m.transparent=x.opacity<1;m.needsUpdate=true}
function makeEntity(d,parent){
  let o; const color=d.color||'#4aa3df';
  if(d.type==='light'){
    o=new THREE.Group();
    const l=new THREE.PointLight(new THREE.Color(color),d.intensity??1.2,14,2); o.add(l);
    const m=new THREE.Mesh(new THREE.SphereGeometry(.1,12,8),new THREE.MeshBasicMaterial({color})); o.add(m);
    o.userData.light=l; o.userData.marker=m;
  }else if(d.type==='camera'){
    o=new THREE.Group();
    const cone=new THREE.Mesh(new THREE.ConeGeometry(.25,.5,4),new THREE.MeshBasicMaterial({color,wireframe:true}));
    cone.rotation.x=-Math.PI/2; cone.position.z=-.25; o.add(cone); o.userData.marker=cone;
  }else if(d.type==='model'){
    const src=modelCache.get(d.model); if(!src) return null;
    o=src.clone(true); o.userData.modelId=d.model;
    o.traverse(c=>{if(c.isMesh){c.castShadow=true;c.receiveShadow=true}});
  }else{
    o=new THREE.Mesh(TYPES[d.type].geo(),new THREE.MeshStandardMaterial({color,roughness:.55,metalness:.1,side:d.type==='plane'?THREE.DoubleSide:THREE.FrontSide}));
    o.castShadow=true; o.receiveShadow=true;
  }
  const u=o.userData;
  u.isEntity=true; u.type=d.type; u.grab=!!d.grab; u.behavior=d.behavior||'none'; u.color=color;
  u.body=d.body||'none'; u.mass=d.mass??1; u.script=d.script||'';
  u.audio={...DEF_AUDIO,...(d.audio||{})}; u.particles={...DEF_PART,...(d.particles||{})};
  u.anim={...DEF_ANIM,...(d.anim||{}),keys:[...((d.anim&&d.anim.keys)||[])]};
  u.animator=JSON.parse(JSON.stringify({...DEF_ANIMATOR,...(d.animator||{})}));
  u.fov=d.fov||60; u.trigger=!!d.trigger; u.mat={...DEF_MAT,...(d.mat||{})};
  if(o.isMesh) applyMat(o);
  o.name=d.name||(TYPES[d.type].label+' '+(++counter));
  o.position.fromArray(d.pos||[0,.5,0]);
  o.rotation.set(...(d.rot||[0,0,0]).map(D2R));
  o.scale.fromArray(d.scale||[1,1,1]);
  (parent||world).add(o); entities.push(o);
  return o;
}
function entry(o,list){
  const u=o.userData;
  return {
    name:o.name,type:u.type,model:u.modelId,color:u.color,parent:list.indexOf(o.parent),
    pos:o.position.toArray().map(r2),
    rot:[o.rotation.x,o.rotation.y,o.rotation.z].map(r=>r2(R2D(r))),
    scale:o.scale.toArray().map(r2),grab:u.grab,behavior:u.behavior,body:u.body,mass:u.mass,script:u.script||undefined,
    audio:{...u.audio},particles:{...u.particles},
    anim:{on:u.anim.on,dur:u.anim.dur,loop:u.anim.loop,keys:u.anim.keys.map(k=>({t:k.t,p:[...k.p],r:[...k.r],s:[...k.s]}))},
    animator:JSON.parse(JSON.stringify(u.animator)),
    mat:{...u.mat},trigger:u.trigger,fov:u.type==='camera'?u.fov:undefined,
    intensity:u.light?u.light.intensity:undefined};
}
function serialize(){
  return {app:'foundry-vr',version:3,settings:{...settings},prefabs:JSON.parse(JSON.stringify(prefabs)),entities:entities.map(o=>entry(o,entities))};
}
function loadScene(data){
  stopPlay(); tc.detach();
  entities.splice(0).forEach(o=>world.remove(o));
  selected=null; counter=0;
  Object.assign(settings,{sky:'',gravity:-9.8,shadows:true,bloom:false,bloomStrength:.6,vignette:false,filmic:false,fog:false},data.settings||{});
  prefabs=JSON.parse(JSON.stringify(data.prefabs||{}));
  const skipped=build(data.entities||[],null).filter(x=>!x).length;
  if(skipped) log(skipped+' model(s) skipped: re-import the .glb files.','err');
  applySettings(); select(null); renderList(); renderPrefabs();
}
function defaultScene(){
  makeEntity({type:'box',name:'Pedestal',pos:[0,.25,-2],scale:[1.2,.5,1.2],color:'#8c97a8',body:'static'});
  makeEntity({type:'sphere',name:'Orb',pos:[0,1.1,-2],scale:[.4,.4,.4],color:'#3cc7bd',grab:true,behavior:'bob',particles:{on:true,color:'#7ff5ea',rate:24,speed:.8},mat:{emissive:'#3cc7bd',ei:.8}});
  const ring=makeEntity({type:'torus',name:'Ring',pos:[-1.6,1.2,-2.5],color:'#e8a33d',grab:true,behavior:'spin'});
  makeEntity({type:'sphere',name:'Moon',pos:[.7,0,0],scale:[.2,.2,.2],color:'#f2f2f2'},ring);
  makeEntity({type:'cone',name:'Marker',pos:[1.5,.5,-2],color:'#d9534f',grab:true,body:'dynamic',mass:1,audio:{sound:'blip',trigger:'collide',vol:.6}});
  makeEntity({type:'box',name:'Crate',pos:[2.6,1.5,-2],scale:[.5,.5,.5],color:'#b98a5a',grab:true,body:'dynamic',mass:2,
    script:SCRIPT_TEMPLATE.replace('function start(self, api) {\n}','function start(self, api) {\n  api.log("Crate ready. Press Space to jump.");\n}').replace('  // self.rotation.y += dt;','  if (api.key("Space")) api.impulse(self, 0, 0.35, 0);')});
  makeEntity({type:'light',name:'Lamp',pos:[0,2.4,-1.5],color:'#fff2d6',intensity:1.4});
  makeEntity({type:'box',name:'Wall',pos:[0,.5,-1],scale:[3,1,.3],color:'#6b7684',body:'static'});
  makeEntity({type:'camera',name:'Main Camera',pos:[0,2.6,3.4],rot:[-18,0,0],color:'#ffc933'});
  makeEntity({type:'box',name:'Goal Zone',pos:[2.6,.05,-2],scale:[1.1,.1,1.1],color:'#46c26b',body:'static',trigger:true,mat:{opacity:.5},
    script:`function collide(self, other, api) {
  api.hud(other.name + " reached the goal zone");
  api.play(self, "chime");
}
`});
  makeEntity({type:'cylinder',name:'Walker',pos:[-3,.4,-1],scale:[.4,.8,.4],color:'#9b6bd6',
    script:`let goals = [[-3, -1], [3, -1], [3, -4], [-3, -4]], gi = 0;
function start(self, api) {
  api.log("Walker is patrolling with pathfinding.");
}
function update(self, dt, api) {
  if (api.navTo(self, goals[gi][0], goals[gi][1], 1.5, dt)) gi = (gi + 1) % goals.length;
}
`,
    animator:{enabled:true,start:'walk',states:[{name:'walk',motion:'bob',speed:3},{name:'rest',motion:'none',speed:1}],
      transitions:[{from:'walk',to:'rest',param:'',op:'>',val:0,after:6},{from:'rest',to:'walk',param:'',op:'>',val:0,after:2}]}});
}

/* ---------- hierarchy + prefabs ---------- */
const isEnt=c=>c&&c.userData&&c.userData.isEntity;
function build(list,rootParent){
  const made=[];
  list.forEach(d=>{
    if(!TYPES[d.type]){made.push(null);return}
    const par=(d.parent>=0&&made[d.parent])?made[d.parent]:rootParent;
    made.push(makeEntity(d,par));
  });
  return made;
}
function depth(o){let n=0,p=o.parent;while(isEnt(p)){n++;p=p.parent}return n}
function isDesc(o,anc){let p=o.parent;while(p){if(p===anc)return true;p=p.parent}return false}
function subtree(o){const out=[o];o.children.forEach(c=>{if(isEnt(c))out.push(...subtree(c))});return out}
function sortEntities(){
  const out=[]; const visit=o=>{out.push(o);o.children.forEach(c=>{if(isEnt(c))visit(c)})};
  world.children.forEach(c=>{if(isEnt(c))visit(c)});
  entities.splice(0,entities.length,...out);
}
function setParent(o,p){ if(o===p||(p&&isDesc(p,o))) return; (p||world).attach(o); sortEntities(); }
function removeEntity(o){
  subtree(o).forEach(x=>{const i=entities.indexOf(x);if(i>=0)entities.splice(i,1)});
  if(o.parent) o.parent.remove(o);
}
function savePrefab(o){
  const list=subtree(o);
  prefabs[o.name]=list.map(x=>{const e=entry(x,list);if(x===o)e.parent=-1;return e});
  renderPrefabs(); commit(); toast('Prefab "'+o.name+'" saved');
}
function spawnPrefab(name,pos){
  const list=prefabs[name]; if(!list||!list.length) return null;
  const made=build(list,null), root=made[0]; if(!root) return null;
  if(pos) root.position.set(pos[0],pos[1],pos[2]);
  sortEntities();
  if(playing){
    made.filter(Boolean).forEach(o=>{
      o.userData.spawned=true; addBody(o); setupFx(o);
      const s=compile(o); if(s){scripts.push(s);if(s.fns.start)safe(s,'start',()=>s.fns.start(o,api))}
      soundOn(o,'start');
    });
  }
  return root;
}
function renderPrefabs(){
  const ul=$('#prefabs'); ul.innerHTML='';
  const names=Object.keys(prefabs);
  if(!names.length){const li=document.createElement('li');li.className='empty';li.style.padding='0';li.textContent='Select an object and press "Save as prefab".';ul.appendChild(li);return}
  names.forEach(n=>{
    const li=document.createElement('li'), b=document.createElement('button');
    b.textContent='+ '+n; b.title='Spawn '+n;
    b.onclick=()=>{
      if(playing){spawnPrefab(n,[cam.target.x,1.5,cam.target.z]);return}
      const o=spawnPrefab(n,[r2(cam.target.x),prefabs[n][0].pos[1],r2(cam.target.z)]);
      if(o){select(o);renderList();commit()}
    };
    const x=document.createElement('button'); x.textContent='×'; x.className='danger'; x.setAttribute('aria-label','Delete prefab '+n);
    x.onclick=()=>{delete prefabs[n];renderPrefabs();commit()};
    li.append(b,x); ul.appendChild(li);
  });
}

/* ---------- history ---------- */
let hist=[],hidx=-1,restoring=false;
function commit(){
  if(restoring) return;
  const s=JSON.stringify(serialize()); if(hist[hidx]===s) return;
  hist=hist.slice(0,hidx+1); hist.push(s); if(hist.length>60) hist.shift(); hidx=hist.length-1; updUndo();
}
function restore(i){
  restoring=true; const idx=entities.indexOf(selected);
  loadScene(JSON.parse(hist[i])); hidx=i; if(idx>=0&&entities[idx]) select(entities[idx]);
  restoring=false; updUndo();
}
function undo(){ if(!playing&&hidx>0) restore(hidx-1) }
function redo(){ if(!playing&&hidx<hist.length-1) restore(hidx+1) }
function updUndo(){ $('#bUndo').disabled=hidx<=0; $('#bRedo').disabled=hidx>=hist.length-1 }
$('#bUndo').onclick=undo; $('#bRedo').onclick=redo;

/* ---------- scene settings ---------- */
function initPost(){
  if(!THREE.EffectComposer||!THREE.RenderPass||!THREE.UnrealBloomPass||!THREE.ShaderPass) return;
  composer=new THREE.EffectComposer(renderer);
  composer.addPass(new THREE.RenderPass(scene,camera));
  bloomPass=new THREE.UnrealBloomPass(new THREE.Vector2(256,256),settings.bloomStrength,.5,.85);
  composer.addPass(bloomPass);
  vigPass=new THREE.ShaderPass({
    uniforms:{tDiffuse:{value:null},amount:{value:.45}},
    vertexShader:'varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
    fragmentShader:'uniform sampler2D tDiffuse;uniform float amount;varying vec2 vUv;void main(){vec4 c=texture2D(tDiffuse,vUv);float d=distance(vUv,vec2(.5));c.rgb*=1.0-smoothstep(.35,.85,d)*amount*2.0;gl_FragColor=c;}'
  });
  composer.addPass(vigPass);
}
function applySettings(){
  renderer.shadowMap.enabled=settings.shadows; sun.castShadow=settings.shadows;
  renderer.toneMapping=settings.filmic?THREE.ACESFilmicToneMapping:THREE.NoToneMapping;
  if(bloomPass){bloomPass.enabled=settings.bloom;bloomPass.strength=settings.bloomStrength}
  if(vigPass)vigPass.enabled=settings.vignette;
  scene.traverse(c=>{if(c.material){(Array.isArray(c.material)?c.material:[c.material]).forEach(m=>m.needsUpdate=true)}});
  scene.background=new THREE.Color(settings.sky||themeBg);
  scene.fog=settings.fog?new THREE.FogExp2(new THREE.Color(settings.sky||themeBg),.045):null;
}

/* ---------- UI: add buttons, hierarchy, inspector ---------- */
const cam={target:new THREE.Vector3(0,.8,-1.5),theta:0.5,phi:1.15,dist:6.5};
Object.keys(TYPES).filter(t=>t!=='model').forEach(t=>{
  const b=document.createElement('button'); b.textContent='+ '+TYPES[t].label;
  b.onclick=()=>{
    const o=makeEntity({type:t,pos:[r2(cam.target.x),(t==='light'||t==='camera')?2:.5,r2(cam.target.z)],grab:t!=='light'&&t!=='camera',color:t==='light'?'#fff2d6':t==='camera'?'#ffc933':'#4aa3df'});
    select(o); renderList(); commit();
  };
  $('#addGrid').appendChild(b);
});
function renderList(){
  const ul=$('#list'); ul.innerHTML='';
  if(!entities.length){const li=document.createElement('li');li.className='empty';li.textContent='Scene is empty. Add an object above.';ul.appendChild(li);return}
  entities.forEach(o=>{
    const li=document.createElement('li'), b=document.createElement('button');
    if(o===selected) b.setAttribute('aria-current','true');
    b.style.paddingLeft=(10+depth(o)*14)+'px';
    const sw=document.createElement('i'); sw.style.background=o.userData.color;
    const n=document.createElement('b'); n.textContent=o.name;
    b.append(sw,n);
    const tags=[o.userData.body!=='none'&&o.userData.body[0].toUpperCase(),o.userData.script&&'S'].filter(Boolean).join('');
    if(tags){const s=document.createElement('small');s.textContent=tags;s.title='D/S = rigidbody dynamic/static, S = script';b.appendChild(s)}
    b.onclick=()=>select(o); li.appendChild(b); ul.appendChild(li);
  });
}
function select(o){
  if(GAME) o=null;
  selected=o;
  if(o&&!playing&&!renderer.xr.isPresenting){tc.attach(o);selBox.visible=true;selBox.setFromObject(o)} else {tc.detach();selBox.visible=false}
  renderList(); renderInspector();
}
function numField(label,get,set,step){
  const w=document.createElement('div'); w.className='field';
  const lab=document.createElement('label'); lab.textContent=label;
  const box=document.createElement('div'); box.className='xyz';
  get().forEach((v,i)=>{
    const inp=document.createElement('input'); inp.type='number'; inp.step=step; inp.value=r2(v);
    inp.setAttribute('aria-label',label+' '+'xyz'[i]); inp.dataset.k=label+i;
    inp.oninput=()=>{ if(inp.value===''||isNaN(+inp.value)) return; set([...box.children].map(x=>+x.value)); selBox.setFromObject(selected)};
    inp.onchange=commit; box.appendChild(inp);
  });
  w.append(lab,box); return w;
}
function renderInspector(){
  const el=$('#insp'); el.innerHTML='';
  const o=selected;
  const add=(label,node)=>{const d=document.createElement('div');d.className='field';const l=document.createElement('label');l.textContent=label;d.append(l,node);el.appendChild(d)};
  const sec=t=>{const d=document.createElement('div');d.className='sec';d.textContent=t;el.appendChild(d)};
  if(!o){
    sec('Scene');
    const sky=document.createElement('input');sky.type='color';sky.value=settings.sky||themeBg;sky.setAttribute('aria-label','Sky color');
    sky.oninput=()=>{settings.sky=sky.value;applySettings()};sky.onchange=commit;add('Sky color',sky);
    const gr=document.createElement('input');gr.type='number';gr.step=.1;gr.value=settings.gravity;gr.setAttribute('aria-label','Gravity');
    gr.oninput=()=>{if(gr.value!=='')settings.gravity=+gr.value};gr.onchange=commit;add('Gravity',gr);
    const sh=document.createElement('input');sh.type='checkbox';sh.checked=settings.shadows;sh.setAttribute('aria-label','Shadows');
    sh.onchange=()=>{settings.shadows=sh.checked;applySettings();commit()};add('Shadows',sh);
    sec('Look');
    const mk=(key,label)=>{const c=document.createElement('input');c.type='checkbox';c.checked=settings[key];c.setAttribute('aria-label',label);c.onchange=()=>{settings[key]=c.checked;applySettings();commit()};add(label,c)};
    mk('bloom','Bloom');mk('vignette','Vignette');mk('filmic','Filmic tone');mk('fog','Fog');
    const bsr=document.createElement('input');bsr.type='number';bsr.step=.1;bsr.min=0;bsr.value=settings.bloomStrength;bsr.setAttribute('aria-label','Bloom strength');
    bsr.oninput=()=>{if(bsr.value!=='')settings.bloomStrength=+bsr.value;applySettings()};bsr.onchange=commit;add('Bloom amt',bsr);
    if(!composer){const n=document.createElement('div');n.className='empty';n.textContent='Bloom and vignette need the post-processing libraries, which did not load.';el.appendChild(n)}
    const n2=document.createElement('div');n2.className='empty';n2.textContent='Bloom and vignette show on the desktop view. They are turned off inside a VR headset.';el.appendChild(n2);
    sec('Shortcuts');
    const h=document.createElement('div');h.className='empty';
    h.innerHTML='<kbd>W</kbd> move · <kbd>E</kbd> rotate · <kbd>R</kbd> scale<br><kbd>Ctrl</kbd>+<kbd>Z</kbd> undo · <kbd>Ctrl</kbd>+<kbd>D</kbd> duplicate<br><kbd>Del</kbd> delete · <kbd>F</kbd> focus<br><br>Select an object to edit its transform, physics and script. In VR, grabbable objects are picked up with the trigger and can be thrown if they have a dynamic rigidbody.';
    el.appendChild(h); return;
  }
  const u=o.userData;
  sec('Object');
  const name=document.createElement('input');name.type='text';name.value=o.name;name.setAttribute('aria-label','Name');
  name.oninput=()=>{o.name=name.value||'Untitled';const c=$('#list [aria-current] b');if(c)c.textContent=o.name};name.onchange=commit;add('Name',name);
  sec('Transform');
  el.appendChild(numField('Position',()=>o.position.toArray(),a=>o.position.fromArray(a),.1));
  el.appendChild(numField('Rotation°',()=>[o.rotation.x,o.rotation.y,o.rotation.z].map(R2D),a=>o.rotation.set(...a.map(D2R)),5));
  el.appendChild(numField('Scale',()=>o.scale.toArray(),a=>o.scale.fromArray(a),.1));
  const ps=document.createElement('select');ps.setAttribute('aria-label','Parent');
  const none=document.createElement('option');none.value='-1';none.textContent='(none)';ps.appendChild(none);
  entities.forEach((e,i)=>{if(e===o||isDesc(e,o))return;const op=document.createElement('option');op.value=String(i);op.textContent=' '.repeat(depth(e)*2)+e.name;ps.appendChild(op)});
  ps.value=String(entities.indexOf(o.parent));
  ps.onchange=()=>{const p=+ps.value>=0?entities[+ps.value]:null;setParent(o,p);renderList();renderInspector();commit()};
  add('Parent',ps);
  if(u.type!=='model'){
    sec(u.light?'Light':'Material');
    const col=document.createElement('input');col.type='color';col.value=u.color;col.setAttribute('aria-label','Color');
    col.oninput=()=>{u.color=col.value;if(u.light){u.light.color.set(col.value);u.marker.material.color.set(col.value)}else if(u.type==='camera'){u.marker.material.color.set(col.value)}else o.material.color.set(col.value);const sw=$('#list [aria-current] i');if(sw)sw.style.background=col.value};
    col.onchange=commit;add('Color',col);
    if(u.light){const it=document.createElement('input');it.type='number';it.step=.1;it.min=0;it.value=u.light.intensity;it.setAttribute('aria-label','Intensity');
      it.oninput=()=>{u.light.intensity=Math.max(0,+it.value||0)};it.onchange=commit;add('Intensity',it)}
  }
  if(!u.light){
    sec('Physics');
    const bs=document.createElement('select');bs.setAttribute('aria-label','Rigidbody');
    [['none','None'],['static','Static collider'],['dynamic','Dynamic rigidbody']].forEach(([v,t])=>{const op=document.createElement('option');op.value=v;op.textContent=t;bs.appendChild(op)});
    bs.value=u.body;bs.onchange=()=>{u.body=bs.value;renderList();commit()};add('Rigidbody',bs);
    const ms=document.createElement('input');ms.type='number';ms.step=.1;ms.min=.05;ms.value=u.mass;ms.setAttribute('aria-label','Mass');
    ms.oninput=()=>{u.mass=Math.max(.05,+ms.value||1)};ms.onchange=commit;add('Mass',ms);
    add('Trigger',ck(u.trigger,v=>{u.trigger=v},'Trigger volume'));
    sec('Interaction');
    const g=document.createElement('input');g.type='checkbox';g.checked=u.grab;g.setAttribute('aria-label','Grabbable');
    g.onchange=()=>{u.grab=g.checked;commit()};add('Grabbable',g);
    const b=document.createElement('select');b.setAttribute('aria-label','Behavior');
    [['none','None'],['spin','Spin'],['bob','Bob up and down']].forEach(([v,t])=>{const op=document.createElement('option');op.value=v;op.textContent=t;b.appendChild(op)});
    b.value=u.behavior;b.onchange=()=>{u.behavior=b.value;commit()};add('Behavior',b);
    sec('Script');
    const ta=document.createElement('textarea');ta.className='code';ta.spellcheck=false;ta.value=u.script;ta.placeholder='No script. Press "Add script" for a template.';ta.setAttribute('aria-label','Script');
    ta.oninput=()=>{u.script=ta.value};ta.onchange=()=>{commit();renderList()};
    ta.addEventListener('keydown',e=>{if(e.key==='Tab'){e.preventDefault();const s=ta.selectionStart;ta.setRangeText('  ',s,ta.selectionEnd,'end');u.script=ta.value}});
    const wrapTa=document.createElement('div');wrapTa.style.padding='3px 12px';wrapTa.appendChild(ta);el.appendChild(wrapTa);
    if(!u.script){const bt=document.createElement('button');bt.textContent='Add script';bt.onclick=()=>{u.script=SCRIPT_TEMPLATE;ta.value=u.script;commit();renderList()};const r=document.createElement('div');r.className='row';r.appendChild(bt);el.appendChild(r)}
  }
  const opt=(vals,cur,cb,label)=>{const s=document.createElement('select');s.setAttribute('aria-label',label);vals.forEach(([v,t])=>{const op=document.createElement('option');op.value=v;op.textContent=t;s.appendChild(op)});s.value=cur;s.onchange=()=>{cb(s.value);commit()};return s};
  const nm=(val,step,cb,label,min)=>{const i=document.createElement('input');i.type='number';i.step=step;if(min!==undefined)i.min=min;i.value=val;i.setAttribute('aria-label',label);i.oninput=()=>{if(i.value!=='')cb(+i.value)};i.onchange=commit;return i};
  const ck=(val,cb,label)=>{const i=document.createElement('input');i.type='checkbox';i.checked=val;i.setAttribute('aria-label',label);i.onchange=()=>{cb(i.checked);commit()};return i};
  if(o.isMesh){
    sec('Surface');
    add('Metal',nm(u.mat.metal,.1,v=>{u.mat.metal=Math.min(Math.max(v,0),1);applyMat(o)},'Metalness',0));
    add('Rough',nm(u.mat.rough,.1,v=>{u.mat.rough=Math.min(Math.max(v,0),1);applyMat(o)},'Roughness',0));
    const em=document.createElement('input');em.type='color';em.value=u.mat.emissive;em.setAttribute('aria-label','Emissive color');
    em.oninput=()=>{u.mat.emissive=em.value;applyMat(o)};em.onchange=commit;add('Glow color',em);
    add('Glow',nm(u.mat.ei,.1,v=>{u.mat.ei=Math.max(0,v);applyMat(o)},'Glow strength',0));
    add('Opacity',nm(u.mat.opacity,.1,v=>{u.mat.opacity=Math.min(Math.max(v,.05),1);applyMat(o)},'Opacity',.05));
  }
  if(u.type==='camera'){
    sec('Camera');
    add('Field of view',nm(u.fov,5,v=>{u.fov=Math.min(Math.max(v,20),120)},'Field of view',20));
    const ch=document.createElement('div');ch.className='empty';ch.textContent='In Play on the desktop, the first camera in the hierarchy becomes the game view.';el.appendChild(ch);
  }
  sec('Audio');
  add('Sound',opt([['none','None'],['blip','Blip'],['chime','Chime'],['drum','Drum'],['hum','Hum (loops)']],u.audio.sound,v=>{u.audio.sound=v},'Sound'));
  add('Trigger',opt([['start','On play'],['collide','On collision']],u.audio.trigger,v=>{u.audio.trigger=v},'Trigger'));
  add('Volume',nm(u.audio.vol,.1,v=>{u.audio.vol=Math.min(Math.max(v,0),1)},'Volume',0));
  sec('Particles');
  add('Emit',ck(u.particles.on,v=>{u.particles.on=v},'Emit particles'));
  const pc=document.createElement('input');pc.type='color';pc.value=u.particles.color;pc.setAttribute('aria-label','Particle color');pc.oninput=()=>{u.particles.color=pc.value};pc.onchange=commit;add('Color',pc);
  add('Rate /s',nm(u.particles.rate,5,v=>{u.particles.rate=Math.max(1,v)},'Rate',1));
  add('Speed',nm(u.particles.speed,.2,v=>{u.particles.speed=Math.max(.1,v)},'Speed',.1));
  sec('Animation');
  add('Play',ck(u.anim.on,v=>{u.anim.on=v},'Play animation on start'));
  add('Length s',nm(u.anim.dur,.5,v=>{u.anim.dur=Math.max(.1,v)},'Length',.1));
  add('Loop',ck(u.anim.loop,v=>{u.anim.loop=v},'Loop animation'));
  const kt=nm(u.anim.keys.length?r2(u.anim.keys[u.anim.keys.length-1].t+1):0,.5,()=>{},'Key time',0);kt.style.flex='1';
  const kb=document.createElement('button');kb.textContent='Add key';
  kb.onclick=()=>{const t=Math.max(0,+kt.value||0);
    u.anim.keys=u.anim.keys.filter(k=>k.t!==t);
    u.anim.keys.push({t,p:o.position.toArray().map(r2),r:[o.rotation.x,o.rotation.y,o.rotation.z].map(x=>r2(R2D(x))),s:o.scale.toArray().map(r2)});
    u.anim.keys.sort((a,b)=>a.t-b.t);commit();renderInspector()};
  const kr=document.createElement('div');kr.style.cssText='display:flex;gap:6px;min-width:0';kr.append(kt,kb);add('Key at s',kr);
  u.anim.keys.forEach((k,i)=>{const d=document.createElement('div');d.className='field';const l=document.createElement('label');l.textContent='t = '+k.t;const x=document.createElement('button');x.textContent='Remove key';x.onclick=()=>{u.anim.keys.splice(i,1);commit();renderInspector()};d.append(l,x);el.appendChild(d)});
  const hint=document.createElement('div');hint.className='empty';hint.textContent='Pose the object, set a time, press Add key. Two or more keys make a clip that runs in Play.';el.appendChild(hint);
  sec('Animator');
  const AN=u.animator;
  add('Enabled',ck(AN.enabled,v=>{AN.enabled=v},'Enable animator'));
  AN.states.forEach((s,i)=>{
    const r=document.createElement('div');r.className='field';
    const l=document.createElement('label');l.textContent='State '+(i+1);
    const box=document.createElement('div');box.style.cssText='display:grid;grid-template-columns:1fr 1fr;gap:4px;min-width:0';
    const ni=document.createElement('input');ni.type='text';ni.value=s.name;ni.setAttribute('aria-label','State name');
    ni.onchange=()=>{const old=s.name;s.name=ni.value.trim()||old;AN.transitions.forEach(t=>{if(t.from===old)t.from=s.name;if(t.to===old)t.to=s.name});if(AN.start===old)AN.start=s.name;commit();renderInspector()};
    const rm=document.createElement('button');rm.textContent='Remove';
    rm.onclick=()=>{AN.states.splice(i,1);AN.transitions=AN.transitions.filter(t=>t.from!==s.name&&t.to!==s.name);if(AN.start===s.name)AN.start=AN.states[0]?AN.states[0].name:'';commit();renderInspector()};
    box.append(ni,opt([['none','Idle'],['spin','Spin'],['bob','Bob'],['clip','Play clip']],s.motion,v=>{s.motion=v},'Motion'),nm(s.speed,.1,v=>{s.speed=Math.max(0,v)},'Speed',0),rm);
    r.append(l,box);el.appendChild(r);
  });
  if(AN.states.length) add('Start in',opt(AN.states.map(s=>[s.name,s.name]),AN.start||AN.states[0].name,v=>{AN.start=v},'Start state'));
  AN.transitions.forEach((t,i)=>{
    const names=AN.states.map(s=>s.name);
    const d=document.createElement('div');d.className='field';
    const l=document.createElement('label');l.textContent='Go '+(i+1);
    const box=document.createElement('div');box.style.cssText='display:grid;grid-template-columns:1fr 1fr;gap:4px;min-width:0';
    const pi=document.createElement('input');pi.type='text';pi.placeholder='parameter';pi.value=t.param;pi.setAttribute('aria-label','Parameter name');
    pi.onchange=()=>{t.param=pi.value.trim();commit()};
    const rm=document.createElement('button');rm.textContent='Remove';rm.onclick=()=>{AN.transitions.splice(i,1);commit();renderInspector()};
    box.append(
      opt([['*','Any state'],...names.map(n=>[n,n])],t.from,v=>{t.from=v},'From state'),
      opt(names.map(n=>[n,n]),t.to,v=>{t.to=v},'To state'),
      pi,
      opt([['>','>'],['<','<'],['=','=']],t.op,v=>{t.op=v},'Operator'),
      nm(t.val,1,v=>{t.val=v},'Value'),
      nm(t.after,.5,v=>{t.after=Math.max(0,v)},'After seconds',0),
      rm);
    d.append(l,box);el.appendChild(d);
  });
  const arow=document.createElement('div');arow.className='row';
  const addS=document.createElement('button');addS.textContent='Add state';
  addS.onclick=()=>{const n='state'+(AN.states.length+1);AN.states.push({name:n,motion:'none',speed:1});if(!AN.start)AN.start=n;commit();renderInspector()};
  const addT=document.createElement('button');addT.textContent='Add transition';addT.disabled=!AN.states.length;
  addT.onclick=()=>{AN.transitions.push({from:'*',to:AN.states[Math.min(1,AN.states.length-1)].name,param:'',op:'>',val:0,after:2});commit();renderInspector()};
  arow.append(addS,addT);el.appendChild(arow);
  const ah=document.createElement('div');ah.className='empty';
  ah.textContent='A transition row is: from, to, parameter, operator, value, exit time in seconds. It fires when the condition holds and the exit time has passed. Set parameters from a script with api.setParam(self, "name", 1). "Play clip" runs this object\'s keyframe animation.';
  el.appendChild(ah);
  const row=document.createElement('div');row.className='row';
  const dup=document.createElement('button');dup.textContent='Duplicate';dup.onclick=duplicate;
  const del=document.createElement('button');del.textContent='Delete';del.className='danger';del.onclick=removeSelected;
  const pf=document.createElement('button');pf.textContent='Save as prefab';pf.onclick=()=>savePrefab(o);
  row.append(dup,pf,del);el.appendChild(row);
}
function syncTransformFields(){
  if(!selected) return; const o=selected;
  const vals={Position:o.position.toArray(),'Rotation°':[o.rotation.x,o.rotation.y,o.rotation.z].map(R2D),Scale:o.scale.toArray()};
  for(const k in vals) vals[k].forEach((v,i)=>{const inp=$('#insp [data-k="'+k+i+'"]');if(inp&&document.activeElement!==inp)inp.value=r2(v)});
}
function duplicate(){
  if(!selected||playing) return;
  const d=entry(selected,[selected]); d.name=selected.name+' copy'; d.pos[0]+=.6;
  const n=makeEntity(d,isEnt(selected.parent)?selected.parent:null); if(n){sortEntities();select(n);commit()}
}
function removeSelected(){
  if(!selected||playing) return;
  tc.detach(); removeEntity(selected); select(null); commit();
}

/* ---------- glTF import ---------- */
$('#bModel').onclick=()=>$('#file').click();
$('#file').onchange=e=>{
  const f=e.target.files[0]; if(!f) return;
  const fr=new FileReader();
  fr.onload=()=>{
    try{
      new THREE.GLTFLoader().parse(fr.result,'',g=>{
        const w=new THREE.Group(), sc=g.scene; w.add(sc);
        let b=new THREE.Box3().setFromObject(w), sz=b.getSize(new THREE.Vector3());
        sc.scale.setScalar(1/Math.max(sz.x,sz.y,sz.z,1e-6));
        b=new THREE.Box3().setFromObject(w); const c=b.getCenter(new THREE.Vector3());
        sc.position.set(-c.x,-b.min.y,-c.z);
        const id='m'+Date.now(); modelCache.set(id,w);
        const o=makeEntity({type:'model',model:id,name:f.name.replace(/\.[^.]+$/,''),pos:[r2(cam.target.x),0,r2(cam.target.z)],grab:true});
        select(o);renderList();commit();log('Imported '+f.name,'ok');
      },err=>{log('Could not read model: '+(err&&err.message||'unsupported file'),'err')});
    }catch(err){log('Could not read model: '+err.message,'err')}
  };
  fr.readAsArrayBuffer(f); e.target.value='';
};

/* ---------- orbit camera + picking ---------- */
function applyCam(){
  if(renderer.xr.isPresenting) return;
  cam.phi=Math.min(Math.max(cam.phi,.1),Math.PI/2-.02); cam.dist=Math.min(Math.max(cam.dist,1),60);
  camera.position.set(cam.target.x+cam.dist*Math.sin(cam.phi)*Math.sin(cam.theta),cam.target.y+cam.dist*Math.cos(cam.phi),cam.target.z+cam.dist*Math.sin(cam.phi)*Math.cos(cam.theta));
  camera.lookAt(cam.target);
}
const ray=new THREE.Raycaster(), ndc=new THREE.Vector2();
function setNdc(e){const r=canvas.getBoundingClientRect();ndc.set(((e.clientX-r.left)/r.width)*2-1,-((e.clientY-r.top)/r.height)*2+1)}
function pick(e){
  setNdc(e); ray.setFromCamera(ndc,camera);
  for(const h of ray.intersectObjects(entities,true)){let o=h.object;while(o&&!o.userData.isEntity)o=o.parent;if(o)return o}
  return null;
}
const ptrs=new Map(); let mode=null,last=null,pinch=0,moved=0,downPick=null;
canvas.addEventListener('contextmenu',e=>e.preventDefault());
canvas.addEventListener('pointerdown',e=>{
  if(tc.axis&&selected&&!playing) return;
  canvas.setPointerCapture(e.pointerId); ptrs.set(e.pointerId,e); moved=0; last={x:e.clientX,y:e.clientY};
  if(ptrs.size===2){mode='pinch';const[a,b]=[...ptrs.values()];pinch=Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY);return}
  downPick=playing?null:pick(e);
  mode=(e.button===2||e.button===1||e.shiftKey)?'pan':'orbit';
});
canvas.addEventListener('pointermove',e=>{
  if(!ptrs.has(e.pointerId)) return; ptrs.set(e.pointerId,e);
  if(mode==='pinch'&&ptrs.size>=2){const[a,b]=[...ptrs.values()];const d=Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY);cam.dist*=pinch/d;pinch=d;return}
  const dx=e.clientX-last.x,dy=e.clientY-last.y; last={x:e.clientX,y:e.clientY}; moved+=Math.abs(dx)+Math.abs(dy);
  if(mode==='orbit'){cam.theta-=dx*.006;cam.phi-=dy*.006}
  else if(mode==='pan'){const s=cam.dist*.0016,right=new THREE.Vector3().setFromMatrixColumn(camera.matrix,0);cam.target.addScaledVector(right,-dx*s);cam.target.y=Math.max(0,cam.target.y+dy*s)}
});
canvas.addEventListener('pointerup',e=>{
  const tap=moved<5&&ptrs.size===1&&mode!=='pinch'&&mode!=='pan'&&ptrs.has(e.pointerId);
  ptrs.delete(e.pointerId);
  if(tap&&!playing) select(downPick);
  if(!ptrs.size) mode=null; else if(ptrs.size===1) mode='orbit';
});
canvas.addEventListener('pointercancel',e=>{ptrs.delete(e.pointerId);if(!ptrs.size)mode=null});
canvas.addEventListener('wheel',e=>{e.preventDefault();cam.dist*=Math.exp(e.deltaY*.001)},{passive:false});

/* ---------- audio (synthesized, no asset files) ---------- */
let actx=null; const humNodes=[];
function ensureAudio(){
  if(!actx){try{actx=new (window.AudioContext||window.webkitAudioContext)()}catch(e){}}
  if(actx&&actx.state==='suspended') actx.resume();
  return actx;
}
function tone(kind,vol){
  const c=ensureAudio(); if(!c) return null; const t=c.currentTime;
  const g=c.createGain(), o=c.createOscillator(); o.connect(g); g.connect(c.destination);
  const env=(peak,len)=>{g.gain.setValueAtTime(peak,t);g.gain.exponentialRampToValueAtTime(.001,t+len);o.start(t);o.stop(t+len+.02)};
  if(kind==='blip'){o.type='square';o.frequency.setValueAtTime(520,t);o.frequency.exponentialRampToValueAtTime(900,t+.08);env(vol*.2,.15)}
  else if(kind==='chime'){o.type='sine';o.frequency.setValueAtTime(988,t);env(vol*.35,.9)}
  else if(kind==='drum'){o.type='sine';o.frequency.setValueAtTime(150,t);o.frequency.exponentialRampToValueAtTime(45,t+.25);env(vol*.6,.3)}
  else if(kind==='hum'){o.type='sine';o.frequency.value=110;g.gain.value=vol*.08;o.start(t);return {o,g}}
  return null;
}
function soundOn(o,trigger){
  const u=o.userData,a=u.audio; if(!a||a.sound==='none'||a.trigger!==trigger||u.dead) return;
  const now=performance.now(); if(now-(u.lastSnd||0)<150) return; u.lastSnd=now;
  const n=tone(a.sound,a.vol); if(n) humNodes.push(n);
}
function stopAudio(){humNodes.splice(0).forEach(n=>{try{n.o.stop()}catch(e){}})}

/* ---------- particles ---------- */
const fx=[];
function setupFx(o){
  const p=o.userData.particles; if(!p||!p.on) return;
  const N=240, geo=new THREE.BufferGeometry();
  geo.setAttribute('position',new THREE.BufferAttribute(new Float32Array(N*3),3));
  const mat=new THREE.PointsMaterial({color:p.color,size:p.size,transparent:true,opacity:.85,depthWrite:false,blending:THREE.AdditiveBlending});
  const pts=new THREE.Points(geo,mat); pts.frustumCulled=false; scene.add(pts);
  const s={o,pts,N,pos:geo.attributes.position,vel:new Float32Array(N*3),age:new Float32Array(N).fill(-1),acc:0,p};
  for(let i=0;i<N;i++) s.pos.setXYZ(i,0,-999,0);
  fx.push(s);
}
function updateFx(dt){
  const w=new THREE.Vector3();
  fx.forEach(s=>{
    const p=s.p; s.o.getWorldPosition(w);
    if(!s.o.userData.dead) s.acc+=dt*p.rate;
    while(s.acc>=1){
      s.acc-=1; const i=s.age.findIndex(a=>a<0); if(i<0) break;
      s.age[i]=0; s.pos.setXYZ(i,w.x,w.y,w.z);
      const a=Math.random()*Math.PI*2, up=Math.random()*.6+.4;
      s.vel[i*3]=Math.cos(a)*.35*p.speed; s.vel[i*3+1]=up*p.speed; s.vel[i*3+2]=Math.sin(a)*.35*p.speed;
    }
    for(let i=0;i<s.N;i++){
      if(s.age[i]<0) continue; s.age[i]+=dt;
      if(s.age[i]>p.life){s.age[i]=-1;s.pos.setXYZ(i,0,-999,0);continue}
      s.pos.setXYZ(i,s.pos.getX(i)+s.vel[i*3]*dt,s.pos.getY(i)+s.vel[i*3+1]*dt,s.pos.getZ(i)+s.vel[i*3+2]*dt);
    }
    s.pos.needsUpdate=true;
  });
}
function clearFx(){fx.splice(0).forEach(s=>{scene.remove(s.pts);s.pts.geometry.dispose();s.pts.material.dispose()})}

/* ---------- keyframe animation ---------- */
function evalAnim(o,t){
  const a=o.userData.anim,k=a.keys; if(!k||k.length<2) return false;
  const dur=Math.max(a.dur,k[k.length-1].t,.01), tt=a.loop?(t%dur):Math.min(t,dur);
  let i=0; while(i<k.length-2&&tt>k[i+1].t) i++;
  const A=k[i],B=k[i+1], f=B.t===A.t?0:Math.min(Math.max((tt-A.t)/(B.t-A.t),0),1);
  const lp=(x,y)=>x+(y-x)*f;
  o.position.set(lp(A.p[0],B.p[0]),lp(A.p[1],B.p[1]),lp(A.p[2],B.p[2]));
  o.scale.set(lp(A.s[0],B.s[0]),lp(A.s[1],B.s[1]),lp(A.s[2],B.s[2]));
  const qa=new THREE.Quaternion().setFromEuler(new THREE.Euler(...A.r.map(D2R))), qb=new THREE.Quaternion().setFromEuler(new THREE.Euler(...B.r.map(D2R)));
  o.quaternion.copy(qa.slerp(qb,f)); return true;
}
function smOf(o){
  const u=o.userData,A=u.animator; if(!A||!A.states.length) return null;
  if(!u.sm) u.sm={cur:(A.states.find(s=>s.name===A.start)||A.states[0]).name,t:0,params:{}};
  return u.sm;
}
function stepAnimator(o,u,dt,x){
  const A=u.animator, sm=smOf(o); if(!sm) return;
  sm.t+=dt;
  for(const tr of A.transitions){
    if(tr.from!=='*'&&tr.from!==sm.cur) continue;
    if(tr.after>0&&sm.t<tr.after) continue;
    if(tr.param){
      const v=sm.params[tr.param]||0, ok=tr.op==='>'?v>tr.val:tr.op==='<'?v<tr.val:v===tr.val;
      if(!ok) continue;
    }else if(!(tr.after>0)) continue;
    if(!A.states.some(s=>s.name===tr.to)) continue;
    sm.cur=tr.to; sm.t=0; break;
  }
  const st=A.states.find(s=>s.name===sm.cur); if(!st) return;
  if(st.motion==='spin') o.rotation.y+=dt*1.4*st.speed;
  else if(st.motion==='bob') o.position.y=x.p.y+Math.sin(sm.t*2*st.speed)*.15;
  else if(st.motion==='clip') evalAnim(o,sm.t*st.speed);
}
/* grid pathfinding over static colliders (flat ground, 0.5 m cells, 30 m square) */
const NAV={cs:.5,n:60,blocked:null};
function buildNav(){
  const n=NAV.n; NAV.blocked=new Uint8Array(n*n); const b=new THREE.Box3();
  const ci=v=>Math.floor(v/NAV.cs)+n/2;
  entities.forEach(o=>{
    const u=o.userData; if(u.light||u.body!=='static'||u.dead) return;
    b.setFromObject(o); if(b.min.y>1.6||b.max.y<.2) return;
    const x0=Math.max(0,ci(b.min.x-.3)),x1=Math.min(n-1,ci(b.max.x+.3)),z0=Math.max(0,ci(b.min.z-.3)),z1=Math.min(n-1,ci(b.max.z+.3));
    for(let z=z0;z<=z1;z++)for(let x=x0;x<=x1;x++)NAV.blocked[z*n+x]=1;
  });
}
function findPath(sx,sz,gx,gz){
  const n=NAV.n,B=NAV.blocked; if(!B) return null;
  const ci=v=>Math.floor(v/NAV.cs)+n/2, wc=c=>(c-n/2+.5)*NAV.cs;
  const scx=ci(sx),scz=ci(sz),gcx=ci(gx),gcz=ci(gz);
  const inR=(x,z)=>x>=0&&z>=0&&x<n&&z<n;
  if(!inR(scx,scz)||!inR(gcx,gcz)||B[gcz*n+gcx]) return null;
  const s=scz*n+scx, goal=gcz*n+gcx;
  const g=new Float32Array(n*n).fill(1e9), from=new Int32Array(n*n).fill(-1), closed=new Uint8Array(n*n);
  const h=(x,z)=>Math.hypot(x-gcx,z-gcz);
  const open=[[h(scx,scz),s]]; g[s]=0;
  while(open.length){
    let bi=0; for(let i=1;i<open.length;i++) if(open[i][0]<open[bi][0]) bi=i;
    const cur=open.splice(bi,1)[0][1];
    if(cur===goal) break; if(closed[cur]) continue; closed[cur]=1;
    const cx=cur%n,cz=(cur/n)|0;
    for(let dz=-1;dz<=1;dz++)for(let dx=-1;dx<=1;dx++){
      if(!dx&&!dz) continue; const nx=cx+dx,nz=cz+dz; if(!inR(nx,nz)) continue;
      const ni=nz*n+nx; if(B[ni]||closed[ni]) continue;
      if(dx&&dz&&(B[cz*n+nx]||B[nz*n+cx])) continue;
      const c=g[cur]+(dx&&dz?1.414:1);
      if(c<g[ni]){g[ni]=c;from[ni]=cur;open.push([c+h(nx,nz),ni])}
    }
  }
  if(goal!==s&&from[goal]<0) return null;
  const cells=[]; for(let c=goal;c!==s&&c>=0;c=from[c]) cells.push(c);
  const pts=cells.reverse().map(c=>[wc(c%n),wc((c/n)|0)]);
  if(pts.length) pts[pts.length-1]=[gx,gz]; return pts;
}
function navTo(o,gx,gz,speed,dt){
  const u=o.userData; let nv=u.nav;
  if(!nv||nv.gx!==gx||nv.gz!==gz) nv=u.nav={gx,gz,path:findPath(o.position.x,o.position.z,gx,gz)||[[gx,gz]],i:0};
  const wp=nv.path[nv.i]; if(!wp) return true;
  const dx=wp[0]-o.position.x,dz=wp[1]-o.position.z,d=Math.hypot(dx,dz),step=speed*dt;
  if(d<=Math.max(step,.05)){o.position.x=wp[0];o.position.z=wp[1];nv.i++;return nv.i>=nv.path.length}
  o.position.x+=dx/d*step; o.position.z+=dz/d*step; o.rotation.y=Math.atan2(dx,dz); return false;
}
function destroyEntity(o){
  if(!o||!playing) return;
  subtree(o).forEach(x=>{const u=x.userData;if(u.dead)return;u.dead=true;x.visible=false;if(u.pb){if(pw)pw.removeBody(u.pb);u.pb=null}});
}

/* ---------- physics ---------- */
let pw=null; const tmpBox=new THREE.Box3(), tmpV=new THREE.Vector3(), tmpQ=new THREE.Quaternion();
function buildPhysics(){
  pw=new CANNON.World(); pw.gravity.set(0,settings.gravity,0); pw.solver.iterations=10;
  const g=new CANNON.Body({mass:0}); g.addShape(new CANNON.Plane()); g.quaternion.setFromAxisAngle(new CANNON.Vec3(1,0,0),-Math.PI/2); pw.addBody(g);
  entities.forEach(addBody);
}
function addBody(o){
  {
    const u=o.userData; u.pb=null;
    if(!pw||u.light||u.type==='camera'||u.body==='none'||o.parent!==world) return;
    let shape,off=null;
    if(u.type==='model'){
      const q=o.quaternion.clone(); o.quaternion.identity(); o.updateMatrixWorld(true);
      tmpBox.setFromObject(o); const sz=tmpBox.getSize(new THREE.Vector3()); o.quaternion.copy(q);
      shape=new CANNON.Box(new CANNON.Vec3(sz.x/2,sz.y/2,sz.z/2)); off=new CANNON.Vec3(0,sz.y/2,0);
    }else{
      o.geometry.computeBoundingBox(); const sz=o.geometry.boundingBox.getSize(new THREE.Vector3()).multiply(o.scale);
      if(u.type==='sphere') shape=new CANNON.Sphere(Math.max(sz.x,sz.y,sz.z)/2);
      else shape=new CANNON.Box(new CANNON.Vec3(Math.max(sz.x,.02)/2,Math.max(sz.y,.02)/2,Math.max(sz.z,.02)/2));
    }
    const b=new CANNON.Body({mass:u.body==='static'?0:u.mass}); b.addShape(shape,off||undefined);
    b.position.copy(o.position); b.quaternion.copy(o.quaternion); b.linearDamping=.05; b.angularDamping=.1; b.collisionResponse=!u.trigger;
    b.entity=o; b.addEventListener('collide',ev=>{try{if(Math.abs(ev.contact.getImpactVelocityAlongNormal())>1)soundOn(o,'collide')}catch(e){}const s=scripts.find(x=>x.o===o);const other=ev.body&&ev.body.entity;if(s&&s.fns.collide&&other)safe(s,'collide',()=>s.fns.collide(o,other,api))});
    pw.addBody(b); u.pb=b; u.lastPos=o.position.clone();
  }
}
function stepPhysics(dt){
  if(!pw) return;
  entities.forEach(o=>{const u=o.userData;if(!u.pb||!u.held)return;
    o.getWorldPosition(tmpV); o.getWorldQuaternion(tmpQ);
    u.pb.velocity.set(0,0,0); u.pb.angularVelocity.set(0,0,0);
    u.pb.position.set(tmpV.x,tmpV.y,tmpV.z); u.pb.quaternion.set(tmpQ.x,tmpQ.y,tmpQ.z,tmpQ.w);
    u.throwV=u.throwV||new THREE.Vector3(); u.throwV.copy(tmpV).sub(u.lastPos).divideScalar(Math.max(dt,1e-3)); u.lastPos.copy(tmpV);
  });
  pw.step(1/60,dt,3);
  entities.forEach(o=>{const u=o.userData;if(!u.pb||u.body!=='dynamic'||u.held)return;
    o.position.set(u.pb.position.x,u.pb.position.y,u.pb.position.z); o.quaternion.set(u.pb.quaternion.x,u.pb.quaternion.y,u.pb.quaternion.z,u.pb.quaternion.w)});
}

/* ---------- scripting ---------- */
const keys=new Set(); let scripts=[], simTime=0;
addEventListener('keydown',e=>{if(!e.target.matches('input,textarea,select'))keys.add(e.code)});
addEventListener('keyup',e=>keys.delete(e.code));
const hudEl=document.createElement('div'); hudEl.id='gamehud'; wrap.appendChild(hudEl);
const api={
  log:m=>log(String(m)), key:c=>keys.has(c), get time(){return simTime},
  find:n=>entities.find(o=>o.name===n)||null,
  impulse:(o,x,y,z)=>{const b=o&&o.userData.pb;if(b&&b.mass>0)b.applyImpulse(new CANNON.Vec3(x,y,z),new CANNON.Vec3(0,0,0))},
  setColor:(o,c)=>{if(o&&o.material)o.material.color.set(c)},
  spawn:(name,x,y,z)=>spawnPrefab(name,[x,y,z]),
  destroy:o=>destroyEntity(o),
  play:(o,kind)=>{const n=tone(kind||'blip',.6);if(n)humNodes.push(n)},
  raycast:(from,dir,max)=>{
    ray.set(new THREE.Vector3(...from),new THREE.Vector3(...dir).normalize()); ray.far=max||50;
    const h=ray.intersectObjects(entities.filter(e=>!e.userData.dead),true)[0]; ray.far=Infinity;
    if(!h) return null; let o=h.object; while(o&&!o.userData.isEntity) o=o.parent;
    return o?{object:o,distance:h.distance}:null;
  },
  THREE,
  hud:t=>{hudEl.textContent=String(t==null?'':t)},
  save:(k,v)=>{try{localStorage.setItem('foundry-game:'+k,JSON.stringify(v))}catch(e){}},
  load:(k,dflt)=>{try{const s=localStorage.getItem('foundry-game:'+k);return s===null?dflt:JSON.parse(s)}catch(e){return dflt}},
  setParam:(o,k,v)=>{const sm=smOf(o);if(sm)sm.params[k]=v},
  setState:(o,name)=>{const sm=smOf(o);if(sm){sm.cur=name;sm.t=0}},
  state:o=>{const sm=smOf(o);return sm?sm.cur:null},
  path:(from,to)=>findPath(from[0],from[1],to[0],to[1]),
  navTo:(o,x,z,speed,dt)=>navTo(o,x,z,speed||1.5,dt||1/60)
};
function safe(s,what,fn){try{fn()}catch(e){if(!s.failed){s.failed=true;log(s.o.name+'.'+what+': '+e.message,'err')}}}
function compile(o){
  const code=o.userData.script; if(!code||!code.trim()) return null;
  try{
    const fns=new Function('self','api',code+'\n;return {start:typeof start==="function"?start:null,update:typeof update==="function"?update:null,collide:typeof collide==="function"?collide:null};')(o,api);
    return {o,fns,failed:false};
  }catch(e){log(o.name+': script error: '+e.message,'err');return null}
}

/* ---------- play mode ---------- */
let snapshot=null; const clock=new THREE.Clock();
function startPlay(){
  if(playing) return;
  snapshot=entities.map(o=>({o,p:o.position.clone(),q:o.quaternion.clone(),s:o.scale.clone()}));
  playing=true; simTime=0; tc.detach(); selBox.visible=false; grid.visible=false;
  $('#bPlay').textContent='■ Stop'; setStatus('playing');
  buildPhysics(); scripts=entities.map(compile).filter(Boolean);
  scripts.forEach(s=>{if(s.fns.start)safe(s,'start',()=>s.fns.start(s.o,api))});
  entities.forEach(o=>{o.userData.sm=null;o.userData.nav=null;if(o.userData.type==='camera')o.userData.marker.visible=false}); buildNav();
  entities.forEach(setupFx); entities.forEach(o=>soundOn(o,'start'));
  const n=entities.filter(o=>o.userData.pb).length; log('Play started · '+n+' physics bodies · '+scripts.length+' scripts','ok');
}
function stopPlay(){
  if(!playing) return;
  entities.filter(o=>o.userData.spawned).forEach(removeEntity);
  stopAudio(); clearFx(); hudEl.textContent='';
  entities.forEach(o=>{const u=o.userData; if(u.held){u.held.userData.held=null;const pp=u.prevParent||world;u.held=null;pp.attach(o)} u.dead=false;o.visible=true;if(u.type==='camera')u.marker.visible=true});
  if(snapshot){snapshot.forEach(x=>{x.o.position.copy(x.p);x.o.quaternion.copy(x.q);x.o.scale.copy(x.s);x.o.userData.pb=null})}
  snapshot=null; pw=null; scripts=[]; playing=false; grid.visible=true;
  $('#bPlay').textContent='▶ Play'; setStatus('edit mode');
  select(selected); syncTransformFields();
}
$('#bPlay').onclick=()=>playing?stopPlay():startPlay();
function runPlay(dt){
  simTime+=dt;
  scripts.forEach(s=>{if(s.fns.update)safe(s,'update',()=>s.fns.update(s.o,dt,api))});
  stepPhysics(dt); updateFx(dt);
  snapshot&&snapshot.forEach(x=>{const o=x.o,u=o.userData;if(u.held||u.dead||u.body==='dynamic')return;
    if(u.animator&&u.animator.enabled&&u.animator.states.length){stepAnimator(o,u,dt,x);return}
    if(u.anim&&u.anim.on&&u.anim.keys.length>1){evalAnim(o,simTime);return}
    if(u.behavior==='spin')o.rotation.y+=dt*1.4; else if(u.behavior==='bob')o.position.y=x.p.y+Math.sin(simTime*2)*.15});
}

/* ---------- VR ---------- */
const bVR=$('#bVR'); let xrSession=null;
const controllers=[0,1].map(i=>{
  const c=renderer.xr.getController(i); rig.add(c);
  const line=new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(),new THREE.Vector3(0,0,-1)]),new THREE.LineBasicMaterial({color:0x3cc7bd}));
  line.scale.z=.6; c.add(line);
  c.add(new THREE.Mesh(new THREE.SphereGeometry(.02,12,8),new THREE.MeshBasicMaterial({color:0xffffff})));
  c.userData.held=null; c.userData.isController=true; c.addEventListener('connected',e=>{c.userData.src=e.data});
  c.addEventListener('selectstart',()=>grab(c)); c.addEventListener('selectend',()=>release(c));
  c.addEventListener('squeezestart',()=>grab(c)); c.addEventListener('squeezeend',()=>release(c));
  return c;
});
function pulse(c){
  try{const s=c.userData.src,a=s&&s.gamepad&&s.gamepad.hapticActuators&&s.gamepad.hapticActuators[0];if(a&&a.pulse)a.pulse(.6,45)}catch(e){}
}
const hands=[0,1].map(i=>{
  const h=renderer.xr.getHand(i); rig.add(h);
  const tip=()=>h.joints&&h.joints['index-finger-tip'];
  h.addEventListener('pinchstart',()=>{const j=tip();if(j)grab(j)});
  h.addEventListener('pinchend',()=>{const j=tip();if(j)release(j)});
  return h;
});
function decorateHands(){
  hands.forEach(h=>{if(!h.joints)return;for(const k in h.joints){const j=h.joints[k];if(!j.userData.dot){j.userData.dot=true;j.add(new THREE.Mesh(new THREE.SphereGeometry(.008,8,6),new THREE.MeshBasicMaterial({color:0x3cc7bd})))}}});
}
function grab(c){
  if(c.userData.held) return;
  c.getWorldPosition(tmpV); let best=null,bd=.3;
  entities.forEach(o=>{
    if(!o.userData.grab||o.userData.held) return;
    tmpBox.setFromObject(o).expandByScalar(.08);
    const d=tmpBox.distanceToPoint(tmpV); if(d<bd){bd=d;best=o}
  });
  if(!best&&c.userData.isController){
    const dir=new THREE.Vector3(0,0,-1).applyMatrix4(new THREE.Matrix4().extractRotation(c.matrixWorld));
    ray.set(tmpV.clone(),dir); ray.far=6;
    const hit=ray.intersectObjects(entities.filter(e=>e.userData.grab&&!e.userData.held&&!e.userData.dead),true)[0]; ray.far=Infinity;
    if(hit){let o=hit.object;while(o&&!o.userData.isEntity)o=o.parent;if(o)best=o}
  }
  if(best){pulse(c);best.userData.prevParent=best.parent;c.attach(best);best.userData.held=c;c.userData.held=best;best.userData.lastPos=tmpV.clone()}
}
function release(c){
  const o=c.userData.held; if(!o) return;
  (o.userData.prevParent||world).attach(o); o.userData.held=null; c.userData.held=null;
  const b=o.userData.pb;
  if(b&&o.userData.body==='dynamic'&&o.userData.throwV){const v=o.userData.throwV;b.velocity.set(v.x,v.y,v.z)}
}
function stickMove(dt){
  if(!xrSession) return;
  for(const src of xrSession.inputSources){
    const gp=src.gamepad; if(!gp||gp.axes.length<4) continue;
    const x=gp.axes[2],y=gp.axes[3]; if(Math.abs(x)<.15&&Math.abs(y)<.15) continue;
    if(src.handedness==='left'){
      const dir=new THREE.Vector3(); camera.getWorldDirection(dir); dir.y=0; dir.normalize();
      const side=new THREE.Vector3().crossVectors(dir,new THREE.Vector3(0,1,0));
      rig.position.addScaledVector(dir,-y*dt*2.2).addScaledVector(side,x*dt*2.2);
    }else rig.rotation.y-=x*dt*1.6;
  }
}
(async function(){
  try{
    if(!navigator.xr||!(await navigator.xr.isSessionSupported('immersive-vr'))) throw 0;
    bVR.disabled=false; bVR.title='Start an immersive VR session';
  }catch(e){bVR.textContent='VR not available here';bVR.title='Open this page in a WebXR browser (e.g. Meta Quest Browser) outside the preview frame.'}
})();
bVR.onclick=async()=>{
  if(xrSession){xrSession.end();return}
  try{
    const s=await navigator.xr.requestSession('immersive-vr',{optionalFeatures:['local-floor','bounding-floor','hand-tracking']});
    xrSession=s; tc.detach(); selBox.visible=false; await renderer.xr.setSession(s);
    startPlay(); bVR.textContent='Exit VR'; setStatus('in VR');
    s.addEventListener('end',()=>{
      controllers.forEach(release); xrSession=null; rig.position.set(0,0,0); rig.rotation.set(0,0,0);
      bVR.textContent='Enter VR'; stopPlay(); resize();
    });
  }catch(err){toast('Could not start VR: '+(err&&err.message||'denied'))}
};

/* ---------- save / load / export ---------- */
const KEY='foundry-vr-scene-v2';
$('#bSave').onclick=()=>{try{localStorage.setItem(KEY,JSON.stringify(serialize()));toast('Saved in this browser')}catch(e){toast('Saving is blocked here. Use JSON export.')}};
$('#bLoad').onclick=()=>{try{const s=localStorage.getItem(KEY);if(!s){toast('Nothing saved yet');return}loadScene(JSON.parse(s));commit();toast('Loaded')}catch(e){toast('Could not load saved scene')}};
function openDlg(title,desc,text,canImport){
  $('#dlgTitle').textContent=title;$('#dlgDesc').textContent=desc;$('#json').value=text;$('#bImport').hidden=!canImport;$('#dlg').showModal();
}
$('#bExport').onclick=()=>openDlg('Scene JSON','Copy this to keep your scene, or paste a scene and press Import. Imported .glb models are kept only while this tab is open.',JSON.stringify(serialize(),null,2),true);
function exportGameHtml(){
  const clone=document.documentElement.cloneNode(true);
  clone.querySelectorAll('head script').forEach(s=>s.remove());
  clone.querySelectorAll('#list,#prefabs,#insp,#log,#addGrid,#overlay').forEach(n=>{n.innerHTML=''});
  const body=clone.querySelector('body'); body.className=(body.className+' player').trim(); body.removeAttribute('style');
  const t=clone.querySelector('title'); if(t) t.textContent='Foundry VR game';
  const sc=document.createElement('script');
  sc.textContent='window.FOUNDRY_GAME='+JSON.stringify(serialize()).replace(/</g,'\\u003c')+';';
  clone.querySelector('head').appendChild(sc);
  const dl=clone.querySelector('#dlg'); if(dl) dl.removeAttribute('open');
  return '<!doctype html>\n'+clone.outerHTML;
}
function showGameText(){
  if(playing) stopPlay();
  const hasModel=entities.some(o=>o.userData.type==='model');
  openDlg('Game page','Save this text as game.html in the same folder as index.html and app.js, then open it or host the folder. Players see no editor.'+(hasModel?' Imported .glb models are not included.':''),exportGameHtml(),false);
};
$('#bGame').onclick=()=>{if(playing)stopPlay();bmsg('');$('#bdlg').showModal()};
$('#bdClose').onclick=()=>$('#bdlg').close();
$('#bdText').onclick=()=>{$('#bdlg').close();showGameText()};
$('#bdZip').onclick=()=>buildZip(false);
$('#bdPwa').onclick=()=>buildZip(true);
function bmsg(t,err){const m=$('#bdMsg');m.textContent=t;m.style.color=err?'var(--danger)':'var(--muted)'}
function iconBlob(size){
  return new Promise(res=>{
    const c=document.createElement('canvas');c.width=c.height=size;const g=c.getContext('2d'),r=size*.2;
    g.fillStyle='#0b7a75';g.beginPath();g.moveTo(r,0);g.arcTo(size,0,size,size,r);g.arcTo(size,size,0,size,r);g.arcTo(0,size,0,0,r);g.arcTo(0,0,size,0,r);g.fill();
    const s=size*.32,x=size*.5,y=size*.52; g.fillStyle='#ffffff';
    g.beginPath();g.moveTo(x,y-s);g.lineTo(x+s*.9,y-s*.5);g.lineTo(x+s*.9,y+s*.5);g.lineTo(x,y+s);g.lineTo(x-s*.9,y+s*.5);g.lineTo(x-s*.9,y-s*.5);g.closePath();g.fill();
    c.toBlob(res,'image/png');
  });
}
const SW_SOURCE=`const C='foundry-game-v1';
self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('fetch',e=>{
  if(e.request.method!=='GET')return;
  e.respondWith(caches.open(C).then(async c=>{
    const hit=await c.match(e.request);
    const net=fetch(e.request).then(r=>{if(r&&(r.ok||r.type==='opaque'))c.put(e.request,r.clone());return r}).catch(()=>hit);
    return hit||net;
  }));
});
`;
async function buildZip(pwa){
  if(!window.JSZip){bmsg('The zip library did not load. Connect to the internet and reload the editor.',true);return}
  let appJs;
  try{const r=await fetch('app.js');if(!r.ok)throw 0;appJs=await r.text()}
  catch(e){bmsg('Building needs the editor opened from a web address (a host, or serve.sh), not as a file on disk. You can still use "Copy game.html text instead".',true);return}
  const name=$('#gameName').value.trim()||'My Foundry game';
  let html=exportGameHtml().replace(/<title>.*?<\/title>/,'<title>'+name.replace(/[<>&]/g,'')+'</title>');
  const zip=new JSZip();
  if(pwa){
    html=html.replace('</head>','<link rel="manifest" href="manifest.webmanifest"><meta name="theme-color" content="#0b7a75"><link rel="icon" href="icon-192.png"><link rel="apple-touch-icon" href="icon-192.png"></head>')
      .replace('</body>','<script>if("serviceWorker" in navigator)navigator.serviceWorker.register("sw.js").catch(function(){})</script></body>');
    zip.file('manifest.webmanifest',JSON.stringify({name,short_name:name.slice(0,12),start_url:'index.html',scope:'./',display:'fullscreen',background_color:'#0f1318',theme_color:'#0b7a75',
      icons:[{src:'icon-192.png',sizes:'192x192',type:'image/png'},{src:'icon-512.png',sizes:'512x512',type:'image/png',purpose:'any maskable'}]},null,2));
    zip.file('sw.js',SW_SOURCE);
    zip.file('icon-192.png',await iconBlob(192)); zip.file('icon-512.png',await iconBlob(512));
  }
  zip.file('index.html',html); zip.file('app.js',appJs);
  zip.file('README.txt','Upload this whole folder to any HTTPS static host (GitHub Pages, Netlify, Cloudflare Pages) and open index.html at that address.'+(pwa?' On a phone or Quest browser use "Add to Home screen" or "Install". It works offline after the first visit.':'')+'\n');
  const blob=await zip.generateAsync({type:'blob'});
  const a=document.createElement('a'); a.href=URL.createObjectURL(blob);
  a.download=(name.replace(/[^\w\- ]+/g,'').trim().replace(/\s+/g,'-').toLowerCase()||'game')+(pwa?'-app':'-web')+'.zip';
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(a.href),4000);
  bmsg('Downloaded '+a.download+'.'+(entities.some(o=>o.userData.type==='model')?' Imported models are not included.':''));
}
function setupPlayer(){
  tc.enabled=false; tc.visible=false; selBox.visible=false;
  const ov=document.createElement('div'); ov.id='overlay';
  const card=document.createElement('div'); card.className='card';
  card.innerHTML='<h2>Ready to play</h2><p>Press Start to run the game. On a headset, press Enter VR.</p>';
  const row=document.createElement('div'); row.className='row'; row.style.padding='6px 0 0';
  const s=document.createElement('button'); s.className='primary'; s.textContent='Start'; s.onclick=()=>{startPlay();ov.hidden=true};
  const v=document.createElement('button'); v.textContent='Enter VR';
  v.onclick=()=>{if(bVR.disabled){toast('VR is not available in this browser');return}ov.hidden=true;bVR.click()};
  row.append(s,v); card.appendChild(row); ov.appendChild(card); document.body.appendChild(ov);
}
$('#bClose').onclick=()=>$('#dlg').close();
$('#bCopy').onclick=()=>{const ta=$('#json');ta.select();(navigator.clipboard?navigator.clipboard.writeText(ta.value):Promise.reject()).then(()=>toast('Copied')).catch(()=>toast('Press Ctrl/Cmd+C to copy'))};
$('#bImport').onclick=()=>{try{loadScene(JSON.parse($('#json').value));commit();$('#dlg').close();toast('Imported')}catch(e){toast('That is not valid scene JSON')}};

addEventListener('keydown',e=>{
  if(e.target.matches('input,textarea,select')||$('#dlg').open) return;
  const mod=e.ctrlKey||e.metaKey;
  if(mod&&e.key.toLowerCase()==='z'){e.preventDefault();e.shiftKey?redo():undo();return}
  if(mod&&e.key.toLowerCase()==='y'){e.preventDefault();redo();return}
  if(mod&&e.key.toLowerCase()==='d'){e.preventDefault();duplicate();return}
  if(mod||playing) return;
  const k=e.key.toLowerCase();
  if(k==='w')setMode('translate'); else if(k==='e')setMode('rotate'); else if(k==='r')setMode('scale');
  else if(k==='f'&&selected){cam.target.copy(selected.position)}
  else if(e.key==='Delete'||e.key==='Backspace'){removeSelected()}
});

/* ---------- theme, resize, loop ---------- */
function readTheme(){
  themeBg=getComputedStyle(document.documentElement).getPropertyValue('--vp').trim()||themeBg;
  if(!settings.sky) scene.background=new THREE.Color(themeBg);
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change',()=>setTimeout(readTheme,50));
new MutationObserver(()=>setTimeout(readTheme,50)).observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
function resize(){
  if(renderer.xr.isPresenting) return;
  const w=wrap.clientWidth,h=wrap.clientHeight; if(!w||!h) return;
  renderer.setSize(w,h,false); if(composer)composer.setSize(w,h); camera.aspect=w/h; camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(wrap);
let frames=0,fa=0;
renderer.setAnimationLoop(()=>{
  const dt=Math.min(clock.getDelta(),.1);
  if(playing) runPlay(dt);
  stickMove(dt); if(xrSession)decorateHands();
  const gc=(playing&&!renderer.xr.isPresenting)?entities.find(e=>e.userData.type==='camera'&&!e.userData.dead):null;
  if(gc){gc.getWorldPosition(camera.position);gc.getWorldQuaternion(camera.quaternion);if(camera.fov!==gc.userData.fov){camera.fov=gc.userData.fov;camera.updateProjectionMatrix()}}
  else{if(!renderer.xr.isPresenting&&camera.fov!==60){camera.fov=60;camera.updateProjectionMatrix()}applyCam()}
  if(selected&&selBox.visible&&!tc.dragging) selBox.setFromObject(selected);
  if(composer&&(settings.bloom||settings.vignette)&&!renderer.xr.isPresenting) composer.render(dt); else renderer.render(scene,camera);
  fa+=dt;frames++; if(fa>.5){$('#fps').textContent=Math.round(frames/fa)+' fps · '+entities.length+' objects · '+renderer.info.render.calls+' calls · '+renderer.info.render.triangles+' tris';fa=0;frames=0}
});

readTheme(); initPost();
if(GAME) loadScene(GAME); else defaultScene();
applySettings(); renderList(); renderInspector(); renderPrefabs(); resize(); commit();
if(GAME) setupPlayer(); else log('Foundry VR ready. Press Play to run physics and scripts.','ok');
})();
