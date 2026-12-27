// The clickable checks exercise the very same authorization, accounting and engine paths.
// Each run uses synthetic records in isolated, short-lived SQLite connections.
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {Store} from './db/store.mjs'
import {Hub} from './hub.mjs'
import {draftFor} from './planning/client.mjs'
import {locateOnce} from './geo/location.mjs'

export function example(mode){
  const draft={...draftFor(mode),start:'什刹海地铁站'}
  draft.date=new Date(Date.now()+32*3600000).toISOString().slice(0,10)
  if(mode==='itinerary'){
    draft.endMode='return'
    draft.activities=['银锭桥','烟袋斜街'].map((place,i)=>({id:'a'+(i+1),place,stay:10,visit:'outside',from:'',to:'',required:true}))
  }
  return draft
}
export function picks(groups){
  return Object.fromEntries(groups.map(g=>[g.key,g.options.find(x=>x.admitted!==false)?.id]))
}
export async function scenario(store,hub,mode='quick',fault=''){
  const ctx=store.createSession()
  const run=(action,data)=>hub.run(ctx,action,data)
  let {ref}=await run('new',{op:randomUUID(),mode,fault})
  const call=async(action,payload={})=>{
    const {bid,revision}=ref
    const result=await run(action,{mode,bid,revision,op:randomUUID(),...payload})
    if(result.ref)ref=result.ref
    return result
  }
  const plan=async(draft=example(mode),extra={})=>{
    const {groups}=await call('resolve',{draft,...extra})
    return call('plan',{choices:picks(groups)})
  }
  return {ctx,get ref(){return ref},run,call,plan,used:()=>store.usage(ctx,ref.bid).business.used}
}
const probes={
  async location(s,h){
    for(const outcome of ['deny','timeout','inaccurate','manual'])assert.equal((await locateOnce(outcome)).ok,false)
    const c=await scenario(s,h)
    const {location}=await locateOnce('coarse')
    await assert.rejects(c.call('location/resolve',{location}),e=>e.code==='review')
    assert.equal(c.used().coord_convert,0)
    const r=await c.call('location/resolve',{location,reviewed:true})
    assert.equal(r.crs,'GCJ-02')
    await c.plan({...example('quick'),start:''},{startRef:r.startRef})
    const {text,around,coord_convert,location:loc}=c.used()
    assert.deepEqual([text,around,coord_convert,loc],[0,1,1,1])
    return '拒绝、超时和低精度可回手输。定位起点消耗 1 次转换、0 次文本、1 次周边。'
  },
  async renewal(){
    let now=Date.now()
    const clock=()=>now,s=new Store(':memory:',{clock}),h=new Hub(s,{clock})
    try{
      const c=await scenario(s,h),sample=await locateOnce('allow'),location={...sample.location,capturedAtMs:now}
      const {startRef}=await c.call('location/resolve',{location})
      const bid=c.ref.bid
      now+=136000
      await assert.rejects(c.call('resolve',{draft:{...example('quick'),start:''},startRef}),e=>e.code==='START_REF')
      await c.call('location/renew',{consent:true})
      assert.notEqual(c.ref.bid,bid)
      assert.equal(c.used().location,0)
      const next=await c.call('location/resolve',{location:{...location,capturedAtMs:now}})
      assert.notEqual(next.startRef,startRef)
      assert.equal(s.usage(c.ctx).session.used.coord_convert,2)
      assert.equal(c.used().coord_convert,1)
      return '136 秒后旧引用被拒绝。明确换单后再次转换成功，当前单 1 次，会话累计 2 次。'
    }finally{h.close();s.close()}
  },
  async execution(s,h){
    const c=await scenario(s,h),{routes}=await c.plan()
    const {confirmId}=await c.call('select',{routeId:routes[0].id,confirmActivities:true})
    let {journey:j}=await c.call('confirm',{confirmId,save:true})
    const {tripId}=j
    const rating={tripId,revision:0,stars:5,paceFeel:'fast'}
    assert.equal(j.state,'CONFIRMED')
    await assert.rejects(c.run('route-feedback',rating))
    const step=async name=>j=(await c.run('walk/'+name,{tripId,version:j.version,op:randomUUID(),station:j.station})).journey
    await step('start')
    for(let i=1;i<=j.stopCount;i++){
      assert.equal(j.station,i);assert.equal(j.canNavigate,false)
      await step('arrive')
      await step(i===j.stopCount?'finish':'next')
    }
    assert.equal(j.state,'FINISHED');assert.equal(j.route,null)
    await c.run('route-feedback',rating)
    await c.run('route-feedback',{tripId,revision:1,withdraw:true})
    return '确认后手动开始，逐站到达 '+j.stopCount+' 站。结束前禁止评价，结束后可保存及撤回。'
  },
  async map(s,h){
    const c=await scenario(s,h)
    const {ticket}=await c.call('map/issue')
    const {proof}=await c.call('map/redeem',{ticket})
    await assert.rejects(c.call('map/redeem',{ticket}),e=>e.code==='MAP_TICKET')
    for(const resource of ['sdk','init','tile'])await c.call('map/resource',{proof,resource})
    await c.call('map/revoke')
    await assert.rejects(c.call('map/resource',{proof,resource:'tile'}),e=>e.code==='MAP_PROOF')
    const u=c.used()
    assert.deepEqual([u.map_init,u.map_direct,u.map_proxy],[1,2,1])
    return '一次性票据防重放。初始化 1 次、模拟直连 2 次、代理 1 次。停用后旧凭据被拒绝。'
  },
  async session(s,h){
    const a=await scenario(s,h),b=await scenario(s,h)
    const {mode,bid,revision}=a.ref
    const req={mode,bid,revision,op:randomUUID(),draft:example(mode)}
    await assert.rejects(b.run('resolve',req))
    assert.deepEqual([a.used().text,b.used().text],[0,0])
    await a.run('resolve',req)
    await assert.rejects(a.run('resolve',req))
    assert.deepEqual([a.used().text,b.used().text],[1,0])
    await a.run('logout')
    assert.throws(()=>s.auth(a.ctx.token))
    assert.equal((await b.run('state')).ref.bid,b.ref.bid)
    return '两个独立使用者互不可读写。重复操作没有再扣次，单方退出不影响另一会话。'
  },
  async database(s,h){
    const a=await scenario(s,h)
    const {routes}=await a.plan()
    const {confirmId}=await a.call('select',{routeId:routes[0].id,confirmActivities:true})
    const {bid}=a.ref
    const {receipt}=await a.call('confirm',{confirmId,save:true})
    const lookup=await a.run('receipt',{bid})
    assert.equal(receipt.tripId,lookup.receipt.tripId)
    assert.deepEqual(Object.keys(receipt).sort(),['bid','mode','tripId'])
    assert.equal(s.history(a.ctx).length,1)
    const u=s.usage(a.ctx).project.used.walk
    await a.run('erase',{confirmation:'ERASE_MY_TEST_DATA'})
    const other=s.createSession()
    assert.equal(s.history(other).length,0)
    assert.equal(s.usage(other).project.used.walk,u)
    return '写入与回查得到同一回执。删除用户后，累计步行 '+u+' 次仍保留。'
  },
  async planning(s,h){
    const a=await scenario(s,h),b=await scenario(s,h,'itinerary')
    const quick=await a.plan()
    assert(quick.routes.length>=2)
    const alt=quick.routes[1]
    assert(!alt.checked&&!('meters' in alt)&&!('legs' in alt)&&!('total' in alt))
    const first=await a.call('select',{routeId:alt.id,confirmActivities:true})
    assert(first.confirmId&&first.route.timeline.length)
    const smart=await b.plan()
    assert.equal(b.used().walk,0)
    const out=await b.call('select',{routeId:smart.routes[0].id,confirmActivities:true})
    assert(out.route.checked&&out.confirmId)
    assert.equal(b.used().llm,0)
    return '快速备选核验前不显示里程。智能表单先确认清单，再核验 '+out.route.legs.length+' 段，全程未调用模型。'
  },
  async recovery(s,h){
    const c=await scenario(s,h,'itinerary','walk:2')
    const {routes}=await c.plan()
    const interrupted=await c.call('select',{routeId:routes[0].id,confirmActivities:true})
    assert(interrupted.recovery?.canRetry)
    assert.equal(c.used().walk,2)
    const resumed=await c.call('select',{retry:true})
    assert(resumed.confirmId)
    assert.equal(c.used().walk,resumed.route.legs.length+1)
    await assert.rejects(c.call('select',{retry:true}))
    return '第 2 段中断后显式续算。全程 '+resumed.route.legs.length+' 段共扣 '+c.used().walk+' 次，失败计次，首段未重算。'
  }
}
export async function verify(selected){
  if(selected!==undefined&&!Object.hasOwn(probes,selected))throw Object.assign(Error('未知检查项。'),{code:'INVALID',status:400})
  const checks=[]
  for(const [id,probe] of Object.entries(probes)){
    if(selected&&id!==selected)continue
    const store=new Store(':memory:'),hub=new Hub(store)
    try{checks.push({id,passed:true,detail:await probe(store,hub)})}
    catch(e){
      if(import.meta.main)console.error(id,e)
      checks.push({id,passed:false,detail:'检查未通过 · '+(e.code||'UNEXPECTED')})
    }finally{hub.close();store.close()}
  }
  return {checks,simulated:true,isolated:true}
}
if(import.meta.main){
  const {checks}=await verify()
  for(const c of checks)console.log(c.id,c.passed?'PASS':'FAIL',c.detail)
  if(checks.some(c=>!c.passed))process.exitCode=1
}
