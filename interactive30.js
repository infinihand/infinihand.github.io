(async function () {
'use strict';
const offlinePackage = document.documentElement.hasAttribute('data-offline-package');
const THREE = offlinePackage ? window.THREE : await import('./vendor/three.module.js');

const rgbNames = ['Ours', 'HaMeR', 'WiLoR', 'HaWoR', 'MINT', 'ACE-Ego-Hand'];
const meshCodec = window.infiniHandMeshCodec;
const vertices = meshCodec.order.length;
const entryVertices = vertices;
const blockSize = 120;
const scale = .0005;
const $ = selector => document.querySelector(selector);
const grid = $('#method-grid');
const sprite = $('#sprite');
const sampleLegend = $('.sample-legend');
const play = $('#play');
const timeline = $('#timeline');
const count = $('#sample-count');
const status = $('#load-status');
const groundTruth = $('#show-gt');
const paper = window.infiniHandPaper;
const scenes = window.reviewScenes.map(scene => ({...scene, fullrate:window.infiniHandFullrate[scene.id]}));
const cards = rgbNames.map((_, i) => {
  const article = document.createElement('article');
  article.className = 'comparison-card';
  const heading = document.createElement('h4');
  heading.textContent = rgbNames[i];
  heading.classList.toggle('ours-name', i===0);
  const image = document.createElement('div');
  image.className = 'comparison-stage projection-panel';
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-label', rgbNames[i] + ' 2D projection');
  image.append(canvas);
  const view = document.createElement('div');
  view.className = 'comparison-stage world-panel';
  view.tabIndex = 0;
  view.setAttribute('aria-label', rgbNames[i] + ' camera-space 3D view. Drag to orbit or use the arrow keys.');
  const stats = document.createElement('span');
  stats.className = 'comparison-stats';
  stats.textContent = '—';
  stats.title = 'This frame’s 2D joint projection error at 480-pixel reference height';
  const pair=document.createElement('div');
  pair.className='frame-pair';
  pair.append(image,view);
  article.append(heading, pair, stats);
  grid.append(article);
  return {heading, canvas, ctx:canvas.getContext('2d'), image, view, stats};
});
const buttons = scenes.map((scene,i) => {
  const button = document.createElement('button');
  const image = document.createElement('img');
  image.src = `assets/${scene.id}-thumb.jpg`;
  image.alt = '';
  image.loading = 'lazy';
  const label = document.createElement('span');
  label.textContent = `Scene ${String(i+1).padStart(2,'0')}`;
  button.type = 'button';
  button.className = 'scene-choice';
  button.append(image,label);
  button.addEventListener('click', () => choose(i));
  $('#scene-picker').append(button);
  return button;
});

const comparisonScene = new THREE.Scene();
const camera = new THREE.OrthographicCamera();
const focus = new THREE.Vector3();
let groups = [], sceneData, frameMetrics, current, selected = -1, sample = 0;
let generation = 0, activeFetch, renderScheduled = false;
let presentedTime = 0, metricFrame = -1;
let yaw = .56, pitch = -.25, zoom = 1, radius = .25, renderedFrame = -1;
let readBlock, cache = new Map(), requests = new Map();
let wantsPlayback = false, waitingForGeometry = false;
let activeRegion;
const referenceIndex = rgbNames.length;
const meshStride = (referenceIndex+1)*2*entryVertices*3;
const geometryReady = () => sceneData && renderedFrame>=0;
const sun = new THREE.DirectionalLight(0xffffff,1.5);
sun.position.set(-2,3,3);
comparisonScene.add(sun, new THREE.HemisphereLight(0xffffff,0xa3b4aa,2.1));
const colors = [0x426ee2,0xe45250];
const materials = colors.map(color => new THREE.MeshStandardMaterial({color,roughness:.72,side:THREE.DoubleSide}));
const gtMaterial = new THREE.MeshStandardMaterial({color:0xa4b0aa,transparent:true,opacity:.43,depthWrite:false,roughness:.85,side:THREE.DoubleSide});
let renderer;
try {
  renderer = new THREE.WebGLRenderer({alpha:true,antialias:true});
  renderer.domElement.className = 'shared3d';
  renderer.domElement.setAttribute('aria-hidden', 'true');
  renderer.setPixelRatio(Math.min(devicePixelRatio,1.5));
  grid.append(renderer.domElement);
} catch {
  cards.forEach(({view}) => view.append(document.createElement('canvas')));
}
// Classic script loads work for packaged data over both HTTP and file URLs.
function loadAsset(url, signal, compressed=false) {
  if (!offlinePackage) {
    return fetch(url.replace(/\.js$/, compressed ? '.gz' : '.json'), {signal}).then(response=>{
      if(!response.ok) throw new Error(`Could not load ${url}`);
      return compressed ? response.blob() : response.json();
    });
  }
  return new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    const abort=()=>finish(new DOMException('Loading cancelled','AbortError'));
    function finish(error) {
      signal?.removeEventListener('abort',abort);
      script.remove();
      if(error) reject(error); else resolve(script.handData);
    }
    script.onload=()=>finish(script.handData===undefined ? new Error(`Missing data in ${url}`) : null);
    script.onerror=()=>finish(new Error(`Could not load ${url}`));
    if(signal?.aborted) {abort();return;}
    signal?.addEventListener('abort',abort,{once:true});
    script.src=url;
    document.head.append(script);
  });
}
const topology = loadAsset('assets/faces.js').then(faces=>faces.flat());

