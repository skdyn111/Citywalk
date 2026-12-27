import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {randomUUID} from 'node:crypto'
import {mountLiveMap} from '../app/live/frame-client.mjs'
import {createMapBridge} from '../mobile/map-bridge.mjs'

const source=path=>readFileSync(new URL(path,import.meta.url),'utf8')
const child=source('../mobile/map-child.mjs').replace(/^import .*$/m,'')
const client=source('../app/experience/walk-map.mjs')
  .replace('export function walkMap','function walkMap')
  .replace("import('/live/frame-client.mjs')",'Promise.resolve({mountLiveMap:globalThis.mountLiveMap})')
const origin='https://walk.example.org',mapOrigin='https://map.example.org'
const turn=()=>new Promise(resolve=>setImmediate(resolve))

// Run both sides of the actual message handshake. No socket or vendor script.
async function setup(t,skew,{grant=120000,armOffset=0,legacy=false}={}){
  t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()})
  const clock=()=>Date.now()+skew
  const calls=[],messages=[]
  let until,frame
  const bus=new EventTarget(),childBus=new EventTarget()
  const emit=(bus,source,origin,data)=>bus.dispatchEvent(Object.assign(new Event('message'),{source,origin,data}))
  const parent={postMessage:data=>{messages.push(data);emit(bus,frame.contentWindow,mapOrigin,data)}}
  const label={textContent:'map',querySelector(){},getBoundingClientRect:()=>({width:10,height:10,left:0,top:0,right:10,bottom:10})}
  const plot={...label,clientWidth:320,clientHeight:480,dataset:{},querySelector:()=>label}
  const doc=Object.assign(new EventTarget(),{
    getElementById:()=>plot,querySelector:()=>({content:origin}),hidden:false,
    createElement:()=>frame={dataset:{},setAttribute(){},remove(){},contentWindow:{
      postMessage:data=>emit(childBus,parent,origin,data)
    }}
  })
  const globals={window:bus,location:{origin},document:doc}
  Object.assign(globalThis,globals)
  t.after(()=>{for(const k of Object.keys(globals))delete globalThis[k]})
  const timers={Date,setTimeout,clearTimeout}
  function launch(){
    runInNewContext(child,{...timers,document:doc,window:{},parent,top:parent,location:{origin:mapOrigin,protocol:'https:'},
      isSecureContext:true,AbortController,AbortSignal,performance,history:{replaceState(){}},
      addEventListener:childBus.addEventListener.bind(childBus),removeEventListener:childBus.removeEventListener.bind(childBus),
      ResizeObserver:class {observe(){} disconnect(){}},loadMapSdk:async()=>({}),createMap:()=>({destroy(){},focus(){},renderRoute(){}}),
      async fetch(url){
        const action=url.split('/').pop()
        calls.push(action)
        if(action==='bind')return Response.json({id:'a'.repeat(36)})
        if(action==='arm')return Response.json({expires:until+armOffset})
        if(action==='status')return new Response(null,{status:204,headers:{
          'X-CW-Map-Until':String(until),...(!legacy&&{'X-CW-Map-Remaining':String(until-clock())})
        }})
        throw Error('unexpected')
      }
    })
  }
  const slot={classList:{remove(){}},replaceChildren:f=>{if(f)launch()},scrollIntoView(){}}
  const state={capabilities:{walkMap:true,mapPreview:true,until:clock()+600000},ref:{expires:clock()+600000}}
  const walkMap=runInNewContext(client+'\nwalkMap',{...timers,document:doc,AbortController,mountLiveMap})
  const map=walkMap({slot,ask:async()=>true,notify(){},changed(){},async call(action){
    calls.push(action)
    if(action==='map/issue')return {ticket:'mock'}
    if(action==='map/redeem'||action==='map/renew'){
      until=clock()+grant
      const time={expiresAtMs:until,...(!legacy&&{remainingMs:grant})}
      // Time spent receiving the result is part of the lease.
      await Promise.resolve()
      t.mock.timers.tick(200)
      return action==='map/renew'?time:{mapConfig:{...time,preview:true,origin:mapOrigin,available:true,bootstrap:'mock'}}
    }
  }})
  map.attach(null,()=>state,{kind:'home'})
  const opened=map.open().then(()=>true,()=>false)
  await turn()
  return {opened:await opened,calls,messages,map,state}
}

