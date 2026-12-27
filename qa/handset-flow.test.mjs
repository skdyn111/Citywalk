// Real phone pages and preference transactions. Synthetic HTTPS origin, product
// replies, geolocation and map frame only. Never let a request leave Playwright.
import test,{before,after} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {chromium,chrome} from './browser.mjs'
import {Store} from '../app/db/store.mjs'
import {productLocation} from '../app/server.mjs'
import {profiles} from '../app/recommendations.mjs'
import {draftFor} from '../app/planning/client.mjs'
import {nextDeparture,previewOnly,departureNotice} from '../app/experience/departure.mjs'

const base='https://walk.example.test',map='https://map.example.test'
const converted={lng:116.41,lat:39.95,crs:'GCJ-02',simulated:false,accuracyM:20}
const shifted={...converted,lng:116.42,lat:39.96}
// Isolated frame with the production child and an in-memory SDK substitute.
// Never pass the synthetic GPS sample to the frame or record its messages.
const sdkStub=`
export const loadMapSdk=async()=>({}),validLine=()=>true
export function drawWalk(){return {kind:'route',count:3,legs:2}}
export function createMap(){
 const state=window.testView={center:null,marker:null,moves:0}
 return {
  ready:window.firstFrame,
  focus({lng,lat}){state.center=[lng,lat];state.moves++},
  renderPoints(stops){state.marker=stops[0]?.slice(1,3)},
  renderRoute(){state.marker=null},
  refresh(){return true},destroy(){}
 }
}`
let browser
before(async()=>{browser=await chromium.launch({headless:true,executablePath:chrome,args:['--disable-background-networking']})})
after(async()=>browser?.close())

function route(id,draft,checked=false){
 const origin={id:'origin',name:draft.start,lng:116.39,lat:39.94}
 const stops=['银锭桥','烟袋斜街'].map((name,i)=>({name,id:'test-'+i,activityId:'a'+(i+1),stay:draft.activities[i]?.stay||10,
    visit:'outside',kind:'activity',lng:116.391+i/1000,lat:39.94}))
 const card={id,title:id==='A'?'沿河方案':'街巷方案',origin,stops,checked,simulated:false,transport:'walk'}
 if(!checked)return card
 let finish=36000
 const timeline=[origin,...stops].map((p,i)=>{
   const arrival=finish+(i?120:0),stay=(p.stay||0)*60
   finish=arrival+stay
   return {...p,arrival,stay,finish}
 })
 const legs=stops.map((s,i)=>({from:timeline[i].id,to:s.id,seconds:120,meters:130,path:[[timeline[i].lng,39.94],[s.lng,39.94]]}))
 return {...card,feasible:true,validation:'amap_checked',timeline,legs,walk:240,meters:260,wait:0,stay:finish-36240,total:finish-36000,finish}
}