function setCamera(aspect) {
  const cos = Math.cos(pitch);
  camera.position.set(2*Math.sin(yaw)*cos,2*Math.sin(pitch),2*Math.cos(yaw)*cos).add(focus);
  camera.lookAt(focus);
  camera.left = -radius*Math.max(1,aspect)/zoom;
  camera.right = -camera.left;
  camera.top = radius*Math.max(1,1/aspect)/zoom;
  camera.bottom = -camera.top;
  camera.near = .01;
  camera.far = 30;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
}

function drawFallback(i,canvas,w,h) {
  const ctx = canvas.getContext('2d');
  canvas.width = w;
  canvas.height = h;
  ctx.clearRect(0,0,w,h);
  if (!geometryReady()) return;
  const ids = i!==referenceIndex && groundTruth.checked ? [referenceIndex,i] : [i];
  const point = new THREE.Vector3();
  const project = (x,y,z) => {point.set(x,y,z).project(camera); return [(point.x+1)*w/2,(1-point.y)*h/2,point.z];};
  for (const id of ids) {
    for (const [side,mesh] of groups[id].hands.entries()) {
      if(!mesh.visible) continue;
      const a = mesh.geometry.attributes.position;
      const projected = Array.from({length:a.count},(_,k)=>project(a.getX(k),a.getY(k),a.getZ(k)));
      const faces = mesh.geometry.index.array;
      const order = Array.from({length:faces.length/3},(_,k)=>k*3).sort((a,b)=>
        projected[faces[b]][2]+projected[faces[b+1]][2]+projected[faces[b+2]][2]-projected[faces[a]][2]-projected[faces[a+1]][2]-projected[faces[a+2]][2]);
      ctx.fillStyle = id===referenceIndex ? '#a5b0aa' : side ? '#e45250' : '#426ee2';
      ctx.strokeStyle = id===referenceIndex ? '#97a49e' : side ? '#b9484a' : '#3154bd';
      ctx.lineWidth = .4;
      ctx.globalAlpha = id===referenceIndex && i!==referenceIndex ? .48 : 1;
      for (const f of order) {
        ctx.beginPath();
        for (let k=0;k<3;k++) { const [x,y]=projected[faces[f+k]]; if(k) ctx.lineTo(x,y); else ctx.moveTo(x,y); }
        ctx.closePath(); ctx.fill(); ctx.stroke();
      }
      ctx.globalAlpha=1;
    }
  }
}

