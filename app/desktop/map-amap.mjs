import {wheelControl} from './map-wheel.mjs'
const sdkDenials = new Set([...['DAILY_QUERY_OVER_LIMIT','ACCESS_TOO_FREQUENT','USER_DAILY_QUERY_OVER_LIMIT','USER_QPS_HAS_EXCEEDED_THE_LIMIT','CUQPS_HAS_EXCEEDED_THE_LIMIT','USER_HAS_NO_PRIVILEGE','INSUFFICIENT_ABROAD_PRIVILEGES','INSUFFICIENT_ACCOUNT_BALANCE','ABROAD_DAILY_QUERY_OVER_LIMIT','QPS_HAS_EXCEEDED_THE_LIMIT'],
  'INVALID_USER_DOMAIN', 'INVALID_USER_KEY', 'INVALID_USER_SCODE',
  'USERKEY_PLAT_NOMATCH', 'SERVICE_NOT_AVAILABLE', 'NOT_SUPPORT_HTTPS']);

export async function loadMapSdk(config, browser = window, doc = document, note = () => {}) {
  if (!config.available || !config.js_key || config.service_host !== '/_AMapService') throw new Error('MAP_NOT_CONFIGURED');
  browser._AMapSecurityConfig = { serviceHost: browser.location.origin + config.service_host };
  if (typeof browser.AMap?.Map === 'function') return browser.AMap;
  return new Promise((resolve, reject) => {
    const script = doc.createElement('script');
    // One initialization per window. The SDK callback can arrive after script.onload.
    const callback = 'citywalkSdkReady';
    if (callback in browser) return reject(new Error('MAP_LOAD_FAILED'));
    let callbackSeen = false, poll, done = false;
    // Allow the desktop gateway's 20 s script transfer plus browser evaluation.
    const timer = setTimeout(() => fail(callbackSeen ? 'MAP_API_MISSING' : 'MAP_SCRIPT_TIMEOUT'), 23000);
    function cleanup() {
      done = true;
      clearTimeout(timer);
      clearInterval(poll);
      script.onload = null;
      delete browser[callback];
      script.onerror = null;
    }
    function fail(code) {
      cleanup();
      script.remove();
      reject(new Error(code));
    }
    // Observe the already requested SDK only. Never inject a second script.
    function checkReady() {
      if (done || !callbackSeen || typeof browser.AMap?.Map !== 'function') return;
      note('mapConstructor', 'ready');
      cleanup();
      resolve(browser.AMap);
    }
    browser[callback] = (message) => {
      if (done) return;
      const info = typeof message === 'string' ? message : message?.info;
      if (sdkDenials.has(info) || message?.status === '0' || message?.status === 0) {
        note('mapDenial', sdkDenials.has(info) ? info : 'unclassified');
        return fail('MAP_SDK_REJECTED');
      }
      callbackSeen = true;
      note('mapCallback', typeof browser.AMap?.Map === 'function' ? 'ready' : 'pending');
      checkReady();
      if (!done && poll === undefined) poll = setInterval(checkReady, 50);
    };
    script.charset = 'utf-8';
    script.onload = () => {
      note('mapScriptLoad', callbackSeen ? 'after-callback' : 'before-callback');
      checkReady();
    };
    script.src = 'https://webapi.amap.com/maps?v=2.0&key=' + encodeURIComponent(config.js_key) + '&callback=' + callback;
    script.onerror = () => fail('MAP_LOAD_FAILED');
    doc.head.append(script);
  });
}

const position = ({ lng, lat }) => [lng, lat];

export function routePoints(route) {
  const endpoints = [route.legs[0].from, ...route.legs.map(leg => leg.to)];
  const [origin] = endpoints;
  return endpoints.map((endpoint, index) => {
    const place = route.places[index - 1];
    const returns = index === endpoints.length - 1 && (route.returnEnd ?? (endpoint.lng === origin.lng && endpoint.lat === origin.lat));
    return {
      ...endpoint,
      label: String.fromCharCode(65 + (route.offset || 0) + index), returns,
      name: place?.name || (index === 0 ? '起点' : returns ? '返回起点' : '终点'),
    };
  });
}