for(const skew of [5500,-180000])test('地图按服务端剩余时间绑定、续期和到期，服务器偏差 '+skew+'ms',async t=>{
  const {opened,calls,messages,map,state}=await setup(t,skew)
  assert.ok(calls.includes('bind'),'redeem 成功后必须发起 bind')
  assert.equal(opened,true)
  assert.ok(messages.includes('cw-map-loaded'))
  for(let i=0;i<19;i++){t.mock.timers.tick(5000);await turn()}
  assert.equal(calls.filter(x=>x==='map/renew').length,1)
  state.capabilities.walkMap=false
  map.attach(null,()=>state,{kind:'home'})
  t.mock.timers.tick(5000)
  await turn()
  assert.ok(map.active())
  assert.ok(!messages.includes('cw-map-stopped'))
  t.mock.timers.tick(114799)
  assert.ok(map.active())
  t.mock.timers.tick(1)
  assert.equal(map.active(),false)
})
test('旧版无相对时间仍按绝对时限绑定',async t=>{
  assert.ok((await setup(t,0,{legacy:true})).opened)
})
test('超过 120 秒的相对租约不可绑定',async t=>{
  const {calls,opened}=await setup(t,-5500,{grant:120001})
  assert.equal(opened,false)
  assert.ok(!calls.includes('bind'))
})
test('已消耗完的短租约不可绑定',async t=>{
  const {calls,opened}=await setup(t,5500,{grant:200})
  assert.equal(opened,false)
  assert.ok(!calls.includes('bind'))
})
test('arm 仍须与服务器原始绝对到期时间一致',async t=>{
  const {opened,calls}=await setup(t,5500,{armOffset:1})
  assert.ok(calls.includes('arm'))
  assert.equal(opened,false)
  assert.ok(!calls.includes('status'))
})

test('隔离地图服务只下发剩余时长和原有公开字段，绑定与续期后仍以服务端截止时间为准',async t=>{
  let now=Date.now()
  const bid=randomUUID(),ctx={sid:'test',uid:'test',audience:'live',expiresAt:now+600000}
  const product={
    capabilities:{mode:'live',map:true,enabled:true,mapPreview:true,walkMap:true,until:ctx.expiresAt},
    mapScope:()=>({state:'DRAFT',revision:1,bid,expires:ctx.expiresAt}),
    proxy:async()=>({type:'application/json',bytes:'{}'})
  }
  const bridge=createMapBridge({origin,mapOrigin,product,clock:()=>now})
  t.after(bridge.close)
  const redeem=()=>{
    const out={ok:true,mapConfig:{available:true,origin:mapOrigin,continuous:true,jsKey:'mock-only',
      serviceHost:'/product/map/'+bid+'/'+randomUUID()+'/_AMapService',expiresAtMs:now+120000}}
    bridge.after(ctx,'map/redeem',out)
    return out.mapConfig
  }
  const base={host:new URL(mapOrigin).host,origin:mapOrigin,'x-forwarded-proto':'https',
    'sec-fetch-site':'same-origin',referer:mapOrigin+'/embed/'}
  const request=async(url,headers={},method='POST')=>{
    const res={headers:{},setHeader(k,v){this.headers[k]=v},writeHead(s){this.status=s},end(v){this.body=v},once(){}}
    await bridge.handle({method,url,socket:{remoteAddress:'127.0.0.1'},headersDistinct:{},headers:{...base,...headers}},res)
    return res
  }
  const bind=c=>request('/product/map/bind',{'x-map-ticket':c.bootstrap})
  const expired=redeem()
  now+=15000
  assert.equal((await bind(expired)).status,403)
  const c=redeem()
  assert.deepEqual(Object.keys(c).sort(),['available','bootstrap','expiresAtMs','origin','preview','remainingMs'])
  assert.equal(c.remainingMs,120000)
  const response=await bind(c)
  assert.equal(response.status,200)
  assert.equal((await bind(c)).status,403)
  const headers={referer:base.referer+JSON.parse(response.body).id,cookie:response.headers['Set-Cookie'].split(';')[0]}
  const arm=await request('/product/map/arm',headers)
  assert.equal(JSON.parse(arm.body).expires,c.expiresAtMs)
  assert.equal((await request('/_AMapService/v3/log/init',headers,'GET')).status,200)
  now+=95000
  const renew={expiresAtMs:now+120000}
  bridge.after(ctx,'map/renew',renew)
  assert.equal(renew.remainingMs,120000)
  now+=4500
  const status=await request('/product/map/status',headers)
  assert.equal(status.status,204)
  assert.equal(status.headers['X-CW-Map-Until'],String(renew.expiresAtMs))
  assert.equal(status.headers['X-CW-Map-Remaining'],'115500')
  now=renew.expiresAtMs
  assert.equal((await request('/product/map/status',headers)).status,403)
  assert.throws(()=>bridge.after(ctx,'map/renew',{expiresAtMs:now+120000}),{code:'MAP_GATE'})
})
