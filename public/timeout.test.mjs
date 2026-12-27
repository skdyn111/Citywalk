import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {exchange} from '../app/live/transport.mjs'
import {mountLiveMap} from '../app/live/frame-client.mjs'
import {publicPolicy,readPublic,origin,mapOrigin} from './policy.mjs'

const hex=()=>randomBytes(32).toString('hex')
const credentials={amapWebKey:hex(),amapJsKey:hex(),amapSecurityCode:hex(),deepseekKey:'sk-'+hex(),meterKey:hex(),edge:hex()}
const policy=publicPolicy(readPublic(JSON.stringify({mode:'trial',origin,mapOrigin,credentials,
  licenseVerified:true,hardStopVerified:true,freeMapOnlyVerified:true})))

test('连续服务保留冷连接和排队时间，单次总时限或更短业务截止仍生效',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()})
  const signal=new AbortController().signal
  const spec={policy,credentials,transport:()=>new Promise(resolve=>setTimeout(()=>resolve(Response.json({ok:true})),14000))}
  const request=exchange(spec,'text',{},signal)
  t.mock.timers.tick(14000)
  assert.equal((await request).ok,true)
  const stall={...spec,transport:()=>new Promise(()=>{})}
  const timeout=exchange(stall,'walk',{},signal)
  t.mock.timers.tick(15000)
  await assert.rejects(timeout,{code:'LIVE_UNKNOWN'})
  const earlier=exchange(spec,'around',{},signal,Date.now()+1000)
  t.mock.timers.tick(1000)
  await assert.rejects(earlier,{code:'LIVE_UNKNOWN'})
})

test('手机底图允许完整 SDK 回调与首帧等待，不能跨过本次短租约',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()})
  const frame={dataset:{},setAttribute(){},remove(){this.removed=true},contentWindow:{postMessage(){}}}
  globalThis.window=new EventTarget()
  globalThis.document=Object.assign(new EventTarget(),{hidden:false,createElement:()=>frame})
  globalThis.location={origin}
  t.after(()=>{delete globalThis.window;delete globalThis.document;delete globalThis.location})
  const container={replaceChildren(){}}
  const mapConfig={available:true,origin:mapOrigin,bootstrap:'one-time',preview:true,expiresAtMs:Date.now()+120000}
  const message=data=>window.dispatchEvent(Object.assign(new Event('message'),{origin:mapOrigin,source:frame.contentWindow,data}))
  const ready=mountLiveMap({container,mapConfig,route:{kind:'home'}})
  message('cw-map-ready')
  t.mock.timers.tick(23000+14000)
  message('cw-map-loaded')
  const view=await ready
  assert.ok(view.show({kind:'home'}))
  t.mock.timers.tick(83000)
  assert.equal(view.show({kind:'home'}),false)
  assert.ok(frame.removed)
})