// Filter verified geometry at the last step, preserving the original station
// indexes for marker clicks. Neither view needs a routing request.
export function drawWalk(controller, route, station=0, view='overview') {
  const {legs}=route
  if(!Number.isInteger(station)||station<0||station>legs.length||
     !['overview','follow','arrived'].includes(view)||(!station&&view!=='overview'))throw Error('MAP_VIEW')
  const current=legs[station-1], start=legs[0].from
  const returnEnd=station===legs.length&&current.to.lng===start.lng&&current.to.lat===start.lat
  if(view==='arrived'){
    controller.renderPoints([[station,current.to.lng,current.to.lat,returnEnd]],false,true,route.spaces)
    return {kind:'points',count:1,legs:0}
  }
  const visible=view==='follow'
    ? {...route,legs:[{...current,active:true}],offset:station-1,returnEnd}
    : {...route,legs:legs.map((l,i)=>({...l,active:i+1===station}))}
  if(!controller.renderRoute(visible,true))throw Error('MAP_ROUTE')
  return {kind:'route',count:visible.legs.length+(visible.rerouted?0:1),legs:visible.legs.length}
}

function marker(AMap, makeMarker, point) {
  return new AMap.Marker({
    position: position(point), content: makeMarker(point.label,false,point.returns), title: point.name, anchor: 'center',zIndex:130,
  });
}

const color=leg=>leg.active?'#0859cd':leg.mode==='transit'?'#7351bf':'#06705c'
// Stops belong to the whole leg. Each provider part has an independent path.
export const routeLines=legs=>legs.flatMap(leg=>leg.parts
  ?leg.parts.map(({mode,path})=>({active:leg.active,mode,polyline:path})):[leg])
export const validParts=parts=>Array.isArray(parts)&&parts.length>0&&parts.length<=64&&
  parts.every(p=>['walk','transit'].includes(p?.mode)&&validLine(p.path))
const coord=p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)&&p[0]>=115&&p[0]<=118&&p[1]>=39&&p[1]<=42
export const validLine=path=>Array.isArray(path)&&path.length>=2&&path.length<=10000&&path.every(coord)&&
  path.some(([x,y])=>x!==path[0][0]||y!==path[0][1])
export function createRouteLayer(AMap, map, makeMarker) {
  let overlays = [], targets=[], maxZoom=16;
  // A lingering automatic fit can override the next user click or zoom.
  function fit(immediately = true,additional=[]) {
    if (targets.length) map.setFitView([...targets,...additional], immediately, [48, 52, 60, 45], maxZoom);
  }
  function explore(space,center){
    const options={strokeColor:'#c85a0d',strokeOpacity:.9,strokeStyle:'dashed',strokeDasharray:[7,5],zIndex:48,bubble:true}
    if(space?.kind==='line'&&validLine(space.path))
      return [new AMap.Polyline({...options,path:space.path,strokeWeight:15})]
    if(space?.kind==='area'&&Number.isFinite(space.radiusM)&&space.radiusM>0&&space.radiusM<=5000)
      return [new AMap.Circle({...options,center,radius:space.radiusM,strokeWeight:3,fillColor:'#fdab38',fillOpacity:.16})]
    return []
  }

  function clear() {
    if (overlays.length) map.remove(overlays);
    overlays = [];targets=[];
  }
  function render(route, fitView = true) {
    clear();
    if (!route) return true;
    if (!route.legs.length || route.legs.some(leg=>!validLine(leg.polyline)||
      (leg.parts!==undefined&&!validParts(leg.parts)))) return false;
    const points = routePoints(route);
    // At Beijing latitudes a 23 m segment projects to only ~13 px at zoom 16.
    // Fit the complete path and its stops, excluding large exploration circles.
    maxZoom=20;
    const lines = routeLines(route.legs).map(leg => new AMap.Polyline({
      path: leg.polyline, strokeColor: color(leg), strokeOpacity:1, strokeWeight:leg.active?9:7,
      lineJoin: 'round', lineCap: 'round', showDir: true, isOutline:true,outlineColor:'#ffffff',
      borderWeight:2,zIndex:leg.active?80:65,bubble:true,zooms:[2,20],
    }));
    targets = [...lines, ...points.slice(route.rerouted?1:0).map(point => marker(AMap, makeMarker, point))];
    const areas=points.flatMap((p,i)=>i?explore(route.spaces?.[i+(route.offset||0)],position(p)):[])
    overlays = [...areas,...targets]
    map.add(overlays);
    if (fitView) fit();
    return true;
  }
  function points(stops, candidates, fitView = true,spaces) {
    clear();
    maxZoom=spaces?19:16;
    const areas=stops.flatMap(([i,x,y])=>explore(spaces?.[i],[x,y]))
    targets = overlays = [...areas,...stops.map(([index,lng,lat,returnEnd],i) => new AMap.Marker({
      position: [lng,lat], anchor: 'center', content: makeMarker(String.fromCharCode(65+index), candidates,
        !candidates && (returnEnd===true || i>0 && i===stops.length-1 && lng===stops[0][1] && lat===stops[0][2]))
    }))];
    map.add(overlays);
    if (fitView) fit();
  }
  return { render, fit, points };
}

