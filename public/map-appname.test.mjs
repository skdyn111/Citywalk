import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID as id} from 'node:crypto'
import {createLiveMapGate} from '../app/live/map.mjs'

const origin='https://map.example.org'
const encode=encodeURIComponent
function fixture(mobile=true,reply){
  const sent=[],charges=[]
  const scope={userId:id(),sessionId:id(),bid:id(),revision:id()}
  const credentials={amapJsKey:id(),amapSecurityCode:id()}
  const referer=origin+'/embed/'+id()
  const gate=createLiveMapGate({
    credentials,mapOrigin:origin,isolatedMap:mobile,
    policy:{origin,enabled:true,audience:'h5',mapDelivery:'amap-js-v2',directGuardVerified:!mobile,
      expiresAt:Date.now()+600000,licenseVerified:true,hardStopVerified:true,allowed:['map']},
    reserve:({kind})=>{charges.push(kind);return id()},settle:()=>true,
    mapTransport:async(url,opts)=>{
      sent.push({url,headers:opts.headers})
      if(reply)return new Response(reply,{headers:{'content-type':'application/octet-stream'}})
      return new Response('AMap.init({"status":"1","infocode":"10000","info":"OK"});',
        {headers:{'content-type':'application/javascript'}})
    }
  })
  const {ticket}=gate.issue(scope,id())
  const {mapConfig}=gate.redeem(scope,ticket,id())
  function proxy(appname,extra=[],path='/v3/log/init'){
    const params=new URLSearchParams({key:credentials.amapJsKey})
    if(path==='/v3/log/init')params.set('callback','AMap.init')
    if(appname!==undefined)params.set('appname',appname)
    for(const [key,value] of extra)params.append(key,value)
    return gate.proxy(scope,{method:'GET',url:mapConfig.serviceHost+path+'?'+params,
      headers:{host:new URL(origin).host,referer,'sec-fetch-site':'same-origin'}},id())
  }
  return {proxy,referer,sent,charges}
}

for(const depth of [0,1,2])test('手机 SDK init 仅向上游传地图根地址，appname 额外编码 '+depth+' 次',async()=>{
  const {proxy,referer,sent,charges}=fixture()
  let name=referer
  for(let i=0;i<depth;i++)name=encode(name)
  const result=await proxy(name,[['product','JSAPI2'],['csid',id()]])
  assert.equal(result.type,'application/javascript')
  assert.deepEqual(charges,['map_init','map_direct','map_proxy'])
  assert.equal(sent.length,1)
  const [{url,headers}]=sent
  assert.deepEqual(url.searchParams.getAll('appname'),[origin+'/'])
  assert.equal(url.searchParams.get('product'),'JSAPI2')
  assert.equal(headers.Referer,origin+'/')
  assert.ok(!JSON.stringify(sent).includes(referer.split('/').pop()))
})

test('拒绝其他页面、过度编码、重复键与其他参数夹带，校验失败不计次也不发送',async()=>{
  const {proxy,referer,sent,charges}=fixture()
  for(const value of [origin+'/embed/'+id(),encode(origin+'/embed/'+id()),'https://other.example.org/',
    referer+'?secret=1',referer+'#part',encode(encode(encode(referer))),'%ZZ','x&y']){
    await assert.rejects(proxy(value),{code:'LIVE_DISABLED'})
  }
  for(const entry of [['appname',referer],['appname','other'],['product',encode(referer)],
    ['key','other'],['callback','other'],['unknown','x']]){
    await assert.rejects(proxy(encode(referer),[entry]),{code:'LIVE_DISABLED'})
  }
  assert.deepEqual(charges,['map_init','map_direct'])
  assert.equal(sent.length,0)
})

test('未带 appname 及普通名称沿用已有校验',async()=>{
  for(const name of [undefined,'Citywalk 漫步']){
    const {proxy,sent}=fixture()
    await proxy(name)
    assert.equal(sent[0].url.searchParams.get('appname'),name??null)
  }
})
test('不扩大其他地图资源或非手机链路的编码许可',async()=>{
  const {proxy,referer,sent}=fixture()
  await proxy(undefined)
  for(const path of ['/v4/map/styles','/v4/map/litetile'])
    await assert.rejects(proxy(encode(referer),[],path),{code:'LIVE_DISABLED'})
  assert.equal(sent.length,1)
  const other=fixture(false)
  await assert.rejects(other.proxy(encode(other.referer)),{code:'LIVE_DISABLED'})
  assert.equal(other.sent.length,0)
})
test('高德 JS 2.0 二进制类型的成功初始化仅经 JSON 解析后重建回调',async()=>{
  const data={status:'1',info:'OK',infocode:'10000',version:'2.0'}
  const {proxy,referer}=fixture(true,'AMap.init( '+JSON.stringify(data)+' );')
  const reply=await proxy(encode(encode(referer)))
  assert.equal(reply.type,'application/javascript')
  assert.equal(reply.bytes.toString(),'AMap.init('+JSON.stringify(data)+');')
})
test('二进制类型的错误、非 JSON、错误回调、额外脚本和无包装内容一律拒绝',async()=>{
  const ok='{"status":"1","info":"OK","infocode":"10000"}'
  for(const reply of ['other('+ok+')',ok,'AMap.init({})','AMap.init(notJson)',
    'AMap.init('+ok+');other()', 'AMap.init('+ok.replace('10000','10003')+')',
    'AMap.init('+ok.replace('OK','DENIED')+')','AMap.init('+ok.replace('"1"','"0"')+')',
    'AMap.init('+ok.replace('"10000"','[10000]')+')','AMap.init('+ok.replace('"1"','[1]')+')']){
    const {proxy,referer}=fixture(true,reply)
    await assert.rejects(proxy(referer),{code:'LIVE_REJECTED'})
  }
})
