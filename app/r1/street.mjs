// R1: a district illustration, never a georeferenced or navigable base map.
// Provider coordinates are used only for relative placement within this view.
const valid = xy => Array.isArray(xy) && xy.length===2 && Number.isFinite(xy[0]) && Number.isFinite(xy[1]) &&
  xy[0]>=115 && xy[0]<=118 && xy[1]>=39 && xy[1]<=42
const xy = p => [p?.lng,p?.lat]
const bound = (n,a,b) => Math.max(a,Math.min(b,n))

export function mapData({mode,group,selected,route:r,focus=-1,trip}){
  const points=[], legs=[]
  let partial=false, checked=false
  function add(place, index, mark, type, active=false){
    if(!valid(xy(place))) {partial=true; return}
    points.push({id:place.id, name:place.name, xy:xy(place), index, mark, type,
      disabled:place.admitted===false, active:active&&place.admitted!==false})
  }
  if(mode==='choices'){
    for(const [i,p] of (group?.options??[]).entries())add(p,i,String(i+1),'choice',selected===p.id)
  }
  // A finished demo has no POI identifiers. Bind the original checked
  // geometry by station and endpoints; never fill gaps with straight lines.
  if(mode==='recap'){
    const {demoRoute:record,stopCount:n,arrivedCount:count,state}=trip??{}
    const {timeline:t,legs:segments}=record??{}
    const same=(point,p)=>point[0]===p.lng&&point[1]===p.lat
    checked=!!(record?.simulated===true&&record.validation==='mock_checked'&&record.checked===true&&record.feasible===true&&
      ['FINISHED','ENDED_EARLY'].includes(state)&&Number.isInteger(n)&&n>0&&Number.isInteger(count)&&count>=0&&count<=n&&
      Array.isArray(t)&&t.length===n+1&&t.every(p=>valid(xy(p))&&typeof p.name==='string'&&p.name.trim())&&
      Array.isArray(segments)&&segments.length===n&&segments.every((leg,i)=>Array.isArray(leg?.path)&&leg.path.length>1&&
        leg.path.every(valid)&&same(leg.path[0],t[i])&&same(leg.path.at(-1),t[i+1])))
    if(checked){
      for(const [i,p] of t.entries()){
        add(p,i,i===0?'起':i===n?'终':String(i),i===0?'start':i===n?'end':'stop',focus===i)
        points.at(-1).status=i===0?'origin':i<=count?'arrived':'pending'
      }
      for(const leg of segments)legs.push(leg.path)
    }
  }
  if(mode==='route'&&r){
    const back=r.end && (r.origin?.id===r.end.id || valid(xy(r.end))&&r.end.lng===r.origin?.lng&&r.end.lat===r.origin?.lat)
    add(r.origin,-1,back?'起终':'起','start')
    for(const [i,p] of r.stops.entries())add(p,i,String(i+1),'stop',focus===i)
    if(r.end&&!back)add(r.end,-2,'终','end')
    const ordered=[r.origin,...r.stops,...(r.end?[r.end]:[])]
    checked=!partial && r.checked===true && r.feasible===true &&
      (r.simulated===true&&r.validation==='mock_checked'||r.simulated===false&&r.validation==='amap_checked') &&
      r.timeline?.length===ordered.length && r.timeline.every((p,i)=>p.id===ordered[i].id) &&
      r.legs?.length===ordered.length-1 && r.legs.length>0 &&
      r.legs.every((l,i)=>l.from===ordered[i].id && l.to===ordered[i+1].id &&
        Array.isArray(l.path) && l.path.length>1 && l.path.every(valid))
    if(checked)for (const leg of r.legs)legs.push(leg.path)
  }
  return {points,legs,checked,partial}
}

// Preserve aspect ratio and relative bearing in this neighbourhood-scale view.
export function project(coords,{x,y,w,h}){
  if(!coords.length)return ()=>[x+w/2,y+h/2]
  let x0=Infinity,x1=-Infinity,y0=Infinity,y1=-Infinity
  for(const [a,b] of coords){
    x0=Math.min(a,x0); x1=Math.max(a,x1); y0=Math.min(b,y0); y1=Math.max(b,y1)
  }
  const cx=(x0+x1)/2,cy=(y0+y1)/2,ratio=Math.cos(cy*Math.PI/180)
  const scale=Math.min(w/Math.max(1e-7,(x1-x0)*ratio),h/Math.max(1e-7,y1-y0))
  return ([a,b])=>[x+w/2+(a-cx)*ratio*scale,y+h/2+(cy-b)*scale]
}