// Shift clickable labels in screen space only. The SDK still fits and focuses
// the original points. Prefer the shortest offset, then horizontal ties.
const shifts = [0, 16, -16];
for (let d = 32; d <= 384; d += 32) shifts.push(d, -d);
const offsets = shifts.flatMap(x => shifts.map(y => ({x, y, distance:x*x+y*y})))
  .sort((a,b) => a.distance-b.distance || Math.abs(a.y)-Math.abs(b.y));

function separateCandidates(container) {
  const nodes = [...container.querySelectorAll('.map-candidate')].sort((a,b) => +a.dataset.index - +b.dataset.index);
  // Remove previous offsets before measuring. Never accumulate movement.
  for (const n of nodes) { delete n.dataset.cx; delete n.dataset.cy; n.classList.remove('compact'); }
  const box = container.getBoundingClientRect();
  if (!box.width || !box.height) return;
  const fixed = [...container.ownerDocument.querySelectorAll('nav:not([hidden]),#mapIssue:not([hidden]),.amap-logo,.amap-copyright,.cw-location,.cw-course,.cw-arrow')]
    .map(n => n.getBoundingClientRect()).filter(r => r.width && r.height);
  const labels = nodes.map(n => {
    const r = n.getBoundingClientRect();
    return {n, x:r.left+r.width/2, y:r.top+r.height/2, radius:Math.max(r.width,r.height)/2};
  }).filter(p => p.radius && p.x+p.radius > box.left && p.x-p.radius < box.right &&
    p.y+p.radius > box.top && p.y-p.radius < box.bottom);
  const reserved = (x,y,margin) => fixed.some(r => x > r.left-margin && x < r.right+margin &&
    y > r.top-margin && y < r.bottom+margin);
  const placed = [];
  for (const p of labels) {
    const margin = p.radius + 1;
    for (const delta of offsets) {
      const x = p.x + delta.x, y = p.y + delta.y;
      if (x < box.left+margin || y < box.top+margin || x > box.right-margin || y > box.bottom-margin) continue;
      if (reserved(x,y,margin)) continue;
      if (placed.some(q => Math.abs(x-q.x) < margin+q.margin && Math.abs(y-q.y) < margin+q.margin)) continue;
      placed.push({x,y,margin});
      if (delta.x) p.n.dataset.cx = String(delta.x);
      if (delta.y) p.n.dataset.cy = String(delta.y);
      break;
    }
  }
  // On small displays a dense cluster can fragment the remaining space. Lay
  // out only the visible candidates in the nearest available cells in that case.
  if (placed.length === labels.length || !CSS.supports('transform','translate(attr(data-cx px,0px),0px)')) return;
  for (const step of [32,26]) {
    const slots = [];
    const x0 = box.left + (box.width % step + step)/2, y0 = box.top + (box.height % step + step)/2;
    for (let x=x0; x<=box.right-step/2; x+=step) {
      for (let y=y0; y<=box.bottom-step/2; y+=step) {
        if (!reserved(x,y,step/2)) slots.push({x,y});
      }
    }
    if (slots.length < labels.length) continue;
    for (const p of labels) {
      const distance = s => (s.x-p.x)**2 + (s.y-p.y)**2;
      const slot = slots.reduce((a,b) => distance(a) <= distance(b) ? a : b);
      slots.splice(slots.indexOf(slot),1);
      p.n.dataset.cx = String(Math.round(slot.x-p.x));
      p.n.dataset.cy = String(Math.round(slot.y-p.y));
      p.n.classList.toggle('compact',step < 32);
    }
    break;
  }
}