function renderComparison() {
  const box = grid.getBoundingClientRect();
  if (!box.width || !box.height) return;
  if (renderer) {
    const w=Math.round(box.width), h=Math.round(box.height);
    const pixelRatio=renderer.getPixelRatio();
    if(renderer.domElement.width!==Math.floor(w*pixelRatio) || renderer.domElement.height!==Math.floor(h*pixelRatio)) renderer.setSize(w,h,false);
    renderer.setScissorTest(false);
    renderer.clear();
    renderer.setScissorTest(true);
  }
  cards.forEach(({view},i) => {
    const r = view.getBoundingClientRect();
    if(!r.width || !r.height) return;
    setCamera(r.width/r.height);
    if(!renderer) {drawFallback(i,view.querySelector('canvas'),Math.round(r.width),Math.round(r.height));return;}
    if(!geometryReady()) return;
    const x=r.left-box.left,y=box.bottom-r.bottom;
    renderer.setViewport(x,y,r.width,r.height);
    renderer.setScissor(x,y,r.width,r.height);
    groups.forEach(({root},j)=>{root.visible=j===i || j===referenceIndex && groundTruth.checked;});
    renderer.render(comparisonScene,camera);
  });
  if(renderer) renderer.setScissorTest(false);
}

function scheduleRender() {
  if(renderScheduled) return;
  renderScheduled=true;
  requestAnimationFrame(()=>{renderScheduled=false; renderComparison();});
}

new ResizeObserver(scheduleRender).observe(grid);
groundTruth.addEventListener('change',scheduleRender);
function resetView(){yaw=.56; pitch=-.25; zoom=1; scheduleRender();}
for(const {view} of cards){
  let pointer;
  function orbit(dx,dy){yaw+=dx; pitch=Math.max(-1.38,Math.min(1.38,pitch+dy)); scheduleRender();}
  view.addEventListener('pointerdown',e=>{pointer=[e.clientX,e.clientY]; view.setPointerCapture(e.pointerId);});
  view.addEventListener('pointermove',e=>{if(!pointer) return; orbit((pointer[0]-e.clientX)*.009,(e.clientY-pointer[1])*.009); pointer=[e.clientX,e.clientY];});
  view.addEventListener('lostpointercapture',()=>{pointer=null;});
  view.addEventListener('keydown',e=>{const delta={ArrowLeft:[.18,0],ArrowRight:[-.18,0],ArrowUp:[0,.18],ArrowDown:[0,-.18]}[e.key]; if(delta){e.preventDefault(); orbit(...delta);}});
  view.addEventListener('wheel',e=>{if(!e.ctrlKey && document.activeElement!==view) return; e.preventDefault(); zoom=Math.min(3,Math.max(.45,zoom*Math.exp(-e.deltaY*.002))); scheduleRender();},{passive:false});
}


function makeGroups(faces) {
  return Array.from({length:referenceIndex+1},(_,i)=>{
    const root=new THREE.Group();
    const hands=[0,1].map(side=>{
      const geometry=new THREE.BufferGeometry();
      geometry.setAttribute('position',new THREE.BufferAttribute(new Float32Array(vertices*3),3));
      geometry.setIndex(faces);
      const mesh=new THREE.Mesh(geometry,i===referenceIndex ? gtMaterial : materials[side]);
      mesh.frustumCulled=false;
      root.add(mesh);
      return mesh;
    });
    comparisonScene.add(root);
    return {root,hands};
  });
}
function frameIndex(time) {return Math.min(current.fullrate.frames-1,Math.max(0,Math.floor(time*30+.03)));}
function nativeIndex(frame) {return Math.floor(frame*current.fullrate.sourceFPS/30);}
function keyFor(start) {return `camera-${String(start).padStart(5,'0')}`;}

