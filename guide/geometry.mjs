// Local metre plane for a checked Beijing leg. It never changes coordinate systems.
export const inPilot = (lng, lat) => Number.isFinite(lng) && Number.isFinite(lat)
  && lng >= 115 && lng <= 118 && lat >= 39 && lat <= 42

const different = (a,b) => a[0] !== b[0] || a[1] !== b[1]
export const drawable = p => Array.isArray(p) && p.length >= 2 && p.length <= 10000
  && p.every(a=>Array.isArray(a) && a.length===2 && inPilot(...a)) && p.some(a=>different(a,p[0]))

// Only geometry crosses into the map. Never derive a street from two POIs or
// turn the exploration radius into an asserted administrative boundary.
export function mapSpaces(route) {
  const spaces = route.timeline.map((p,i)=>{
    if (!i) return null
    const stop=route.stops?.[i-1]
    const space=p.space ?? (stop?.id===p.id ? stop?.space : null)
    if (space?.kind==='line' && drawable(space.path))
      return {kind:'line',path:space.path.map(([x,y])=>[x,y])}
    if (space?.kind==='area' && Number.isFinite(space.radiusM) && space.radiusM>0 && space.radiusM<=5000)
      return {kind:'area',radiusM:space.radiusM}
    return null
  })
  return spaces.some(Boolean) ? {spaces} : {}
}

export function usable(j, caps, now = Date.now()) {
  const mock = caps?.mode === 'demo', r = j?.route
  if (!mock && !(caps?.mode === 'live' && caps.enabled === true
      && Number.isSafeInteger(caps.until) && caps.until > now)) return false
  if (j?.simulated !== mock || r?.simulated !== mock || r.checked !== true || r.feasible !== true
    || r.validation !== (mock ? 'mock_checked' : 'amap_checked')
    || !Number.isSafeInteger(j.expiresAt) || j.expiresAt <= now
    || !['CONFIRMED','WALKING','ARRIVED'].includes(j.state)
    || !Array.isArray(r.timeline) || !Array.isArray(r.legs)
    || !r.legs.length || r.legs.length !== r.timeline.length-1 || j.stopCount !== r.legs.length
    || !Number.isSafeInteger(j.station) || j.station > j.stopCount
    || (j.state === 'CONFIRMED' ? j.station !== 0 : j.station < 1)) return false
  return r.timeline.every(p => p?.id && inPilot(p.lng,p.lat))
    && r.legs.every((l,i) => l?.from === r.timeline[i].id && l.to === r.timeline[i+1].id
      && Number.isFinite(l.meters) && l.meters > 0 && Number.isFinite(l.seconds) && l.seconds > 0
      && Array.isArray(l.path) && l.path.length > 1
      && l.path.every(p => Array.isArray(p) && p.length === 2 && inPilot(p[0],p[1])))
}

const degree = 111195
const dist = ([x,y],[a,b]) => Math.hypot(x-a,y-b)
const clamp = (f, max=1) => Math.min(max,Math.max(0,f))
const lerp = ([x,y],[a,b],t) => [x+(a-x)*t,y+(b-y)*t]