// Some hosts paint HTML markers even when the SDK vector surface is blank.
// Reproject the same verified vertices with the SDK's own container transform.
// No tile scraping, route request, zoom approximation or straight-line fill.
function projectedWalk(AMap,map,container){
  const doc=container.ownerDocument
  const toPixel=map.lngLatToContainer??map.lnglatToContainer
  if(!toPixel||!doc.createElementNS)return
  const add=(root,name,attributes)=>{
    const el=doc.createElementNS('http://www.w3.org/2000/svg',name)
    for(const [k,v] of Object.entries(attributes))el.setAttribute(k,v)
    root.append(el)
    return el
  }
  function pixel([x,y]){
    const p=toPixel.call(map,AMap.LngLat?new AMap.LngLat(x,y):[x,y])
    return [p?.x??p?.getX?.(),p?.y??p?.getY?.()]
  }
  const distance=(a,b)=>Math.hypot(b[0]-a[0],b[1]-a[1])
  let legs=[],spaces=[],point=null,svg
  function circle(root,p,radius,accuracy=false){
    const at=pixel(position(p))
    // North-south metre offset in the local projection. These are advisory
    // ranges only, not a surveyed boundary or a substitute for device accuracy.
    const r=distance(at,pixel([p.lng,p.lat+radius/111195]))
    if(!Number.isFinite(r)||r<=0)return
    add(root,'circle',{cx:at[0],cy:at[1],r,...(accuracy?
      {class:'cw-accuracy',stroke:'#2177d9','stroke-opacity':.65,fill:'#508fff','fill-opacity':.1}:
      {class:'cw-area',stroke:'#c85a0d','stroke-width':2.5,'stroke-dasharray':'7 5',fill:'#fdab38','fill-opacity':.08})})
  }
  function explore(root){
    for(const {space,at} of spaces){
      if(space?.kind==='area'&&Number.isFinite(space.radiusM)&&space.radiusM>0&&space.radiusM<=5000)
        circle(root,at,space.radiusM)
      if(space?.kind!=='line'||!validLine(space.path))continue
      const path=space.path.map(pixel)
      if(path.every(p=>p.every(Number.isFinite)))add(root,'polyline',{class:'cw-street',
        points:path.map(p=>p.join(',')).join(' '),stroke:'#c85a0d','stroke-width':17,'stroke-dasharray':'7 14'})
    }
  }
  function line(root,leg){
    const path=leg.polyline.map(pixel)
    if(!path.every(p=>p.every(Number.isFinite)))return
    const points=path.map(p=>p.map(n=>n.toFixed(2)).join(',')).join(' ')
    const weight=leg.active?9:7
    add(root,'polyline',{points,stroke:'white','stroke-width':weight+4})
    add(root,'polyline',{points,stroke:color(leg),'stroke-width':weight,class:'cw-walk',
      ...(leg.mode?{'data-mode':leg.mode}:{})})
    // One or more chevrons spaced by screen distance, not by vertex density.
    const lengths=path.map((p,i)=>i?distance(path[i-1],p):0)
    const total=lengths.reduce((a,b)=>a+b,0)
    if(total<18)return
    const spacing=total/Math.min(128,Math.ceil(total/110))
    let target=spacing/2
    for(let i=1;i<path.length;i++){
      const [x,y]=path[i-1],dx=path[i][0]-x,dy=path[i][1]-y
      if(!lengths[i])continue
      for(;target<lengths[i];target+=spacing){
        const a=x+dx*target/lengths[i],b=y+dy*target/lengths[i]
        if(a<0||b<0||a>container.clientWidth||b>container.clientHeight)continue
        add(root,'path',{class:'cw-arrow',d:'M-3 -4L2 0L-3 4',stroke:'#fff','stroke-width':2.5,
          transform:'translate('+a+' '+b+') rotate('+Math.atan2(dy,dx)*180/Math.PI+')'})
      }
      target-=lengths[i]
    }
  }
  function paint(){
    svg?.remove()
    if(!legs.length&&!point&&!spaces.length)return
    try{
      svg=add(container,'svg',{class:'cw-trace','aria-hidden':'true',width:'100%',height:'100%'})
      const bounds=container.getBoundingClientRect()
      const mask=add(svg,'mask',{id:'cw-clear',maskUnits:'userSpaceOnUse',x:0,y:0,width:bounds.width,height:bounds.height})
      add(mask,'rect',{width:'100%',height:'100%',fill:'white'})
      // Preserve every badge, the vendor attribution and the zoom buttons.
      for(const el of doc.querySelectorAll('.map-marker,.amap-logo,.amap-copyright,nav:not([hidden])')){
        const r=el.getBoundingClientRect()
        if(!r.width||!r.height)continue
        add(mask,'rect',{x:r.left-bounds.left-1,y:r.top-bounds.top-1,rx:el.matches('.map-marker')?r.width/2:0,
          width:r.width+2,height:r.height+2,fill:'black'})
      }
      const group=add(svg,'g',{mask:'url(#cw-clear)',fill:'none','stroke-linecap':'round','stroke-linejoin':'round'})
      explore(group)
      if(point)circle(group,point,point.accuracyM,true)
      for(const l of legs)line(group,l)
      if(point){
        const [x,y]=pixel(position(point))
        if(!Number.isFinite(x)||!Number.isFinite(y))return
        const at='translate('+x+' '+y+')'
        if(Number.isFinite(point.heading))add(group,'path',{class:'cw-course',d:'M0 -25L-9 -9L0 -12L9 -9Z',
          transform:at+' rotate('+point.heading+')',fill:'#0847a7',stroke:'white','stroke-width':2})
        add(group,'circle',{class:'cw-location',cx:x,cy:y,r:8,fill:'#1764e4',stroke:'white','stroke-width':3})
      }
    }catch{svg?.remove()} // Leave SDK overlays intact if projection is unavailable.
  }
  const moving=()=>svg?.setAttribute('visibility','hidden')
  for(const event of ['movestart','zoomstart','dragstart'])map.on(event,moving)
  for(const event of ['zoomend','moveend','resize','dragend'])map.on(event,paint)
  return {
    paint,
    route(next){
      spaces=(next?.legs??[]).map((leg,i)=>({space:next.spaces?.[(next.offset||0)+i+1],at:leg.to}))
      legs=routeLines(next?.legs??[]).sort((a,b)=>Number(!!a.active)-Number(!!b.active))
      point=null
      paint()
    },
    points(stops,areas){
      spaces=stops.filter(([i])=>areas?.[i]).map(([i,lng,lat])=>({space:areas[i],at:{lng,lat}}))
      paint()
    },
    fix(next){point=next;paint()},
    destroy(){legs=[];spaces=[];point=null;svg?.remove()}
  }
}