async function unpack(encoded,stride,frames) {
  let compressed=encoded;
  if(typeof encoded==='string') {
    const decoded=atob(encoded);
    const bytes=new Uint8Array(decoded.length);
    for(let i=0;i<bytes.length;i++) bytes[i]=decoded.charCodeAt(i);
    compressed=new Blob([bytes]);
  }
  const stream=compressed.stream().pipeThrough(new DecompressionStream('gzip'));
  const bytes=new Uint8Array(await new Response(stream).arrayBuffer());
  const slots=stride/(vertices*3);
  const n=stride*frames;
  const maskBytes=Math.ceil(frames*slots/8);
  const values=new Int16Array(n);
  let nibble=0, escape=maskBytes+n/2;
  if(bytes.length<escape) throw new Error('Mesh chunk does not match the timeline.');
  for(let slot=0;slot<slots;slot++) {
    for(let axis=0;axis<3;axis++) {
      const previous=new Int16Array(vertices);
      const deltas=new Int16Array(vertices);
      for(let f=0;f<frames;f++) {
        const out=f*stride+slot*vertices*3+axis;
        for(let v=0;v<vertices;v++) {
          const b=bytes[maskBytes+(nibble>>1)];
          let code=nibble++&1 ? b>>4 : b&15;
          if(code===15) {
            if(escape+1>=bytes.length) throw new Error('Mesh chunk has an incomplete residual.');
            code=bytes[escape++]|bytes[escape++]<<8;
          }
          const residual=(code>>1)^-(code&1);
          deltas[v]=residual+(v ? deltas[meshCodec.parent[v]] : 0);
          previous[v]+=deltas[v];
          values[out+meshCodec.order[v]*3]=previous[v]*meshCodec.quantization;
        }
      }
    }
  }
  if(escape!==bytes.length) throw new Error('Mesh chunk has unexpected data.');
  for(let f=0;f<frames;f++) {
    for(let slot=0;slot<slots;slot++) {
      const bit=f*slots+slot;
      if(!(bytes[bit>>3]&(1<<(bit&7)))) values[f*stride+slot*vertices*3]=-32768;
    }
  }
  return values;
}
function block(n) {
  if(!sceneData || n<0 || n>=sceneData.sourceFrames) return;
  const start=Math.floor(n/blockSize)*blockSize;
  const key=keyFor(start);
  if(cache.has(key)) {
    const value=cache.get(key); cache.delete(key); cache.set(key,value);
    return value;
  }
  if(!requests.has(key)){
    const token=generation,signal=activeFetch.signal;
    const source=`assets/interactive30/${current.id}/${key}.js`;
    const length=Math.min(blockSize,sceneData.sourceFrames-start);
    const pending=loadAsset(source,signal,true).then(r=>unpack(r,meshStride,length)).then(values=>{
      if(token!==generation) return;
      cache.set(key,{values,start});
      while(cache.size>5) cache.delete(cache.keys().next().value);
      requests.delete(key);
      showFrame();
    }).catch(error=>{
      if(token!==generation || signal.aborted) return;
      requests.delete(key);
      if (key===keyFor(Math.floor(nativeIndex(sample)/blockSize)*blockSize)) {
        wantsPlayback=false;
        play.textContent='Play';
        play.disabled=false;
        status.textContent=error.message;
      }
    });
    requests.set(key,pending);
  }
}

function updateMeshes(n) {
  const page=block(n);
  if(!page) return false;
  if(n===renderedFrame) return true;
  const local=n-page.start;
  const frameOffset=local*meshStride;
  for(const [i,{hands}] of groups.entries()){
    for(const [side,mesh] of hands.entries()){
      const offset=frameOffset+(i*2+side)*entryVertices*3;
      mesh.visible=page.values[offset]!==-32768;
      if(!mesh.visible) continue;
      const a=mesh.geometry.attributes.position;
      for(let j=0;j<vertices;j++) a.setXYZ(j,page.values[offset+j*3]*scale,-page.values[offset+j*3+1]*scale,-page.values[offset+j*3+2]*scale);
      a.needsUpdate=true;
      if(renderer) mesh.geometry.computeVertexNormals();
    }
  }
  const [x,y,z,s]=sceneData.modes.camera.views[n];
  focus.set(x,-y,-z);
  radius=Math.max(.10,s*84/250);
  renderedFrame=n;
  grid.dataset.meshFrame=String(n);
  scheduleRender();
  if(n%blockSize>=24 || n===0) block((Math.floor(n/blockSize)+1)*blockSize);
  return true;
}