const svgNS='http://www.w3.org/2000/svg'
function svg(parent,tag,attrs={}){
  const el=document.createElementNS(svgNS,tag)
  for(const [k,v] of Object.entries(attrs))el.setAttribute(k,v)
  parent.append(el)
  return el
}
function node(parent,tag,cls,text){
  const el=document.createElement(tag)
  el.className='cwmap-'+cls
  if(text!==undefined)el.textContent=text
  parent.append(el)
  return el
}
function button(parent,cls,key,title,fn){
  const el=node(parent,'button',cls)
  el.type='button'
  el.title=title
  el.setAttribute('aria-label',title)
  el.dataset.testid='map-'+key
  el.addEventListener('click',e=>{e.stopPropagation();fn?.()})
  return el
}
function icon(el,d,size=20){
  svg(svg(el,'svg',{viewBox:'0 0 24 24',width:size,height:size,'aria-hidden':true}),'path',
    {d,fill:'none',stroke:'currentColor','stroke-linecap':'round','stroke-linejoin':'round','stroke-width':1.8})
}

const views=new WeakMap()
export function drawMap(container,options){
  const {mode,origin,group,selected,route,focus=-1,expanded,onPick,onStop,onOrigin,onToggle,onExample}=options
  const home=mode==='home', choices=mode==='choices',recap=mode==='recap'
  const {points,legs,checked,partial}=mapData(options)
  if(recap&&!checked)return
  const key=JSON.stringify([mode,origin,group?.key,route?.id,points.map(p=>p.id)])
  const old=views.get(container)
  old?.disconnect()
  const state=old?.key===key?old.state:{zoom:1,x:0,y:0}
  container.replaceChildren()
  const root=node(container,'div','viewport')
  root.dataset.mode=mode
  root.dataset.geometry=home?'illustration':checked?'verified':points.length?'markers':'empty'
  root.setAttribute('role','group')
  root.setAttribute('aria-label',home?'街区示意':choices?'候选地点示意图':'规划路线示意图')
  const backdrop=svg(root,'svg',{class:'cwmap-art',viewBox:'0 0 390 330',preserveAspectRatio:'none','aria-hidden':true})
  // This graphic contains only local static artwork; text from the API uses textContent.
  backdrop.innerHTML=districtScene
  const overlay=svg(root,'svg',{class:'cwmap-paths','aria-hidden':true})
  const roads=svg(overlay,'g'), links=svg(overlay,'g')
  const pins=node(root,'div','pins')
  if(home){
    // Positions here are illustration units. No map lookup has yet occurred.
    const item=(name,x,y,mark,type,shape='')=>points.push({name,xy:[x,y],type,mark,shape,index:points.length})
    const examples=[['什刹海地铁站',299,210,icons.metro],['烟袋斜街',246,129,icons.market],
      ['银锭桥',181,181,icons.temple],['万宁桥',190,249,icons.wave]]
    const chosen=examples.find(([name])=>origin===name)
    const [title,x,y]=chosen||[origin?'起点待匹配':'选择起点',299,210]
    item(title,x,y,'起','start')
    if(onExample)for(const [name,a,b,shape] of examples){
      if(a!==x||b!==y)item(name,a,b,'','example',shape)
    }
  }
  const markers=points.map(p=>{
    const interactive=recap||p.type==='choice'||p.type==='stop'||home
    const fn=recap?()=>onStop?.(p.index):p.type==='choice'?()=>onPick?.(p.id):p.type==='stop'?()=>onStop?.(p.index):
      p.type==='example'?()=>onExample?.(p.name):onOrigin
    const title=(p.type==='example'?'示例起点 · ':home?'更改起点 · ':p.mark+' · ')+(p.name||'地点')
    const el=interactive?button(pins,'pin',home&&p.type==='start'?'origin':p.type+'-'+p.index,title,fn):node(pins,'div','pin')
    el.dataset.kind=p.type
    if(recap){
      el.dataset.status=p.status
      el.setAttribute('aria-label',title+' · '+{origin:'出发点',arrived:'已手动确认到达',pending:'未确认到达'}[p.status])
    }
    if(p.disabled)el.disabled=true
    if(interactive&&!home)el.setAttribute('aria-pressed',String(p.active))
    const head=node(el,'span','dot',p.mark)
    if(p.shape)icon(head,p.shape,16)
    const text=node(el,'span','name',p.name)
    return {...p,el,text}
  })
  const legFocus=recap?focus-1:focus
  const legPaths=legs.map((leg,i)=>{
    const current=legFocus<0||i===legFocus
    const border=svg(roads,'polyline',{class:'cwmap-halo'})
    const line=svg(roads,'polyline',{class:current?'cwmap-current':'cwmap-faded','data-leg':i})
    if(recap)line.dataset.status=points[i+1].status
    return {leg,border,line}
  })
  if(legFocus>=0&&legPaths[legFocus])roads.append(legPaths[legFocus].border,legPaths[legFocus].line)
  const notice=!home&&!points.length?'暂无可绘制点位':partial?'部分点位缺少坐标':
    mode==='route'&&!checked?'站序示意 · 待步行核验':home?'示例街区 · 不可导航':
    '离线示意 · 不可导航'
  node(root,'span','notice',notice)
  const pad=node(root,'div','tools')
  function control(key,title,d,fn){
    const b=button(pad,'control',key,title,fn)
    icon(b,d,19)
    return b
  }
  const plus=control('in','放大地图','M12 5v14M5 12h14',()=>zoom(1.35))
  const minus=control('out','缩小地图','M5 12h14',()=>zoom(1/1.35))
  const fit=()=>{Object.assign(state,{zoom:1,x:0,y:0});paint()}
  const reset=control('reset','回到全图','M2 12h5m10 0h5M12 2v5m0 10v5M4 12a8 8 0 1 0 16 0 8 8 0 1 0-16 0',fit)
  const expand=control('expand',expanded?'收起地图':'展开地图',expanded?'M3 9h6V3m6 0v6h6m0 6h-6v6m-6 0v-6H3':icons.expand,onToggle)
  expand.setAttribute('aria-expanded',String(!!expanded))
  let width,height,cx,cy,locate
  function layout(){
    width=root.clientWidth; height=root.clientHeight
    if(!width||!height)return
    const top=home?56:0, bottom=26
    const area={x:40,y:top+38,w:Math.max(50,width-120),h:Math.max(42,height-top-bottom-78)}
    cx=width/2; cy=height/2
    locate=home?([x,y])=>[x*width/390,y*height/330]:
      project([...points.map(p=>p.xy),...legs.flat()],area)
    paint()
  }
  function zoom(mult,x=cx,y=cy){
    const z=bound(state.zoom*mult,1,4)
    state.x=(state.x+cx-x)*z/state.zoom+x-cx
    state.y=(state.y+cy-y)*z/state.zoom+y-cy
    state.zoom=z;paint()
  }
  function paint(){
    if(!width||!height)return
    // Extra margin in the simulated recap backdrop allows a short pan even
    // while all stops fit. The selected route's geometry stays at its own scale.
    const z=state.zoom,artScale=recap?z*1.28:z
    state.x=bound(state.x,-cx*(artScale-1),cx*(artScale-1))
    state.y=bound(state.y,-cy*(artScale-1),cy*(artScale-1))
    const pixel=coord=>{const [x,y]=locate(coord);return [cx+(x-cx)*z+state.x,cy+(y-cy)*z+state.y]}
    backdrop.style.transform=`translate(${state.x}px,${state.y}px) scale(${artScale})`
    root.dataset.zoom=z.toFixed(2)
    minus.disabled=z<=1.0001;plus.disabled=z>=3.9999;reset.hidden=z<=1.0001&&!(recap&&(state.x||state.y))
    const streets=[]
    for(const {leg,line,border} of legPaths){
      const shape=leg.map(pixel),pts=shape.map(p=>p.join(',')).join(' ')
      for(let i=1;i<shape.length;i++)streets.push([shape[i-1],shape[i]])
      line.setAttribute('points',pts);border.setAttribute('points',pts)
    }
    links.replaceChildren()
    const used=[[pad.offsetLeft-3,pad.offsetTop-3,pad.offsetLeft+pad.offsetWidth+3,pad.offsetTop+pad.offsetHeight+3],[0,height-54,154,height]]
    for(const p of markers){
      const [x,y]=pixel(p.xy)
      p.el.hidden=x<0||y<0||x>width||y>height-19
      if(p.el.hidden)continue
      const [a,b]=avoidPins(x,y,used,width,height,home)
      if(Math.hypot(a-x,b-y)>2){
        svg(links,'line',{x1:x,y1:y,x2:a,y2:b,stroke:'#407261','stroke-dasharray':'3 2'})
        svg(links,'circle',{cx:x,cy:y,r:3,fill:'#075a48'})
      }
      p.el.style.left=a+'px';p.el.style.top=b+'px'
      p.x=a;p.y=b
      used.push([a-17,b-17,a+17,b+17])
    }
    // Reserve map controls and legend. Prefer the active label when space is scarce.
    const named=new Set()
    for(const p of [...markers].sort((a,b)=>Number(!!b.active)-Number(!!a.active))){
      if(p.el.hidden)continue
      const place=recap&&[...p.xy,p.name].join('|')
      if(recap&&named.has(place)){p.text.hidden=true;continue}
      p.text.hidden=false
      const w=p.text.offsetWidth,h=p.text.offsetHeight
      const {x,y}=p
      const offset=p.mark==='起终'?22:19
      const boxes=[[x-w-offset,y-h/2],[x+offset,y-h/2],[x-w/2,y-h-19],[x-w/2,y+19]]
      const order=p.type==='start'?[3,0,2,1]:p.type==='example'&&p.index===1?[2,0,1,3]:[0,1,2,3]
      const slots=order.map(i=>boxes[i]).filter(([l,t])=>l>=4&&t>=(home?60:4)&&l+w<=width-4&&t+h<=height-24&&
        !used.some(([a,b,c,d])=>l<c+1&&l+w>a-1&&t<d+1&&t+h>b-1))
      const chosen=slots.find(([l,t])=>!streets.some(([[x1,y1],[x2,y2]])=>
        Math.min(x1,x2)<l+w+3&&Math.max(x1,x2)>l-3&&Math.min(y1,y2)<t+h+3&&Math.max(y1,y2)>t-3))||slots[0]
      if(!chosen){p.text.hidden=true;continue}
      const [l,t]=chosen
      if(recap)named.add(place)
      used.push([l,t,l+w,t+h])
      p.text.style.left=l-x+20+'px';p.text.style.top=t-y+20+'px'
    }
  }

  const fingers=new Map()
  function gesture(){
    const [a,b]=fingers.values()
    return b?[(a[0]+b[0])/2,(a[1]+b[1])/2,Math.hypot(a[0]-b[0],a[1]-b[1])]:[...a,0]
  }
  root.addEventListener('pointerdown',e=>{
    if(e.target.closest('button')||e.button!==0||fingers.size>=2)return
    fingers.set(e.pointerId,[e.clientX,e.clientY])
    root.setPointerCapture(e.pointerId)
  })
  root.addEventListener('pointermove',e=>{
    if(!fingers.has(e.pointerId))return
    const [a,b,r]=gesture()
    fingers.set(e.pointerId,[e.clientX,e.clientY])
    const [x,y,s]=gesture()
    state.x+=x-a;state.y+=y-b
    if(r>0&&s>0){
      const box=root.getBoundingClientRect()
      zoom(s/r,x-box.left,y-box.top)
    }else paint()
  })
  for(const event of ['pointercancel','pointerup','lostpointercapture'])root.addEventListener(event,e=>fingers.delete(e.pointerId))
  root.addEventListener('wheel',e=>{
    if(e.ctrlKey||!expanded)return
    e.preventDefault()
    const box=root.getBoundingClientRect()
    zoom(e.deltaY>0?1/1.16:1.16,e.clientX-box.left,e.clientY-box.top)
  },{passive:false})
  if(!recap&&((focus>=0&&old?.focus!==focus)||(selected&&old?.selected!==selected)))Object.assign(state,{zoom:1,x:0,y:0})
  const observer=new ResizeObserver(layout)
  observer.observe(root)
  views.set(container,{key,state,focus,selected,disconnect:()=>observer.disconnect()})
  layout()
  if(recap)return {fit}
}

