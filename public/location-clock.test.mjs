import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {Hub} from '../app/hub.mjs'
import {productLocation} from '../app/server.mjs'
import {Store} from '../app/db/store.mjs'
import {createBrowserLocator} from '../app/geo/browser-adapter.mjs'
import {createAmapConverter} from '../app/geo/amap-convert.mjs'

// Run the phone's consent callbacks, actual sample checks, Hub and in-memory
// ledger without a browser, sockets or provider credentials.
const main=readFileSync(new URL('../app/r1/main.mjs',import.meta.url),'utf8')
const handler=main.slice(main.indexOf('function locationOptions('),main.indexOf('async function takeLocation('))
  .replace("import('/geo/browser-adapter.mjs')",'Promise.resolve(adapter)')
const history=readFileSync(new URL('../app/experience/index.mjs',import.meta.url),'utf8')
const historyHandler=history.slice(history.indexOf('function cancelFix('),history.indexOf('function scheduleFix('))+
  history.slice(history.indexOf('function canDisplayStart('),history.indexOf('async function restartForChange('))
    .replace("import('/geo/browser-adapter.mjs')",'Promise.resolve(browserAdapter)')

async function phone(t,skew,{legacy=false,receiptDelay=200,fromHistory=false}={}){
  t.mock.timers.enable({apis:['Date'],now:Date.UTC(2026,0,1)})
  const clock=()=>Date.now()-skew,tick=ms=>t.mock.timers.tick(ms)
  const db=new Store(':memory:',{clock}),ctx=db.createSession('live'),hub=new Hub(db,{clock})
  t.after(()=>{hub.close();db.close()})
  hub.gateway={
    real:true,h5:true,capability:()=>({mode:'live',enabled:true,continuous:true,map:true,mapPreview:true,location:true,until:ctx.expiresAt}),permit:()=>true,
    providers:authorize=>({provider:{stop(){}},convert:createAmapConverter({now:clock,authorize,
      send:async()=>({status:'1',infocode:'10000',locations:'116.391,39.941'})})})
  }
  const app={capabilities:hub.capabilities},calls=[]
  const api={app,async ensure(mode){app.ref=(await hub.run(ctx,'new',{mode,op:randomUUID()})).ref},
    async business(key,data){
      const {bid,mode,revision}=app.ref
      const payload=JSON.parse(JSON.stringify({...data,bid,mode,revision,op:randomUUID()}))
      calls.push({key,payload})
      let result
      try{result=key==='location/resolve'?await productLocation(hub,ctx,payload):await hub.run(ctx,key,payload)}
      catch(e){e.code=e.code.toUpperCase();throw e}
      app.ref=result.ref
      if(legacy)delete result.serverNowMs
      tick(receiptDelay)
      return result
    }}
  const host=Object.assign(new EventTarget(),{location:{protocol:'https:'},isSecureContext:true,
    document:Object.assign(new EventTarget(),{visibilityState:'visible'}),
    navigator:{userActivation:{isActive:true},geolocation:{getCurrentPosition(ok){
      ok({timestamp:Date.now(),coords:{longitude:116.39,latitude:39.94,accuracy:20}})
    }}}})
  host.top=host
  if(fromHistory){
    const env={Date,window:host,navigator:host.navigator,AbortController,clearTimeout,
      browserAdapter:{createBrowserLocator},app,ownHandset:false,flow:{},stage:'edit',controller:null,
      locationUsed:false,locationFix:null,bound:null,locator:null,fixTimer:null,
      demo:()=>false,ask:async()=>true,$:()=>({}),node:()=>({}),origin(){},edit(){},
      scheduleFix:until=>{env.scheduled=until},
      async post(key,data){if(!app.ref)await api.ensure('quick');return api.business(key,data)}}
    const editor=runInNewContext(historyHandler+'\n;({locate,useLocation})',env)
    return {env,calls,tick,clock,...editor,usage:()=>db.usage(ctx,app.ref.bid).business.used}
  }
  let next
  const env={Date,AbortSignal,window:host,live:true,handset:true,api,adapter:{createBrowserLocator},
    remembered:null,isMapDraft:()=>false,locationDrafts:new WeakSet(),notice(text){env.success=text},
    action:fn=>fn,d:{mode:'quick',start:'什刹海地铁站'},flow:{},page:'home',quick:()=>true,fix:null,
    menu(title,body,label,fn){next=fn},go(stage){env.page=stage},origin(value,error){env.notice=error?.message}}
  runInNewContext(handler+'\nlocationOptions()',env)
  await next()
  return {env,calls,tick,clock,click:()=>next(),usage:()=>db.usage(ctx,app.ref.bid).business.used}
}

for(const [skew,wait] of [[5500,1000],[-5500,55000]])test('手机时钟偏差 '+skew+'ms 时新鲜样本通过两次校验并只转换一次',async t=>{
  const {env,tick,clock,click,calls,usage}=await phone(t,skew)
  const sampleTime=clock()
  await click()
  tick(wait)
  await click()
  assert.ok(env.fix?.startRef)
  assert.equal(calls[1].payload.displayStart,true)
  assert.equal('lng' in env.fix||'lat' in env.fix,false)
  assert.deepEqual(env.fix.mapPoint,{lng:116.391,lat:39.941})
  assert.match(env.success,/定位成功/)
  assert.equal(calls[1].payload.location.capturedAtMs,sampleTime-200)
  assert.equal(env.fix.expiresAtMs-Date.now(),119800)
  assert.equal(usage().location,1)
  assert.equal(usage().coord_convert,1)
})