function updateMetrics(n) {
  if(!frameMetrics || n===metricFrame) return;
  frameMetrics.camera.forEach((series,i)=>{
    const value=series[n];
    cards[i].stats.textContent=Number.isFinite(value)?`${value.toFixed(2)} px`:'—';
  });
  metricFrame=n;
}
function drawProjection(source) {
  cards.forEach(({ctx},i)=>ctx.drawImage(source,250*(i%3),168*Math.floor(i/3),250,168,0,0,250,168));
}
function showFrame() {
  if(!current || !sceneData || sprite.readyState<2 || sprite.seeking) return;
  sample=frameIndex(presentedTime);
  const nativeFrame=nativeIndex(sample);
  if(!updateMeshes(nativeFrame)) {
    waitingForGeometry=true;
    status.textContent='Loading hand frames…';
    sprite.pause();
    return;
  }
  drawProjection(sprite);
  updateMetrics(nativeFrame);
  timeline.value=sample;
  count.value=`${sample+1} / ${current.fullrate.frames}`;
  play.disabled=false;
  if(waitingForGeometry) {
    waitingForGeometry=false;
    status.textContent='Drag to orbit all views';
  }
  if(wantsPlayback && sprite.paused && !sprite.ended) startPlayback();
}
function syncPresentedTime() {presentedTime=sprite.currentTime;showFrame();}
for(const event of ['loadeddata','seeked','ended']) sprite.addEventListener(event,syncPresentedTime);
if(!sprite.requestVideoFrameCallback) sprite.addEventListener('timeupdate',syncPresentedTime);
function readVideoFrame(_,metadata) {
  readBlock=undefined;
  if(sprite.paused) return;
  presentedTime=metadata?.mediaTime ?? sprite.currentTime;
  showFrame();
  feedFrames();
}
function feedFrames() {
  if(readBlock!==undefined || sprite.paused) return;
  readBlock=sprite.requestVideoFrameCallback ? sprite.requestVideoFrameCallback(readVideoFrame) : requestAnimationFrame(readVideoFrame);
}
function stopFeed() {
  if(readBlock===undefined) return;
  if(sprite.cancelVideoFrameCallback) sprite.cancelVideoFrameCallback(readBlock); else cancelAnimationFrame(readBlock);
  readBlock=undefined;
}
sprite.addEventListener('error',()=>{status.textContent='Could not load the scene video.';});
sprite.addEventListener('play',feedFrames);
sprite.addEventListener('pause',stopFeed);
sprite.addEventListener('ended',()=>{wantsPlayback=false;play.textContent='Play';});
function startPlayback() {
  sprite.play().catch(()=>{
    if(!wantsPlayback || waitingForGeometry) return;
    wantsPlayback=false;
    play.textContent='Play';
    status.textContent='Could not start playback.';
  });
}
function requestPlayback(enabled) {
  wantsPlayback=enabled;
  play.textContent=wantsPlayback?'Pause':'Play';
  if(!wantsPlayback) {sprite.pause();return;}
  if(!sceneData || play.disabled) return;
  if(sprite.ended) sprite.currentTime=0;
  if(waitingForGeometry) showFrame(); else startPlayback();
}
play.addEventListener('click',()=>requestPlayback(!wantsPlayback));
timeline.addEventListener('input',()=>{
  sprite.currentTime=(Number(timeline.value)+.10)/30;
  count.value=`${Number(timeline.value)+1} / ${current.fullrate.frames}`;
});