// Measure and project once when entering a leg. Only the *current* converted
// point, never a trace, is compared with the leg on subsequent updates.
export function makeGeometry(j) {
  const index = Math.max(1,j.station), {legs,timeline} = j.route, leg = legs[index-1]
  const [baseX,baseY] = leg.path[0], east = degree*Math.cos(baseY*Math.PI/180)
  const project = ([lng,lat]) => [(lng-baseX)*east,(baseY-lat)*degree]
  const paths = legs.map(l => l.path.map(project))
  const path = paths[index-1], target = timeline[index]
  const {spaces=[]} = mapSpaces(j.route)
  const goal = project([target.lng,target.lat])
  const scope=spaces[index]
  const street=scope?.kind==='line'?scope.path.map(project):[]
  function alongStreet(at,accuracy){
    for(let i=1;i<street.length;i++){
      const a=street[i-1], b=street[i], size=dist(a,b)
      if(!size)continue
      const t=clamp(((at[0]-a[0])*(b[0]-a[0])+(at[1]-a[1])*(b[1]-a[1]))/(size*size))
      if(dist(at,lerp(a,b,t))+accuracy<=18)return true
    }
    return false
  }
  const segments = []
  let length = 0
  for (let i=1;i<path.length;i++) {
    const a=path[i-1], b=path[i], size=dist(a,b)
    if (size === 0) continue
    segments.push({a,b,size,start:length,i})
    length += size
  }

  function simulatedFix(fraction) {
    const along = length*clamp(fraction)
    const s = segments.find(s => s.start+s.size >= along) ?? segments.at(-1)
    const [x,y] = s ? lerp(s.a,s.b,clamp((along-s.start)/s.size)) : path[0]
    return {lng:baseX+x/east,lat:baseY-y/degree,accuracyM:14}
  }

  // Align each instruction with its actual ending vertex, in travel order.
  // If steps and path disagree, suppress the unsynchronised instruction.
  const instructions=[]
  let cursor=0
  const ends=[0]
  for(let i=1;i<path.length;i++)ends.push(ends.at(-1)+dist(path[i-1],path[i]))
  for(const step of Array.isArray(leg.steps)?leg.steps:[]){
    if(!drawable(step?.polyline))break
    const last=step.polyline.at(-1)
    let i=cursor+1
    while(i<leg.path.length && different(leg.path[i],last))i++
    if(i===leg.path.length)break
    const instruction=typeof step.instruction==='string' ? step.instruction.trim() : ''
    const road=typeof step.road==='string' ? step.road.trim() : ''
    instructions.push({instruction,road,end:ends[i]})
    cursor=i
  }
  function directions(progress) {
    const along=progress?.along??0
    const segment=segments.find(s=>s.start+s.size>along+.01)
    const bearing=segment ? (360+Math.atan2(segment.b[0]-segment.a[0],segment.a[1]-segment.b[1])*180/Math.PI)%360 : null
    const n=instructions.findIndex(s=>s.end>along+.01)
    const step=instructions[n], next=n<0?null:instructions[n+1]
    return {bearing,instruction:step?.instruction,road:step?.road,next:next?.instruction,
      until:step ? (step.end-along)*leg.meters/length : null}
  }
  function matchFix(fix) {
    const unknown={state:'unknown'}
    if (!fix || !length || !inPilot(fix.lng,fix.lat) || !Number.isFinite(fix.accuracyM)
      || fix.accuracyM<=0 || fix.accuracyM>50) return unknown
    const at = project([fix.lng,fix.lat])
    const candidates = segments.map(({a,b,start,size,i}) => {
      const u = clamp(((at[0]-a[0])*(b[0]-a[0])+(at[1]-a[1])*(b[1]-a[1]))/(size*size))
      return {error:dist(at,lerp(a,b,u)),along:start+size*u,i}
    })
    const match = candidates.reduce((best,c) => c.error < best.error ? c : best)
    if (match.error > Math.max(35,fix.accuracyM+15)) return fix.accuracyM<=25 ? {state:'off'} : unknown
    if (match.error>Math.max(15,fix.accuracyM)) return unknown
    // Branches at crossings, out-and-back paths and offset endpoints cannot
    // safely determine remaining distance from just one point.
    if (candidates.some(c => c.error <= match.error+fix.accuracyM
        && Math.abs(c.along-match.along) > Math.max(15,2*fix.accuracyM))) return unknown
    const ratio = clamp(1-match.along/length), meters = leg.meters*ratio
    const toGoal = dist(at,goal)
    if (meters+Math.max(15,fix.accuracyM) < toGoal) return unknown
    const near = meters<=Math.min(35,leg.meters*.3) && toGoal<=Math.min(30,leg.meters*.45)
      && fix.accuracyM<=Math.min(25,leg.meters*.45)
    const progress={meters,seconds:leg.seconds*ratio,near,i:match.i,along:match.along}
    // A suggested range or street section never substitutes for the endpoint.
    if(match.along>=Math.min(15,length*.25)&&fix.accuracyM<=25){
      if(scope?.kind==='area'&&toGoal+fix.accuracyM<=scope.radiusM)progress.exploring='area'
      if(street.length&&alongStreet(at,fix.accuracyM))progress.exploring='line'
    }
    return {state:fix.accuracyM>25?'unknown':'on',progress}
  }
  function estimate(fix) {
    return matchFix(fix).progress??null
  }

  function display(view,fix,progress) {
    const dot = fix && project([fix.lng,fix.lat]), all = view === 'overview'
    // In follow mode the visible area shrinks with the remaining path. Keep
    // the blue dot and the destination in frame, even if off the path.
    let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity
    function include([x,y],r=0) {
      x0=Math.min(x0,x-r); x1=Math.max(x1,x+r)
      y0=Math.min(y0,y-r); y1=Math.max(y1,y+r)
    }
    if (all) for (const p of paths) for (const a of p) include(a)
    else for (const a of path.slice(progress?.i ?? 0)) include(a)
    const anchors = timeline.map(p=>project([p.lng,p.lat]))
    if (leg.rerouted) anchors[index-1]=path[0]
    if(all)for(const a of anchors)include(a)
    else {
      include(anchors[index])
      if(!progress)include(anchors[index-1])
    }
    if (dot) include(dot,fix.accuracyM)
    const scale = Math.min(248/Math.max(24,x1-x0),124/Math.max(20,y1-y0))
    const xy = ([x,y]) => [170+(x-(x0+x1)/2)*scale,100+(y-(y0+y1)/2)*scale]
    const pins = []
    const placed = dot ? [xy(dot)] : []
    for (const i of [index,...anchors.keys()]) {
      if ((!all && i !== index && i !== index-1) || pins.some(p => p.i === i)) continue
      const at = xy(anchors[i])
      if (at[0] < 14 || at[0] > 326 || at[1] < 14 || at[1] > 186) continue
      const spot = placePin(at,placed)
      placed.push(spot)
      pins.push({i,spot,at})
    }
    const lines = paths.flatMap((p,i) => !all && i+1 !== index ? [] : [{
      active:i+1===index,points:p.map(a => xy(a).map(n => n.toFixed(1)).join(',')).join(' ')}])
    const unit = [1,2,5,10,20,50,100,200,500,1000,2000,5000,10000].filter(v=>v*scale<=64).at(-1)
    const explore=spaces.flatMap((s,i)=>!s||(!all&&i!==index)?[]:[s.kind==='area'?
      {kind:'area',at:xy(anchors[i]),radius:s.radiusM*scale}:
      {kind:'line',points:s.path.map(a=>xy(project(a)).join(',')).join(' ')}])
    const mid=progress ? progress.along+22/scale : length/2
    const s=segments.find(s=>s.start+s.size>mid)
    const arrow=s&&{at:xy(lerp(s.a,s.b,(mid-s.start)/s.size)),bearing:directions({along:mid}).bearing}
    return {lines,pins,unit,scale,dot:dot && xy(dot),explore,arrow}
  }
  return {estimate,match:matchFix,directions,instructions,simulatedFix,display,index,leg,target,length,spaces}
}

// Move the badge, never the measured point. A leader indicates its anchor.
function placePin(at,placed) {
  for (let r=0;r<=130;r+=26) {
    for (let k=0;k<12;k++) {
      const x = at[0]+r*Math.sin(k*Math.PI/6), y=at[1]-r*Math.cos(k*Math.PI/6)
      if (x<14 || x>326 || y<14 || y>186 || (x>297 && y<56) || (x<90 && y>160)) continue
      if (placed.every(p=>dist([x,y],p)>=25)) return [x,y]
    }
  }
  return at
}