async function phone(t,width=375){
 const db=new Store(':memory:'),ctx=db.createSession('live')
 const page=await browser.newPage({offline:true,viewport:{width,height:780},isMobile:true,hasTouch:true,serviceWorkers:'block'})
 page.setDefaultTimeout(3000)
 const calls=[],errors=[],capabilities={mode:'live',enabled:true,continuous:true,until:Date.now()+172800000,walkMs:86400000,
   model:true,modelState:'available',map:true,mapPreview:true,walkMap:true,location:true}
 const state={connected:true,nonce:'offline-test',capabilities,expiresAt:capabilities.until,ref:null,journey:null}
 const mock={state,calls,drop:new Set(),delay:{},fail:{},planMs:600000,mapMs:120000,locationMs:120000}
 t.after(async()=>{await page.close();db.close();assert.deepEqual(errors,[])})
 page.on('pageerror',e=>errors.push(e.message))
 const status=()=>({...state,memory:db.memory(ctx),diy:profiles(db,ctx,'list',{})})
 let stars=null,n=0
 function reply(key,payload){
  const {ref,journey:j}=state
  const revise=st=>({...ref,state:st,revision:++ref.revision})
  if(key==='status'||key==='session')return status()
  if(key.startsWith('preferences/'))return profiles(db,ctx,key.slice(12),payload)
  if(key==='new'){
   state.previewOnly=payload.preview===true
   state.ref={mode:payload.mode,bid:'test-'+ ++n,revision:1,expires:Date.now()+mock.planMs,state:'DRAFT'}
   state.editable=true
   return {ref:state.ref}
  }
  if(key==='discard'){
   state.ref=null
   state.planningDraft=null
   return {ref,invalidated:true}
  }
  if(key==='location/reserve')return {ref:state.ref=revise('DRAFT'),ticket:'test',expiresAtMs:Date.now()+mock.locationMs}
  if(key==='location/resolve')return {ref:state.ref=revise('DRAFT'),startRef:'test-location',serverNowMs:Date.now(),expiresAtMs:Date.now()+mock.locationMs,...(mock.point??converted)}
  if(key==='map/revoke')return {revoked:true}
  if(key==='map/issue')return {ticket:'test-map'}
  if(key==='map/redeem')return {mapConfig:{available:true,origin:map,bootstrap:'offline',preview:true,expiresAtMs:Math.min(ref?.expires??Infinity,Date.now()+mock.mapMs)}}
  if(key==='turn'){
   const draft={...payload.draft,activities:['银锭桥','烟袋斜街'].map((place,i)=>({place,id:'a'+(i+1),stay:10,visit:'outside',
     type:'named_place',staySource:'user',from:'',to:'',required:true}))}
   return {ref:state.ref=revise('DRAFT'),draft}
  }
  if(key==='resolve'){
   state.planningDraft=payload.draft
   state.planningStartNow=!!payload.startNow
   state.planningChoice=payload.preference??null
   state.editable=false
   return {ref:state.ref=revise('DRAFT'),groups:[{key:'start',label:'起点',query:payload.draft.start,
    options:[{name:payload.draft.start,id:'origin',admitted:true,lng:116.39,lat:39.94}]}]}
  }
  if(key==='plan')return {ref:state.ref=revise('READY'),routes:['A','B'].map(id=>route(id,state.planningDraft))}
  if(key==='select'){
   state.selected=payload.routeId
   return {ref:state.ref=revise('GRANTED'),confirmId:'checked',route:route(payload.routeId,state.planningDraft,true)}
  }
  if(key==='confirm'){
   state.ref=null
   state.journey={tripId:'offline-trip',state:'CONFIRMED',mode:ref.mode,version:1,station:0,stopCount:2,
    route:route(state.selected,state.planningDraft,true),simulated:false,expiresAt:Date.now()+86400000}
   return {receipt:{tripId:state.journey.tripId},journey:state.journey}
  }
  if(key.startsWith('walk/')){
   if(key==='walk/start')Object.assign(j,{station:1,state:'WALKING',startedAt:Date.now()})
   if(key==='walk/arrive')j.state='ARRIVED'
   if(key==='walk/next')Object.assign(j,{station:j.station+1,state:'WALKING'})
   if(['walk/early','walk/finish'].includes(key))Object.assign(j,{state:key==='walk/early'?'EARLY':'FINISHED',endedAt:Date.now(),route:null,canRate:true})
   j.version++
   return {journey:j}
  }
  if(key==='feedback-state')return {version:0,ratings:{},withdrawn:false,route:{revision:stars?1:0,stars,withdrawn:false}}
  if(key==='route-feedback'){stars=payload.stars;return {revision:1}}
  if(key==='trips/list')return {trips:[{...j,hasFeedback:!!stars,arrivedCount:2,draft:state.planningDraft}]}
  throw Error('Unexpected action '+key)
 }
 await page.route('**/*',async r=>{
  const req=r.request(),url=new URL(req.url()),path=url.pathname
  try{
   if(mock.centerMap&&url.origin===map){
    if(url.search||url.hash)throw Error('unexpected frame URL')
    if(path==='/embed/')return r.fulfill({contentType:'text/html',body:`<meta name="parent-origin" content="${base}">
      <div id="plot" style="width:360px;height:350px"><span class="amap-logo">logo</span><span class="amap-copyright">copyright</span></div>
      <nav hidden><button id="plus"></button><button id="minus"></button><button id="fit"></button></nav>
      <script>
       window.firstFrame=${mock.slowSdk?'new Promise(ok=>window.drawFirst=ok)':'Promise.resolve()'}
       addEventListener('message',({data})=>{
         const r=data?.route
         if(r?.kind!=='home')return
         if(Object.keys(r).sort().join()!=='kind,points'||r.points.some(p=>Object.keys(p).sort().join()!=='lat,lng'))
           window.unexpectedFields=true
         if(r.points.length&&(!window.testView||!document.getElementById('plot').dataset.ready))
           window.prematurePoint=true
       })
      </script><script type="module" src="/frame.mjs"></script>`})
    if(path==='/frame.mjs')return r.fulfill({contentType:'text/javascript',body:readFileSync(new URL('../mobile/map-child.mjs',import.meta.url))})
    if(path==='/map-amap.mjs')return r.fulfill({contentType:'text/javascript',body:sdkStub})
    if(path==='/product/map/bind')return r.fulfill({json:{id:'a'.repeat(36)}})
    if(path==='/product/map/arm')return r.fulfill({json:{expires:mock.mapDeadline}})
    if(path==='/product/map/status')return r.fulfill({status:204,headers:{'X-CW-Map-Until':String(mock.mapDeadline)}})
    throw Error('unexpected offline map request')
   }
   if(url.href===map+'/embed/'&&mock.holdMap)return r.fulfill({contentType:'text/html',body:'<p>loading</p>'})
   if(url.href===map+'/embed/')return r.fulfill({contentType:'text/html',body:`<script>
    addEventListener('message',e=>{if(e.data.type==='cw-map')parent.postMessage('cw-map-loaded',e.origin)})
    parent.postMessage('cw-map-ready','${base}')
   </script>`})
   assert.equal(url.origin,base)
   if(path.startsWith('/product/')){
    const key=path.slice(9),data=req.postDataJSON()
    calls.push({key,data})
    if(mock.delay[key])await new Promise(ok=>setTimeout(ok,mock.delay[key]))
    if(mock.fail[key])return r.fulfill({status:mock.fail[key].status,json:mock.fail[key]})
    const json=key==='location/resolve'
      ?await productLocation({capabilities,run:(_,key,payload)=>reply(key,payload)},null,data)
      :reply(key,data)
    if(json.mapConfig)mock.mapDeadline=json.mapConfig.expiresAtMs
    if(mock.drop.delete(key))return r.abort()
    return r.fulfill({json})
   }
   assert.match(path,/^\/(r1|experience|live|planning|guide|geo)\//)
   const asset=path==='/experience/'?'/r1/index.html':path
   const file=asset.startsWith('/guide/')?asset:'/app'+asset
   let body=readFileSync(new URL('..'+file,import.meta.url),'utf8')
   const contentType={mjs:'text/javascript',css:'text/css',html:'text/html',svg:'image/svg+xml'}[asset.split('.').at(-1)]
   if(contentType==='text/html')body=body.replace('</head>','<meta name="cw-handset" content="1"></head>')
   if(path==='/experience/'&&mock.consent)body=body.replace('/r1/main.mjs','/r1/consent.mjs')
   return r.fulfill({body,contentType:contentType+'; charset=utf-8'})
  }catch(e){errors.push(e.message);await r.abort()}
 })
 const by=id=>page.getByTestId(id)
 const idle=()=>page.waitForFunction(()=>!document.querySelector('[aria-busy=true]'))
 async function hit(...ids){for(const id of ids){await by(id).click();await idle()}}
 async function open(path='/experience/'){await page.goto(base+path);await idle()}
 async function background(){
  await page.evaluate(()=>{
   Object.defineProperty(document,'hidden',{configurable:true,value:true})
   Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'})
   document.dispatchEvent(new Event('visibilitychange'))
   delete document.hidden
   delete document.visibilityState
   document.dispatchEvent(new Event('visibilitychange'))
  })
  await idle()
 }
 return Object.assign(mock,{page,by,hit,idle,open,background})
}

test('手机行程有效期随当前服务变化，超过原两小时仍可确认，会话先到期仍只可预览',()=>{
 const now=Date.UTC(2026,0,1,0,0),d={date:'2026-01-01',depart:'11:00'}
 const app={capabilities:{mode:'live',walkMs:86400000,until:now+172800000},expiresAt:now+172800000}
 assert.equal(previewOnly(d,app,now),false)
 assert.doesNotMatch(departureNotice(d,app,null,now),/仅供预览/)
 app.expiresAt=now+60000
 assert.equal(previewOnly(d,app,now),true)
})

test('手机核验后预计结束超出会话有效期，保留路线并阻止确认',async t=>{
 const {state,by,hit,open,calls}=await phone(t)
 state.expiresAt=Date.now()+600000
 await open()
 await hit('resolve','departure-confirm','candidate-start-0','plan','confirm','proceed')
 assert.equal(await by('confirm').count(),0)
 assert.equal(await by('route-0').isVisible(),true)
 assert.equal(await by('preview-time').isVisible(),true)
 assert.equal(calls.filter(x=>x.key==='confirm').length,0)
})

test('核验与最终保存之间行程可用时间变化，可返回修改且不会重复保存',async t=>{
 const {by,hit,open,fail,calls}=await phone(t)
 fail.confirm={status:422,code:'WALK_WINDOW',message:'已超出可用时间'}
 await open()
 await hit('resolve','departure-confirm','candidate-start-0','plan','confirm','proceed','confirm','confirm-save')
 assert.equal(await by('preview-time').isVisible(),true)
 assert.equal(await by('confirm').count(),0)
 assert.equal(calls.filter(x=>x.key==='confirm').length,1)
})

test('城市探索主入口仅本次同意开图，拒绝、复阅、刷新均不重复开图',async t=>{
 const phoneUI=await phone(t,320)
 const {open,hit,by,page,calls,state}=phoneUI
 phoneUI.consent=true
 await open()
 assert.equal(await by('entry-map').count(),1)
 assert.equal(calls.length,0)
 await page.getByRole('button',{name:'不同意',exact:true}).click()
 assert.equal(await by('entry-map').count(),0)
 assert.equal(calls.length,0)
 await page.getByRole('button',{name:'返回阅读'}).click()
 await by('entry-map').evaluate(b=>b.click())
 assert.equal(calls.length,0)
 await hit('entry-map')
 await page.locator('.handset-map[data-state="ready"]').waitFor()
 assert.match(await by('quick').textContent(),/城市探索/)
 assert.equal(await page.locator('iframe').count(),1)
 assert.equal(calls.filter(x=>x.key==='map/issue').length,1)
 assert.equal(calls.some(x=>x.key.startsWith('location/')||x.key==='turn'),false)
 await hit('settings','privacy')
 assert.equal(await by('entry-map').count(),0)
 await page.getByRole('button',{name:'返回设置'}).click()
 await page.reload()
 await by('quick').waitFor()
 assert.equal(await page.locator('iframe').count(),0)
 assert.equal(calls.filter(x=>x.key==='map/issue').length,1)
})

test('首屏只有两个选项，用户可关闭已同意的底图且不会自动重开',async t=>{
 const ui=await phone(t)
 ui.consent=true
 const {open,hit,by,page,calls}=ui
 await open()
 assert.deepEqual(await page.locator('dialog.cw-privacy button').allTextContents(),['不同意','同意并打开高德底图'])
 await hit('entry-map')
 await page.locator('.handset-map[data-state="ready"]').waitFor()
 await hit('handset-map','minutes-90')
 assert.equal(await page.locator('iframe').count(),0)
 assert.equal(calls.filter(x=>x.key==='map/issue').length,1)
})

test('主入口开图遇慢首帧可以编辑条件和切换智能，不留地图或再开一张',async t=>{
 const ui=await phone(t)
 ui.consent=ui.holdMap=true
 const {open,hit,by,page,calls}=ui
 await open()
 await hit('entry-map')
 await page.locator('iframe').waitFor({state:'attached'})
 await hit('minutes-90','theme-history')
 assert.equal(await by('minutes-90').getAttribute('aria-pressed'),'true')
 await hit('itinerary')
 await by('intent').waitFor()
 assert.equal(await page.locator('iframe').count(),0)
 assert.equal(calls.filter(x=>x.key==='map/issue').length,1)
 assert.equal(calls.filter(x=>x.key==='discard').length,1)
})

test('首开地图失败仍可直接编辑 DIY；不自动重试、不弹结束规划',async t=>{
 const ui=await phone(t)
 ui.consent=true
 ui.fail['map/issue']={status:429,code:'LIMIT',message:'地图暂停'}
 const {open,hit,by,calls}=ui
 await open()
 await hit('entry-map')
 await by('quick').waitFor()
 await hit('diy')
 await by('diy-prev').waitFor()
 assert.equal(calls.filter(x=>x.key==='map/issue').length,1)
 assert.equal(calls.filter(x=>x.key==='map/redeem').length,0)
})

test('首开建单响应丢失只读恢复，后续可按表单规划，不重复签发',async t=>{
 const ui=await phone(t)
 ui.consent=true
 ui.drop.add('new')
 const {open,hit,by,calls,page}=ui
 await open()
 await hit('entry-map')
 await by('quick').waitFor()
 await ui.idle()
 assert.equal(calls.filter(x=>x.key==='status').length,1)
 assert.equal(calls.some(x=>x.key.startsWith('map/')),false)
 await hit('minutes-90','resolve','departure-confirm')
 assert.equal(calls.filter(x=>x.key==='new').length,1)
 assert.equal(calls.find(x=>x.key==='resolve').data.draft.minutes,90)
 assert.equal(await page.locator('iframe').count(),0)
})

test('首屏确认后切后台再回来，不在连接完成时补发开图请求',async t=>{
 const ui=await phone(t)
 ui.consent=true
 ui.delay.session=300
 const {open,by,calls,page,background}=ui
 await open()
 const connecting=page.waitForRequest('**/product/session')
 await by('entry-map').click()
 await connecting
 await background()
 await by('quick').waitFor()
 assert.equal(calls.some(x=>x.key==='new'||x.key.startsWith('map/')),false)
})

test('手机设置可重新打开用户协议和隐私政策，不触发地图或定位操作',async t=>{
 const {page,hit,by,open,calls}=await phone(t)
 await open()
 await page.evaluate(()=>document.addEventListener('cw-privacy',()=>document.body.dataset.notice='opened'))
 await hit('settings')
 assert.equal(await by('privacy').isVisible(),true)
 await hit('privacy')
 assert.equal(await page.locator('body').getAttribute('data-notice'),'opened')
 assert.deepEqual(calls.map(x=>x.key),['session'])
})

test('已同意的底图可跟随已确认行程，切后台后需再次同意',async t=>{
 const {page,hit,open,calls,by,background}=await phone(t)
 await open()
 await hit('handset-map','allow-map','resolve','departure-confirm','candidate-start-0','plan','confirm','proceed','confirm','confirm-save')
 await by('continue').click()
 await by('begin').waitFor()
 if(await page.evaluate(()=>!!Element.prototype.moveBefore))assert.equal(await page.locator('#map-slot iframe').count(),1)
 await hit('begin')
 await background()
 assert.equal(await page.locator('iframe').count(),0)
 assert.equal(calls.filter(x=>x.key==='map/issue').length,1)
 assert.equal(await by('arrive').isVisible(),true)
 await by('map').click()
 await hit('yes')
 assert.equal(await page.locator('#map-slot iframe').count(),1)
})

test('地图加载失败不影响手动匹配，智能需求切后台后需重新同意',async t=>{
 const {page,by,hit,open,calls,fail,background}=await phone(t)
 fail['map/redeem']={status:410,code:'MAP_GATE',message:'凭证到期'}
 await open()
 await hit('handset-map','allow-map','minutes-90','resolve','departure-confirm')
 await by('candidate-start-0').waitFor()
 await hit('back','itinerary','proceed')
 await by('intent').fill('银锭桥')
 await hit('agree')
 await background()
 assert.equal(await by('agree').isChecked(),false)
 assert.equal(await by('intent').inputValue(),'银锭桥')
 assert.equal(calls.filter(x=>x.key==='turn').length,0)
 assert.equal(await page.locator('iframe').count(),0)
})

test('载入行程时网络中断可手动重读，且不会发起多个自动状态请求',async t=>{
 const {by,hit,open,calls,fail,state}=await phone(t)
 fail.status={status:503,code:'NETWORK',message:'暂时不可用'}
 state.journey={tripId:'offline-trip',mode:'quick',state:'WALKING',station:2,stopCount:2,startedAt:Date.now()-65000,
    version:4,route:route('A',{start:'什刹海地铁站',activities:[]},true),expiresAt:Date.now()+600000,simulated:false}
 await open('/experience/index.html#batch-walk')
 await by('refresh').waitFor()
 assert.equal(calls.filter(x=>x.key==='status').length,1)
 delete fail.status
 await hit('refresh')
 assert.equal(await by('arrive').isVisible(),true)
})

test('刷新规划页后可找回已提交的手填起点、主题和时长，不重发匹配',async t=>{
 const {hit,open,by,page,calls}=await phone(t)
 await open()
 await hit('origin','example-origin-2','origin-apply','minutes-90','theme-history','resolve','departure-confirm')
 await by('candidate-start-0').waitFor()
 await page.reload()
 await hit('restart','proceed')
 assert.match(await by('origin').textContent(),/安定门/)
 assert.equal(await by('minutes-90').getAttribute('aria-pressed'),'true')
 assert.equal(await by('theme-history').getAttribute('aria-pressed'),'true')
 assert.equal(calls.filter(x=>x.key==='resolve').length,1)
})

test('首页仅开底图时，切后台收起，规划和地图短票到期后可手动重新同意',async t=>{
 const mobile=await phone(t)
 const {hit,by,open,page,background,calls}=mobile
 mobile.planMs=1500
 await open()
 await hit('handset-map','allow-map')
 assert.equal(await page.locator('iframe').count(),1,JSON.stringify([calls.map(x=>x.key),await page.locator('#toast').textContent()]))
 await background()
 assert.equal(await page.locator('iframe').count(),0)
 assert.equal(calls.filter(x=>x.key==='map/issue').length,1)
 await page.waitForTimeout(1550)
 await hit('handset-map','allow-map')
 assert.equal(await page.locator('iframe').count(),1)
 assert.equal(calls.filter(x=>x.key==='new').length,2)
 assert.equal(await by('resolve').isEnabled(),true)
})

test('地图发票期间切到后台并立即返回，不继续兑换旧票或加载 SDK',async t=>{
 const {page,by,hit,open,delay,background,calls}=await phone(t)
 delay['map/issue']=500
 await open()
 await hit('handset-map')
 const started=page.waitForRequest('**/product/map/issue')
 await by('allow-map').click()
 await started
 await background()
 assert.equal(calls.filter(x=>x.key==='map/redeem').length,0)
 assert.equal(await page.locator('iframe').count(),0)
 assert.equal(await by('handset-map').isEnabled(),true)
})

test('定位预留过期明确提示，可手输，智能整理在新规划内进行，旧定位不发送',async t=>{
 const mobile=await phone(t)
 const {hit,open,by,page,calls}=mobile
 mobile.locationMs=0
 await open()
 await hit('itinerary','locate','proceed','proceed')
 await by('origin-input').waitFor()
 assert.match(await page.locator('#layer').innerText(),/过期/)
 await hit('example-origin-2','origin-apply')
 await by('intent').fill('去银锭桥')
 await hit('agree','turn')
 const reserved=calls.find(x=>x.key==='location/reserve'),turn=calls.find(x=>x.key==='turn')
 assert.notEqual(reserved.data.bid,turn.data.bid)
 assert.equal(turn.data.draft.start,'安定门地铁站')
 assert.equal(calls.filter(x=>x.key==='location/resolve').length,0)
})

test('再次定位精度不足，返回后起点与匹配请求一致，不复用旧定位并保留条件',async t=>{
 const {open,hit,by,page,calls}=await phone(t)
 const context=page.context()
 await context.grantPermissions(['geolocation'],{origin:base})
 const sample={longitude:116.39,latitude:39.935}
 await context.setGeolocation({...sample,accuracy:20})
 await open()
 await hit('origin','example-origin-2','origin-apply','minutes-90','theme-history','locate','proceed','proceed','proceed')
 assert.match(await by('origin').textContent(),/本次位置/)
 await context.setGeolocation({...sample,accuracy:240})
 await hit('locate','proceed','proceed')
 assert.match(await page.locator('#layer').innerText(),/精度不足.*200 米/)
 await hit('dismiss')
 const shown=await by('origin').textContent()
 assert.equal(await by('minutes-90').getAttribute('aria-pressed'),'true')
 assert.equal(await by('theme-history').getAttribute('aria-pressed'),'true')
 assert.equal(calls.filter(x=>x.key==='location/reserve').length,2)
 assert.equal(calls.filter(x=>x.key==='location/resolve').length,1)
 await hit('resolve')
 if(await by('departure-confirm').isVisible())await hit('departure-confirm')
 assert.equal(calls.some(x=>x.key==='resolve'),false)
 assert.match(shown,/重新选择起点/)
 assert.match(await page.locator('#layer').innerText(),/选择起点|选择出发地点/)
 await hit('proceed','origin-apply','resolve')
 if(await by('departure-confirm').isVisible())await hit('departure-confirm')
 const request=calls.find(x=>x.key==='resolve').data
 assert.equal(request.startRef,undefined)
 assert.equal(request.draft.start,'安定门地铁站')
 assert.equal(request.draft.minutes,90)
 assert.equal(request.draft.theme,'history')
})

test('首次定位精度不足不发坐标，主动重试并重新同意后可用新定位规划',async t=>{
 const {open,hit,by,page,calls}=await phone(t)
 const context=page.context()
 await context.grantPermissions(['geolocation'],{origin:base})
 const sample={longitude:116.39,latitude:39.935}
 await context.setGeolocation({...sample,accuracy:240})
 await open()
 await hit('minutes-90','locate','proceed','proceed')
 assert.match(await page.locator('#layer').innerText(),/精度不足.*200 米/)
 assert.match(await by('origin').textContent(),/重新选择起点/)
 assert.equal(calls.filter(x=>x.key==='location/resolve').length,0)
 await context.setGeolocation({...sample,accuracy:20})
 await hit('retry-location')
 assert.equal(calls.filter(x=>x.key==='location/reserve').length,1)
 assert.match(await page.locator('#layer').innerText(),/同意本次定位/)
 await hit('proceed','proceed','proceed')
 assert.match(await by('origin').textContent(),/本次位置/)
 assert.match(await page.locator('#toast').innerText(),/定位成功/)
 assert.equal(calls.filter(x=>x.key==='location/reserve').length,2)
 assert.equal(new Set(calls.filter(x=>x.key==='location/reserve').map(x=>x.data.bid)).size,2)
 assert.equal(calls.filter(x=>x.key==='location/resolve').length,1)
 await hit('resolve','departure-confirm')
 const request=calls.find(x=>x.key==='resolve').data
 assert.equal(request.startRef,'test-location')
 assert.equal(request.draft.start,'')
 assert.equal(request.draft.minutes,90)
})

test('定位精度不足时保留已授权的首页底图，取消 DIY 或切换出行方式也不误用默认起点',async t=>{
 const {open,hit,by,page,calls}=await phone(t)
 const context=page.context()
 await context.grantPermissions(['geolocation'],{origin:base})
 await context.setGeolocation({longitude:116.39,latitude:39.935,accuracy:240})
 await open()
 await hit('handset-map','allow-map','locate','proceed','proceed','dismiss')
 assert.equal(await page.locator('iframe').count(),1)
 assert.equal(calls.filter(x=>x.key==='discard').length,0)
 assert.equal(calls.filter(x=>x.key==='map/issue').length,1)
 assert.equal(calls.filter(x=>x.key==='location/resolve').length,0)
 await hit('diy','diy-reset','diy-prev')
 await hit('mode-transit','mode-walk')
 assert.match(await by('origin').textContent(),/重新选择起点/)
 await hit('resolve')
 if(await by('departure-confirm').isVisible())await hit('departure-confirm')
 assert.equal(calls.some(x=>x.key==='resolve'),false)
 assert.match(await page.locator('#layer').innerText(),/选择起点/)
})

async function centerPhone(t){
 const ui=await phone(t)
 ui.centerMap=true
 const context=ui.page.context()
 await context.grantPermissions(['geolocation'],{origin:base})
 await context.setGeolocation({longitude:116.39,latitude:39.935,accuracy:20})
 const frame=()=>ui.page.frames().find(f=>f.url().startsWith(map+'/embed/'))
 const ready=async()=>{
  await ui.page.locator('.handset-map[data-state="ready"]').waitFor()
  return frame()
 }
 const centered=async(expected=converted)=>{
  const f=await ready()
  await f.waitForFunction(([x,y])=>testView.center?.[0]===x&&testView.center[1]===y&&
    testView.marker?.[0]===x&&testView.marker[1]===y,[expected.lng,expected.lat],{timeout:900})
  assert.ok(await f.evaluate(()=>!window.prematurePoint&&!window.unexpectedFields&&testView.moves===1))
  assert.ok(await ui.page.evaluate(()=>{
   const data=JSON.stringify([localStorage,sessionStorage,location.href,history.state])
   return !/test-location|116\.39|116\.41|116\.42|startRef/.test(data)
  }))
 }
 const empty=async()=>{
  const f=await ready()
  await f.waitForFunction(()=>!testView.marker&&!window.unexpectedFields&&
    (!testView.center||testView.center[0]===116.414&&testView.center[1]===39.949),null,{timeout:900})
 }
 return Object.assign(ui,{frame,ready,centered,empty})
}

test('定位居中：先开图后定位，确认前不传点，确认后仅传转换点，改手填清空',async t=>{
 const {open,hit,calls,page,centered,empty,frame}=await centerPhone(t)
 await open()
 await hit('handset-map','allow-map','locate','proceed','proceed')
 await empty()
 assert.equal(calls.some(x=>x.key==='location/resolve'),false)
 assert.match(await page.locator('#layer').innerText(),/底图/)
 await hit('proceed')
 await centered()
 await hit('minutes-90','theme-history')
 await centered()
 await hit('origin','example-origin-2','origin-apply')
 await empty()
 assert.equal(await frame().evaluate(()=>testView.moves),2)
 for(const key of ['location/reserve','location/resolve','map/issue','map/redeem'])
  assert.equal(calls.filter(x=>x.key===key).length,1)
})

test('定位居中：先定位不擅自开图，明确开图后居中，关闭与切后台不重开、不重复取点',async t=>{
 const {open,hit,page,calls,centered,background}=await centerPhone(t)
 await open()
 await hit('locate','proceed','proceed','proceed')
 assert.equal(calls.some(x=>x.key.startsWith('map/')),false)
 await hit('handset-map','allow-map')
 await centered()
 await hit('handset-map','minutes-90')
 assert.equal(await page.locator('iframe').count(),0)
 await hit('handset-map','allow-map')
 await centered()
 await background()
 await hit('minutes-60')
 assert.equal(await page.locator('iframe').count(),0)
 assert.equal(calls.filter(x=>x.key==='map/issue').length,2)
 assert.equal(calls.filter(x=>x.key==='location/resolve').length,1)
})

test('定位居中：初次底图首帧晚到，等地图就绪再换预留版本，保留同一底图',async t=>{
 const ui=await centerPhone(t)
 ui.consent=ui.slowSdk=true
 const {open,hit,calls,page,frame,centered}=ui
 await open()
 await hit('entry-map')
 await page.frameLocator('iframe').locator('#plot').waitFor()
 await frame().waitForFunction(()=>!!window.testView)
 await hit('locate','proceed')
 assert.equal(calls.some(x=>x.key==='location/reserve'),false)
 assert.equal(await page.locator('[aria-busy=true]').count(),0)
 await frame().evaluate(()=>window.drawFirst())
 await page.getByRole('button',{name:'获取一次位置'}).waitFor()
 await hit('proceed','proceed')
 await centered()
 assert.equal(calls.filter(x=>x.key==='map/issue').length,1)
 assert.equal(calls.filter(x=>x.key==='location/reserve').length,1)
})

test('定位居中：慢首帧等待期间切到后台，不在返回时补发定位预留',async t=>{
 const ui=await centerPhone(t)
 ui.consent=ui.slowSdk=true
 const {open,hit,calls,page,background}=ui
 await open()
 await hit('entry-map')
 await page.frameLocator('iframe').locator('#plot').waitFor()
 await hit('locate','proceed')
 await background()
 await page.waitForFunction(()=>document.querySelector('.handset-map').dataset.state==='stopped')
 await ui.idle()
 assert.equal(await page.locator('iframe').count(),0)
 assert.equal(calls.some(x=>x.key.startsWith('location/')),false)
 assert.equal(await page.locator('#layer').isVisible(),false)
})

test('定位居中：慢首帧可主动收图再定位，不自动重开或复用旧授权',async t=>{
 const ui=await centerPhone(t)
 ui.consent=ui.slowSdk=true
 const {open,hit,calls,page,centered}=ui
 await open()
 await hit('entry-map')
 await page.frameLocator('iframe').locator('#plot').waitFor()
 await hit('locate','proceed','skip-map-load','proceed','proceed')
 assert.equal(await page.locator('iframe').count(),0)
 assert.equal(calls.filter(x=>x.key==='location/resolve').length,1)
 assert.equal(calls.filter(x=>x.key==='map/issue').length,1)
 ui.slowSdk=false
 await hit('handset-map','allow-map')
 await centered()
})

test('定位居中：等待开图期间定位到期，首帧不能使用过期结果',async t=>{
 const ui=await centerPhone(t)
 ui.slowSdk=true
 const {open,hit,page,frame,empty,by,idle}=ui
 await open()
 await hit('locate','proceed','proceed')
 ui.locationMs=700
 await hit('proceed','handset-map')
 await by('allow-map').click()
 await page.frameLocator('iframe').locator('#plot').waitFor()
 await frame().waitForFunction(()=>!!window.testView)
 await page.waitForTimeout(750)
 await frame().evaluate(()=>window.drawFirst())
 await idle()
 await empty()
 assert.ok(await frame().evaluate(()=>!window.prematurePoint&&testView.moves===0))
})

test('定位居中：错误坐标系的转换回执不进入隔离地图',async t=>{
 const ui=await centerPhone(t)
 ui.point={...converted,crs:'WGS-84'}
 const {open,hit,empty,frame}=ui
 await open()
 await hit('handset-map','allow-map','locate','proceed','proceed','proceed')
 await empty()
 assert.equal(await frame().evaluate(()=>testView.moves),0)
})

test('定位居中：定位过期清除点位，撤销后新定位须按新单同意底图，拒用低精度',async t=>{
 const ui=await centerPhone(t)
 const {open,hit,by,calls,page,centered,empty}=ui
 await open()
 await hit('handset-map','allow-map','locate','proceed','proceed')
 ui.locationMs=800
 await hit('proceed')
 await centered()
 await empty()
 ui.locationMs=120000
 ui.point=shifted
 await hit('locate','proceed','proceed','proceed')
 assert.equal(await page.locator('iframe').count(),0)
 await hit('handset-map','allow-map')
 await centered(shifted)
 await page.context().setGeolocation({longitude:116.39,latitude:39.935,accuracy:250})
 await hit('locate','proceed','proceed','dismiss')
 assert.match(await by('origin').textContent(),/重新选择起点/)
 assert.equal(await page.locator('iframe').count(),0)
 await hit('handset-map','allow-map')
 await empty()
 assert.equal(calls.filter(x=>x.key==='location/resolve').length,2)
})

test('定位居中：匹配后切换候选与路线，不把首页定位当作路线焦点',async t=>{
 const {open,hit,by,centered,frame,calls}=await centerPhone(t)
 await open()
 await hit('handset-map','allow-map','locate','proceed','proceed','proceed')
 await centered()
 await hit('resolve','departure-confirm')
 await frame().waitForFunction(()=>document.getElementById('plot').dataset.renderedKind==='candidates')
 await hit('candidate-start-0','plan')
 await frame().waitForFunction(()=>['route','pending'].includes(document.getElementById('plot').dataset.renderedKind))
 assert.equal(calls.find(x=>x.key==='resolve').data.startRef,'test-location')
 assert.equal(calls.filter(x=>x.key==='map/issue').length,1)
 await hit('back','back')
 assert.match(await by('origin').textContent(),/上次匹配/)
 await frame().waitForFunction(()=>document.getElementById('plot').dataset.count==='0')
 assert.equal(calls.filter(x=>x.key==='location/resolve').length,1)
})

for (const mapFirst of [true,false]) test('手机设置编辑页定位居中：'+(mapFirst?'已开图时定位':'确认后再开图'),async t=>{
 const {open,by,hit,page,idle,frame,calls}=await centerPhone(t)
 await open('/experience/index.html#batch-memory')
 async function confirmed(id){
  await by(id).click()
  await page.locator('#yes').click()
  await idle()
 }
 if(mapFirst)await confirmed('map')
 await confirmed('locate')
 await by('use-location').waitFor()
 assert.equal(calls.filter(x=>x.key==='location/resolve').length,0)
 await hit('use-location')
 if(!mapFirst){
  assert.equal(calls.some(x=>x.key.startsWith('map/')),false)
  await confirmed('map')
 }
 const f=frame()
 await f.waitForFunction(()=>!!window.testView)
 assert.equal(calls.find(x=>x.key==='location/resolve').data.displayStart,true)
 await f.waitForFunction(()=>testView.marker&&testView.center)
 const point=[converted.lng,converted.lat]
 assert.deepEqual(await f.evaluate(()=>testView.center),point)
 assert.deepEqual(await f.evaluate(()=>testView.marker),point)
 assert.equal(await f.evaluate(()=>testView.moves),1)
 assert.ok(await f.evaluate(()=>!window.prematurePoint&&!window.unexpectedFields))
 assert.ok(await page.evaluate(()=>!/test-location|116\.39|116\.41|startRef/.test(
   JSON.stringify([localStorage,sessionStorage,location.href,history.state]))))
 await hit('manual')
 await f.waitForFunction(()=>!testView.marker)
 for(const k of ['location/reserve','location/resolve','map/issue','map/redeem'])
  assert.equal(calls.filter(x=>x.key===k).length,1)
})

test('手机设置编辑页定位居中：有效期内开图但首帧过晚，不传过期位置',async t=>{
 const ui=await centerPhone(t)
 const {open,by,page,hit,idle,frame,calls}=ui
 ui.slowSdk=true
 await open('/experience/index.html#batch-memory')
 await by('locate').click()
 await page.locator('#yes').click()
 await idle()
 await by('use-location').waitFor()
 assert.match(await page.locator('#origin').innerText(),/地图.*起点/)
 ui.locationMs=800
 await hit('use-location')
 await by('map').click()
 await page.locator('#yes').click()
 await page.frameLocator('iframe').locator('#plot').waitFor()
 await frame().waitForFunction(()=>!!window.testView)
 await page.waitForTimeout(830)
 await frame().evaluate(()=>window.drawFirst())
 await idle()
 assert.equal(calls.filter(x=>x.key==='location/resolve').length,1)
 assert.ok(await frame().evaluate(()=>!testView.marker&&!window.prematurePoint&&testView.moves===0))
})

test('定位成功时沿用未开始规划的手机底图，不重复签发，切后台仍收起',async t=>{
 const {open,hit,by,page,calls,background}=await phone(t)
 const context=page.context()
 await context.grantPermissions(['geolocation'],{origin:base})
 await context.setGeolocation({longitude:116.39,latitude:39.935,accuracy:20})
 await open()
 await hit('handset-map','allow-map','locate','proceed','proceed','proceed')
 assert.match(await by('origin').textContent(),/本次位置/)
 assert.equal(calls.filter(x=>x.key==='new').length,1)
 assert.equal(calls.filter(x=>x.key==='map/issue').length,1)
 assert.equal(calls.find(x=>x.key==='map/issue').data.bid,calls.find(x=>x.key==='location/resolve').data.bid)
 assert.equal(await page.locator('iframe').count(),1)
 await background()
 assert.equal(await page.locator('iframe').count(),0)
 assert.equal(calls.filter(x=>x.key==='map/issue').length,1)
})

test('取消定位转换再切换规划方式，返回时不提交默认地点或旧定位',async t=>{
 const {open,hit,by,page,calls}=await phone(t)
 const context=page.context()
 await context.grantPermissions(['geolocation'],{origin:base})
 await context.setGeolocation({longitude:116.39,latitude:39.935,accuracy:60})
 await open()
 await hit('locate','proceed','proceed')
 assert.match(await page.locator('#layer').innerText(),/误差可能覆盖相邻街区/)
 await hit('dismiss','itinerary','proceed','quick')
 assert.match(await by('origin').textContent(),/重新选择起点/)
 await hit('resolve','departure-confirm')
 assert.equal(calls.some(x=>['location/resolve','resolve','turn'].includes(x.key)),false)
 assert.match(await page.locator('#layer').innerText(),/选择起点/)
})

test('定位转换后的短期引用到期，明确更换手动起点后保留时长',async t=>{
 const mobile=await phone(t)
 const {open,hit,by,page,calls}=mobile
 await page.context().grantPermissions(['geolocation'],{origin:base})
 await page.context().setGeolocation({longitude:116.39,latitude:39.935,accuracy:20})
 await open()
 await hit('minutes-90','locate','proceed','proceed')
 mobile.locationMs=450
 await hit('proceed')
 assert.match(await by('origin').textContent(),/本次位置/)
 await page.waitForTimeout(520)
 assert.doesNotMatch(await by('origin').textContent(),/本次位置/)
 await hit('origin','example-origin-2','origin-apply','resolve','departure-confirm')
 const draft=calls.find(x=>x.key==='resolve').data
 assert.equal(draft.startRef,undefined)
 assert.equal(draft.draft.start,'安定门地铁站')
 assert.equal(draft.draft.minutes,90)
})

test('智能整理超时保留原话，显示进度与超时原因，不自动重发',async t=>{
 const {page,by,hit,open,calls,delay}=await phone(t)
 await open()
 await hit('itinerary')
 await by('intent').fill('计划去银锭桥再去烟袋斜街')
 delay.turn=1100
 await page.evaluate(()=>{
   const timeout=AbortSignal.timeout.bind(AbortSignal)
   AbortSignal.timeout=ms=>timeout(Math.min(ms,650))
 })
 await hit('agree')
 await by('turn').click()
 await page.locator('#progress').waitFor()
 assert.match(await page.locator('#progress').textContent(),/整理/)
 await by('sync').waitFor()
 assert.match(await page.locator('#main').innerText(),/超时/)
 await hit('sync')
 if(await by('restart').isVisible())await hit('restart','proceed')
 if(await by('reword').isVisible())await hit('reword')
 assert.equal(await by('intent').inputValue(),'计划去银锭桥再去烟袋斜街')
 assert.equal(await by('agree').isChecked(),false)
 assert.equal(calls.filter(x=>x.key==='turn').length,1)
})

test('服务重启清除路线后仍能按已有进度提前结束并评价',async t=>{
 const {state,open,by,hit}=await phone(t)
 state.journey={tripId:'offline-trip',mode:'quick',state:'WALKING',station:2,stopCount:2,startedAt:Date.now()-65000,
    version:4,route:null,expiresAt:Date.now()+600000,simulated:false}
 await open()
 await hit('continue')
 await by('early').click()
 await hit('yes')
 await by('stars-5').waitFor()
 assert.equal(await by('arrive').count(),0)
})

test('活动行程从后台恢复时发现路线已被清除，旧站点不能继续确认',async t=>{
 const {state,open,by,background}=await phone(t)
 const draft={...draftFor('quick'),...nextDeparture(),start:'什刹海地铁站'}
 state.journey={tripId:'offline-trip',mode:'quick',state:'WALKING',station:2,stopCount:2,startedAt:Date.now()-65000,
    version:4,route:route('A',draft,true),expiresAt:Date.now()+600000,simulated:false}
 await open('/experience/index.html#batch-walk')
 await by('arrive').waitFor()
 state.journey.route=null
 await background()
 assert.equal(await by('arrive').count(),0)
 assert.equal(await by('early').isVisible(),true)
})

for(const mode of ['quick','diy','smart'])test('离线手机闭环 '+mode,async t=>{
 const {page,by,hit,idle,open,calls,drop}=await phone(t,mode==='diy'?320:390)
 const start=performance.now()
 await open()
 const home=performance.now()
 await hit('diy-session')
 if(mode==='smart'){
  await hit('itinerary')
  await by('intent').fill('先去银锭桥，再去烟袋斜街')
  await hit('agree','turn','edit-0')
  await by('stay-0').fill('15')
  await hit('apply-stop','edit-time')
  await by('durationMinutes').fill('90')
  await hit('apply-time','resolve')
  const draft=calls.find(x=>x.key==='resolve').data.draft
  assert.equal(draft.activities[0].stay,15)
  assert.equal(draft.durationMinutes,90)
  assert.equal(calls.filter(x=>x.key==='turn').length,1)
 }else{
  if(mode==='diy'){
   await hit('diy','interest-street','diy-next','weight-street-5','diy-next','diy-pace-normal','diy-next','diy-novelty-balanced')
   await by('diy-title').fill('走街串巷')
   await hit('diy-next')
   await by('diy-profile-0').waitFor()
  }else await hit('theme-history')
  await hit('minutes-90','resolve','departure-confirm')
  const resolved=calls.find(x=>x.key==='resolve').data
  assert.equal(!!resolved.preference,mode==='diy')
  assert.equal(resolved.draft.minutes,90)
 }
 await hit('candidate-start-0','plan','route-1')
 assert.equal(await by('route-1').getAttribute('aria-pressed'),'true')
 await hit('confirm','proceed','confirm','confirm-save')
 assert.equal(calls.find(x=>x.key==='select').data.routeId,'B')
 const confirm=performance.now()
 await hit('continue')
 await by('begin').waitFor()
 await hit('begin')
 await by('arrive').waitFor()
 assert.equal(await by('trip-clock').isVisible(),true)
 assert.equal(await by('progress-count').textContent(),'0 / 2 站')
 if(mode==='quick'){
  await page.waitForFunction(()=>document.querySelector('[data-testid="elapsed-time"]').textContent!=='0 秒')
  drop.add('walk/arrive')
 }
 await hit('arrive')
 await by('next').waitFor()
 await page.reload()
 await by('next').waitFor()
 assert.equal(await by('progress-count').textContent(),'1 / 2 站')
 await hit('next','arrive','finish','end-reviewed')
 await by('stars-5').waitFor()
 assert.equal(await by('progress-count').textContent(),'2 / 2 站')
 assert.equal(calls.filter(x=>x.key==='walk/arrive').length,2)
 const elapsed=await by('elapsed-time').textContent()
 await hit('stars-5')
 await idle()
 assert.match(await by('stars-status').textContent(),/已保存/)
 await hit('my-trips','trip-detail-0')
 assert.ok((await page.locator('#work').innerText()).includes('实际用时 '+elapsed))
 assert.match(await page.locator('#work').innerText(),/已评价/)
 t.diagnostic('离线浏览器耗时 ms '+JSON.stringify({home:Math.round(home-start),throughConfirm:Math.round(confirm-start),total:Math.round(performance.now()-start)}))
})