async function choose(i) {
  if(selected===i) return;
  const token=++generation;
  activeFetch?.abort();
  activeFetch=new AbortController();
  const {signal}=activeFetch;
  current=scenes[i];
  selected=i;
  sceneData=undefined;
  frameMetrics=undefined;
  cache=new Map();
  requests=new Map();
  renderedFrame=metricFrame=-1;
  grid.dataset.meshFrame='';
  sample=0;
  presentedTime=0;
  wantsPlayback=waitingForGeometry=false;
  play.textContent='Play';
  sprite.pause();
  stopFeed();
  sprite.src=`assets/fullrate/${current.id}/camera.mp4`;
  sprite.load();
  play.disabled=timeline.disabled=true;
  $('#scene-title').textContent=buttons[i].textContent;
  buttons.forEach((button,j)=>button.setAttribute('aria-pressed',String(i===j)));
  timeline.max=current.fullrate.frames-1;
  timeline.value=0;
  count.value=`1 / ${current.fullrate.frames}`;
  cards.forEach(({canvas,stats})=>{canvas.width=250; canvas.height=168; stats.textContent='—';});
  status.textContent='Loading synchronized scene…';
  sampleLegend.textContent=current.fullrate.sourceFPS===30?'· 30 FPS':'· 30 FPS playback / 15 FPS source';
  resetView();
  requestPlayback(activeRegion===grid);
  try{
    const [info,faces,metrics]=await Promise.all([
      loadAsset(`assets/interactive30/${current.id}/index.js`,signal),topology,
      loadAsset(`assets/frame-metrics/${current.id}.js`,signal),
    ]);
    if(token!==generation) return;
    if(info.frames!==current.fullrate.frames || info.sourceFPS!==current.fullrate.sourceFPS) throw new Error('Image and geometry timelines differ.');
    if(metrics.sourceFrames!==info.sourceFrames || metrics.sourceFPS!==info.sourceFPS) throw new Error('Metrics and geometry timelines differ.');
    if(!groups.length) groups=makeGroups(faces);
    sceneData=info;
    frameMetrics=metrics;
    timeline.disabled=false;
    status.textContent='Drag to orbit all views';
    showFrame();
    block(0);
  }catch(error){
    if(!signal.aborted && token===generation) status.textContent=error.message;
  }
}

const film=$('#film');
const visibility=new Map();
function syncAutoplay() {
  const canPlay=document.visibilityState==='visible';
  const next=canPlay && visibility.get(grid) ? grid : canPlay && visibility.get(film) ? film : null;
  if(next===activeRegion) return;
  if(activeRegion===film) film.pause();
  if(activeRegion===grid) requestPlayback(false);
  activeRegion=next;
  if(next===film) film.play().catch(()=>{});
  if(next===grid) requestPlayback(true);
}
const observer = new IntersectionObserver(entries=>{
  for(const entry of entries) visibility.set(entry.target,entry.isIntersecting && entry.intersectionRatio>=.25);
  syncAutoplay();
},{threshold:[0,.25]});
observer.observe(film);
observer.observe(grid);
document.addEventListener('visibilitychange',syncAutoplay);
const resultLabels = {
  camera:['F1 ↑','FAcc ↑','Abs-MPJPE (mm) ↓','MPJPE (mm) ↓','PA (mm) ↓','EPE₂D (px) ↓','Jitter (mm/frame²) ↓'],
  world:['W-MPJPE (mm) ↓','WA-MPJPE (mm) ↓','RTE (%) ↓','Accel (m/s²) ↓'],
};
let protocol='camera', dataset='ARCTIC';
const protocolButtons=[...document.querySelectorAll('button[data-protocol]')];
function renderResults() {
  const choices=paper.tables[protocol];
  if(!(dataset in choices)) dataset=Object.keys(choices)[0];
  protocolButtons.forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.protocol===protocol)));
  $('#result-datasets').replaceChildren(...Object.keys(choices).map(name=>{
    const b=document.createElement('button');
    b.type='button';
    b.className='dataset-tab';
    b.textContent=name;
    b.setAttribute('aria-pressed',String(name===dataset));
    b.addEventListener('click',()=>{dataset=name;renderResults(); [...$('#result-datasets').children].find(x=>x.textContent===name)?.focus();});
    return b;
  }));
  const table=$('#results-table');
  table.caption.textContent=`${dataset} · ${protocol}-space hand reconstruction`;
  const header=document.createElement('tr');
  ['Method',...resultLabels[protocol]].forEach(name=>{const th=document.createElement('th');th.scope='col';th.textContent=name;header.append(th);});
  table.tHead.replaceChildren(header);
  table.tBodies[0].replaceChildren(...choices[dataset].map(([method,cells])=>{
    const row=document.createElement('tr');
    row.classList.toggle('ours',method.startsWith('Ours'));
    row.insertCell().textContent=method;
    cells.forEach(([number,style])=>{
      const td=row.insertCell();
      if(style) {const marker=document.createElement(style==='best'?'strong':'u');marker.textContent=number;td.append(marker);}
      else td.textContent=number;
    });
    return row;
  }));
}
protocolButtons.forEach(button=>button.addEventListener('click',()=>{protocol=button.dataset.protocol;renderResults();}));
renderResults();
choose(0);
})();