export function createMap(AMap, container, onPick, onMarker, initial) {
  if (!(container instanceof container.ownerDocument.defaultView.HTMLDivElement)) throw Error('DIV_REQUIRED');
  const map = new AMap.Map(container, { viewMode: '2D', center: initial, zoom: 15, zooms:[2,20],
    rotateEnable:false,scrollWheel: false, resizeEnable:true });
  let overview = false;
  const manualView = () => { overview = false; };
  const stopWheel = wheelControl(map, container, (m, method) => { manualView(); m[method](); });
  container.addEventListener('pointerdown',manualView);
  const advance = () => { container.dataset.viewportEpoch = String(+container.dataset.viewportEpoch + 1); };
  // Local verification only. Coordinates never leave this closure.
  container.dataset.viewportEpoch = '0';
  container.dataset.dragCount = '0';
  container.dataset.resizeCount = '0';
  container.dataset.resizeApi = typeof map.resize === 'function' ? 'method' : 'event';
  function measure() {
    const size = map.getSize?.();
    const w = size?.getWidth?.() ?? size?.width, h = size?.getHeight?.() ?? size?.height;
    if (!Number.isFinite(w) || !Number.isFinite(h)) return false;
    container.dataset.sdkWidth = String(w);
    container.dataset.sdkHeight = String(h);
    return Math.abs(w-container.clientWidth)<=1 && Math.abs(h-container.clientHeight)<=1;
  }
  if (typeof map.getZoom === 'function' && typeof map.getCenter === 'function') {
    let previous, view, moving = false;
    const snapshot = () => {
      const p = map.getCenter();
      return [Number(p.lng), Number(p.lat)];
    };
    // The SDK can request visible tiles before moveend. Record at most one change
    // per gesture and only after the camera actually moves.
    const changed = (inMotion = false) => {
      const current = [...snapshot(), Number(map.getZoom())];
      if (!current.every(Number.isFinite)) return;
      container.dataset.level = String(current[2]);
      if (!moving && view && current.some((v,i) => Math.abs(view[i]-v) > 1e-7)) {
        advance();
        moving = inMotion;
      }
      if (!inMotion) moving = false;
      view = current;
    };
    map.on('complete', () => { container.dataset.level = String(map.getZoom()); changed(); });
    map.on('dragstart', () => { previous = snapshot(); moving = false; container.dataset.dragMoved = 'false'; });
    map.on('zoomstart', () => { moving = false; });
    map.on('dragging', () => changed(true));
    map.on('zoomchange', () => changed(true));
    map.on('dragend', () => {
      const now = snapshot();
      container.dataset.dragMoved = String(!!previous && now.every(Number.isFinite) &&
        Math.hypot(now[0]-previous[0], now[1]-previous[1]) > 0.00001);
      if (container.dataset.dragMoved === 'true') container.dataset.dragCount = String(+container.dataset.dragCount + 1);
      previous = undefined;
    });
    map.on('moveend', () => changed());
    map.on('zoomend', () => { container.dataset.level = String(map.getZoom()); changed(); });
  }
  const makeMarker = (label, candidates = false, returns = false) => {
    const element = container.ownerDocument.createElement('span');
    element.className = 'map-marker map-candidate';
    const index = label.charCodeAt(0) - 65;
    element.dataset.index = String(index);
    element.textContent = candidates ? String(index+1) : index === 0 ? '起' : returns ? '终' : String(index);
    element.onclick = () => onMarker(index);
    return element;
  };
  const routes = createRouteLayer(AMap, map, makeMarker);
  const projection = projectedWalk(AMap,map,container);
  // Opposite walking directions can end at slightly different snapped points.
  // Separate only their clickable badges. The checked route stays untouched.
  let badgeCount = 0, separation;
  function separateBadges(retries = 8) {
    if (!container.querySelectorAll || disposed) return;
    separateCandidates(container);
    projection?.paint()
    // AMap can mount HTML markers after moveend. Recheck only this DOM layer,
    // without moving the camera, reloading the SDK, or issuing any new request.
    const nodes = [...container.querySelectorAll('.map-candidate')];
    if (container.dataset.selected != null) {
      for (const n of nodes) n.classList.toggle('active', n.dataset.index === container.dataset.selected);
    }
    const ready = nodes.length === badgeCount && nodes.every(n => {
      const rect = n.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    });
    if (!ready && retries > 0) {
      separation = setTimeout(() => separateBadges(retries - 1), 100);
    } else container.dataset.layout = ready ? 'settled' : 'incomplete';
  }
  function queueSeparation() {
    clearTimeout(separation);
    if (disposed) return;
    container.dataset.layout = badgeCount ? 'waiting' : 'empty';
    if (badgeCount) separation = setTimeout(separateBadges, 100);
  }
  map.on('zoomend', queueSeparation);
  map.on('moveend', queueSeparation);
  map.on('resize', () => { measure(); queueSeparation(); });
  let disposed = false, cancel;
  let guidePoint=[];
  function clearPoint(){
    if(guidePoint.length)map.remove(guidePoint);
    guidePoint=[];
  }
  function displayGuide(leg,point,view){
    if(disposed)return;
    clearPoint()
    if(point){
      const center=[point.lng,point.lat];
      guidePoint=[
        new AMap.Circle({center,radius:point.accuracyM,strokeColor:'#2177d9',strokeWeight:1,
          fillColor:'#508fff',fillOpacity:0.18,zIndex:55}),
        new AMap.CircleMarker({center,radius:7,strokeColor:'#fff',strokeWeight:2,
          fillColor:'#1464dd',fillOpacity:1,zIndex:160})
      ];
      map.add(guidePoint);
    }
    // Keep an off-route position and its accuracy circle in the same view as
    // the checked line. Refit when stopping so the last fix cannot set the view.
    if(point||view==='follow')routes.fit(true,guidePoint.slice(0,1))
    projection?.fix(point)
    queueSeparation();
  }
  function destroy() {
    if (disposed) return;
    disposed = true;
    clearTimeout(separation);
    container.removeEventListener('pointerdown',manualView);
    stopWheel();
    if (cancel) cancel();
    projection?.destroy()
    map.destroy();
  }
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      map.off('complete', onComplete);
      cancel = null;
      destroy();
      reject(new Error('MAP_COMPLETE_TIMEOUT'));
    }, 15000);
    cancel = () => {
      clearTimeout(timer);
      map.off('complete', onComplete);
      reject(new Error('MAP_DESTROYED'));
    };
    function onComplete() {
      clearTimeout(timer);
      cancel = null;
      map.off('complete', onComplete);
      if (!container.isConnected || !container.clientWidth || !container.clientHeight || !container.childElementCount) {
        destroy();
        reject(new Error('MAP_EMPTY'));
        return;
      }
      measure();
      map.on('click', ({ lnglat }) => onPick(lnglat));
      resolve();
    }
    map.on('complete', onComplete);
  });
  let picks = [];

  function setSelection(origin, destination) {
    if (picks.length) map.remove(picks);
    picks = [origin, destination].flatMap((point, index) => point
      ? [marker(AMap, makeMarker, { ...point, label: index === 0 ? '起' : '终' })] : []);
    if (picks.length) map.add(picks);
  }

  return {
    ready,displayGuide,
    zoomIn: () => { manualView(); map.zoomIn(); },
    zoomOut: () => { manualView(); map.zoomOut(); },
    setSelection,
    refresh({layout=false,shrank=false,dpr=false}={}) {
      if (disposed || !container.isConnected || !container.clientWidth || !container.clientHeight) return false;
      // A changed viewport can request a previous successful drawable under the
      // existing meter. Never retry a failed transfer or reload the SDK here.
      if (layout) advance();
      if (!layout || dpr || !measure()) {
        if (typeof map.resize === 'function') map.resize();
        else container.ownerDocument.defaultView.dispatchEvent(new Event('resize'));
      }
      measure();
      if (layout) container.dataset.resizeCount = String(+container.dataset.resizeCount + 1);
      if (overview && shrank) routes.fit();
      queueSeparation();
      return true;
    },
    renderPoints(stops,candidates,fitView,spaces) {
      clearPoint()
      projection?.route(null)
      // Pending routes can share origin and destination before any checked line exists.
      badgeCount = stops.length;
      overview = !!fitView;
      routes.points(stops,candidates,fitView,spaces);
      if(spaces)projection?.points(stops,spaces)
      queueSeparation();
    },
    focus(point) { manualView(); map.setCenter(position(point), true); queueSeparation(); },
    renderRoute(route,fitView) {
      clearPoint()
      projection?.route(null)
      if (route) setSelection(null, null);
      badgeCount = route?.legs?.length ? route.legs.length + (route.rerouted?0:1) : 0;
      const ok = routes.render(route,fitView);
      if(ok&&route)projection?.route(route)
      overview = !!(ok && route && fitView);
      queueSeparation();
      return ok;
    },
    fit: () => { routes.fit(true,guidePoint.slice(0,1)); overview=true; }, destroy,
  };
}