// If two markers overlap, displace only the badge, with a leader to its own anchor.
function avoidPins(x,y,used,width,height,home){
  const minY=home?76:20
  if(!used.some(([a,b,c,d])=>x> a-20&&x<c+20&&y>b-20&&y<d+20)&&x<=width-20&&y>=minY&&x>=20&&y<=height-44)return [x,y]
  for(let r=0;r<=220;r+=38){
    for(let angle=0;angle<2*Math.PI;angle+=Math.PI/4){
      const a=bound(x+r*Math.cos(angle),20,width-20),b=bound(y+r*Math.sin(angle),minY,height-44)
      if(!used.some(([l,t,u,v])=>a>l-20&&a<u+20&&b>t-20&&b<v+20))return [a,b]
    }
  }
  return [x,y]
}

// Local R1 vector artwork. Coordinates here belong only to the illustration.
const icons={
 metro:'M6 3h12q2 0 2 3v10q0 2-2 2H6q-2 0-2-2V6q0-3 2-3ZM4 11h16M12 3v8M7 15h1m8 0h1M8 18l-3 3m11-3 3 3',
 temple:'M3 10c4-1 7-4 9-6 2 2 5 5 9 6H3Zm3 3v5m4-5v5m4-5v5m4-5v5M3 20h18M12 2v2',
 wave:'M2 10q2-3 5 0t5 0 5 0 5 0M2 15q2-3 5 0t5 0 5 0 5 0M2 20q2-3 5 0t5 0 5 0 5 0M7 6a5 5 0 0 1 10 0',
 market:'M4 11v10h16V11M3 9l2-6h14l2 6M3 9q2 5 5 0 4 5 8 0 3 5 5 0M9 21v-6h6v6M10 4 8 9m6-5 2 5',
 expand:'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6',
}
const esc=v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const box=(x,y,w,h,r=0,fill='#fff',edge='none',sw=1,extra='')=>`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" stroke="${edge}" stroke-width="${sw}" ${extra}/>`
const circle=(x,y,r,c,edge='none',sw=1)=>`<circle cx="${x}" cy="${y}" r="${r}" fill="${c}" stroke="${edge}" stroke-width="${sw}"/>`
const path=(d,stroke='none',sw=1,fill='none',attrs='')=>`<path d="${d}" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" fill="${fill}" ${attrs}/>`
const group=(name,body,attr='')=>`<g data-name="${esc(name)}" ${attr}>${body}</g>`
function district(){
 let scene=box(0,0,390,330,0,'#e9e8da'),blocks='',small='',roads='',trees=''
 let seed=771
 const random=()=>((seed=seed*16807%2147483647)/2147483647)
 for(let i=0;i<16;i++)for(let j=0;j<15;j++){
  const x=2+i*25,y=1+j*22,w=15+Math.floor(random()*9),h=10+Math.floor(random()*9)
  blocks+=box(x,y,w,h,2,['#dedecf','#e3e1d2','#dfdfd2','#ede9da'][Math.floor(random()*4)])
 }
 scene+=group('街坊建筑',blocks)+path('M0 42L71 40 87 80 137 81 153 123 114 147 0 163Z M195 217L261 233 263 272 211 281 191 262Z M335 18h43v57h-41Z','none',0,'#bfd9aa')
 for(let i=0;i<13;i++){
  const x=-15+i*36
  small+=path(`M${x} 0l4 74 -8 46 4 80 13 130`,'#fbfaf3',3)
 }
 for(let j=0;j<13;j++){
  const y=j*27+8
  small+=path(`M0 ${y}l104 -5 48 4 79 -6 88 5 71 -9`,'#f9f8f0',3)
 }
 for(const d of ['M0 31L127 36 214 24 390 18','M0 117L83 113 144 127 183 122 231 132 290 96 390 93','M85 0L93 70 84 111 102 310','M163 0L169 84 153 123 182 181 220 197 297 209 390 193','M252 0L251 62 246 122 240 182 258 215 270 291 263 330','M350 0L345 103 352 199 380 330','M27 266L144 264 222 291 325 275 390 261']){
  roads+=path(d,'#d5d5c5',9)+path(d,'#fffdf6',7)
 }
 scene+=group('胡同与街道',small+roads)
 const water='M-5 79Q43 93 62 127T125 169Q158 183 179 177L191 185Q177 193 179 220Q181 252 156 278T136 338H20Q21 312 53 285L83 263Q110 250 105 231Q97 208 62 207T-5 189Z'
 scene+=group('水岸与绿地',path(water,'#bad5a2',25,'#9fcfdc')+path(water,'#ecf2dc',8,'#9fcfdc')+path(water,'#82b9ca',1.5,'#acd9e4')+
 path('M-4 146Q26 155 40 176M42 184l18 5M115 200Q143 210 145 235M118 271q-31 30-37 30','#d2ebec',1.8)+
 path('M193 316Q217 277 202 226T175 145L149 80 131 0','#fffdf5',5)+
 path('M141 139L160 167 181 181 200 191 209 216','#bba483',11)+path('M141 139L160 167 181 181 200 191 209 216','#fffdf3',8)+
 path('M313 -5L310 70 312 140 298 212 302 280 310 335','#dec391',15)+path('M313 -5L310 70 312 140 298 212 302 280 310 335','#ffe9ba',12))
 for(let i=0;i<45;i++){
  const [x,y]=i<23?[random()*78+46,76+random()*44]:i<34?[203+random()*44,231+random()*29]:[20+i*3.48,154+(i-34)*2]
  trees+=circle(x.toFixed(1),y.toFixed(1),3+Math.floor(random()*3),'#95bd88')+circle(x.toFixed(1),(y-1).toFixed(1),2.6,'#aed098')
 }
 return scene+group('树木',trees)
}
const districtScene=district()