test('慢钟不能延长短票，超时后不发送位置',async t=>{
  const {env,tick,click,calls,usage}=await phone(t,-5500)
  tick(119801)
  await click()
  assert.match(env.notice||'',/过期/)
  assert.equal(calls.length,1)
  assert.equal(usage().coord_convert,0)
})

test('边缘延迟令采样到达时已过期，服务端拒绝并提示重新定位，不消耗转换',async t=>{
  const {env,tick,click,usage}=await phone(t,5500)
  await click()
  tick(59900)
  await click()
  assert.match(env.notice||'',/过期/)
  assert.equal(env.fix,null)
  assert.equal(usage().coord_convert,0)
})

test('旧回执缺少服务端时间时仍使用原采样时间和绝对期限',async t=>{
  const {env,click,calls}=await phone(t,0,{legacy:true})
  const capturedAt=Date.now()
  await click()
  await click()
  assert.equal(calls[1].payload.location.capturedAtMs,capturedAt)
  assert.equal(env.fix.expiresAtMs,capturedAt+120000)
})

for(const [skew,wait,legacy] of [[5500,1000,false],[-5500,55000,false],[0,1000,true]]){
  test('从历史记录重新规划，手机偏差 '+skew+'ms，单次位置按原期限转换'+(legacy?'（旧回执）':''),async t=>{
    const {env,tick,clock,locate,useLocation,calls,usage}=await phone(t,skew,{legacy,fromHistory:true})
    await locate()
    const sample=clock()
    assert.equal(env.scheduled-Date.now(),60000)
    tick(wait)
    await useLocation()
    assert.ok(env.bound?.startRef)
    assert.equal('displayStart' in calls[1].payload,false)
    assert.equal('lng' in env.bound||'lat' in env.bound||'mapPoint' in env.bound,false)
    assert.equal(calls[1].payload.location.capturedAtMs,sample-(legacy?0:200))
    assert.equal(env.bound.expiresAtMs-Date.now(),119800)
    assert.equal(env.scheduled,env.bound.expiresAtMs)
    assert.equal(usage().location,1)
    assert.equal(usage().coord_convert,1)
  })
}

test('历史编辑器的确认弹窗停留超时，不再发出失效样本',async t=>{
  const {tick,locate,useLocation,calls,usage}=await phone(t,-5500,{fromHistory:true})
  await locate()
  tick(60000)
  await assert.rejects(useLocation(),/过期/)
  assert.equal(calls.length,1)
  assert.equal(usage().coord_convert,0)
})

test('历史编辑器收到已过期的预留票，即使手机慢也不能发起采样',async t=>{
  const {locate,calls,usage}=await phone(t,-5500,{fromHistory:true,receiptDelay:120100})
  await assert.rejects(locate(),/过期/)
  assert.equal(calls.length,1)
  assert.equal(usage().coord_convert,0)
})

test('手机设置页确认才申请临时显示点，地图许可撤销时仅保留脱敏起点凭据',async t=>{
  const {env,calls,locate,useLocation,usage}=await phone(t,0,{fromHistory:true})
  env.ownHandset=true
  await locate()
  assert.equal(env.locationFix.display,true)
  env.app.capabilities={...env.app.capabilities,map:false}
  await useLocation()
  assert.equal('displayStart' in calls[1].payload,false)
  assert.equal('mapPoint' in env.bound,false)
  assert.ok(env.bound.startRef)
  assert.equal(usage().coord_convert,1)
})

test('公网手机编辑页确认后只转换一次，沿用单次起点期限',async t=>{
  const {env,calls,locate,useLocation,usage}=await phone(t,5500,{fromHistory:true})
  env.ownHandset=true
  await locate()
  assert.equal(usage().coord_convert??0,0)
  await useLocation()
  assert.equal(calls[1].payload.displayStart,true)
  assert.equal('lng' in env.bound||'lat' in env.bound,false)
  assert.deepEqual(env.bound.mapPoint,{lng:116.391,lat:39.941})
  assert.equal(env.bound.expiresAtMs-Date.now(),119800)
  assert.equal(usage().coord_convert,1)
})

test('仅明确确认并申请显示的公网手机请求可收到 GCJ-02 显示点，保留普通位置回包脱敏',async()=>{
  let calls=0
  const capabilities={mode:'live',enabled:true,continuous:true,location:true,map:true,mapPreview:true}
  const receipt={startRef:'sample',lng:116.391,lat:39.941,crs:'GCJ-02',simulated:false,accuracyM:30,
    expiresAtMs:1000,serverNowMs:900}
  const resolve=(request={},caps={},point={})=>productLocation({
    capabilities:{...capabilities,...caps},
    run:(_,key,payload)=>{
      assert.equal(key,'location/resolve')
      assert.equal('displayStart' in payload,false)
      calls++
      return {...receipt,...point}
    }
  },null,{consent:true,reviewed:true,displayStart:true,...request})
  await assert.rejects(resolve({displayStart:'true'}),{code:'INPUT'})
  assert.equal(calls,0)
  for(const args of [[{consent:false}],[{reviewed:false}],[{},{map:false}],[{},{continuous:false}],
    [{},{mapPreview:false}],[{},{enabled:false}],[{}, {},{crs:'WGS-84'}],[{},{},{simulated:true}],
    [{},{},{accuracyM:201}],[{},{},{lng:0}],[{},{},{expiresAtMs:900}]]){
    const result=await resolve(...args)
    assert.equal('lng' in result||'lat' in result||'mapPoint' in result,false)
  }
})
