import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {Store,DEFAULT_LIMITS} from '../app/db/store.mjs'
import * as search from '../app/planning/diy-search.mjs'

const profile={id:randomUUID(),version:2,criteria:[{key:'food',weight:5},{key:'street',weight:5},{key:'market',weight:4}]}
const changed={...profile,requiredKeys:['market','food']}
test('only a changed effective requirement set of the same saved preference qualifies',()=>{
  assert.equal(search.newRequirements(profile,changed),true)
  assert.equal(search.newRequirements(profile,{...profile,requiredKeys:['street','food']}),false)
  assert.equal(search.newRequirements(profile,{...changed,id:randomUUID()}),false)
  assert.equal(search.newRequirements(profile,{...changed,version:3}),false)
  assert.equal(search.newRequirements(null,changed),false)
})
test('a supplement prioritises new mandatory interests, stops on viability and retains request history',()=>{
  const origin={lng:116.4,lat:39.9}
  const pages=['food','street','street'].map((k,i)=>({query:{interests:[k],...(i===2?{keyword:'胡同'}:{})},rows:[]}))
  const input={preference:changed,origin,minutes:90,pages,sites:[],remaining:2,viable:false}
  assert.equal(search.nextDiyQuery(input),null)
  const pick=search.nextDiyQuery({...input,supplement:true})
  assert.deepEqual(pick?.query.interests,['market'])
  pages.push({...pick,rows:[]})
  const follow=search.nextDiyQuery({...input,supplement:true})
  assert.ok(follow)
  const keys=pages.map(p=>search.diyRequestKey(origin,search.diyParameters(p.query,90)))
  assert.ok(!keys.includes(search.diyRequestKey(follow.center,search.diyParameters(follow.query,90))))
  assert.equal(search.nextDiyQuery({...input,supplement:true,viable:true}),null)
  pages.push({...follow,rows:[]})
  assert.equal(search.nextDiyQuery({...input,supplement:true}),null)
})
test('when both searches have been attempted a newly required interest wins the tie',()=>{
  const origin={lng:116.397,lat:39.908}
  const pages=['food','street','market'].map(k=>({query:{interests:[k]},rows:[]}))
  const pick=search.nextDiyQuery({preference:changed,origin,minutes:90,pages,sites:[],remaining:2,
    viable:false,supplement:true,priority:['market']})
  assert.deepEqual(pick?.query.interests,['market'])
})
test('a supplement cannot spend the last session unit twice or carry an expired plan',t=>{
  let now=Date.now()
  const limits=structuredClone(DEFAULT_LIMITS)
  limits.session.around=4
  const db=new Store(':memory:',{limits,clock:()=>now}),ctx=db.createSession()
  t.after(()=>db.close())
  const op=randomUUID(),p={...db.begin(ctx,{op,mode:'quick'}),op}
  const use=(ref,index)=>db.settle(ctx,db.reserve(ctx,{...ref,index,kind:'around'}),'ok')
  use(p,1);use(p,2);use(p,3)
  now+=12_345
  const renew=randomUUID(),q={...db.supplementDiy(ctx,{...p,op:renew}),op:renew}
  assert.equal(q.expires,p.expires)
  use(q,1)
  assert.throws(()=>use(q,2),{code:'LIMIT'})
  now=q.expires
  assert.throws(()=>db.supplementDiy(ctx,{...q,op:randomUUID()}),{code:'EXPIRED'})
})
test('a supplemental bid revokes its predecessor, shares the old deadline and cannot chain',t=>{
  const limits=structuredClone(DEFAULT_LIMITS)
  limits.session.around=5
  const db=new Store(':memory:',{limits}),ctx=db.createSession(),other=db.createSession()
  t.after(()=>db.close())
  const op=randomUUID(),p={...db.begin(ctx,{op,mode:'quick'}),op}
  const use=(ref,index,kind='around')=>db.settle(ctx,db.reserve(ctx,{...ref,index,kind}),'ok')
  const next=()=>db.supplementDiy(ctx,{...p,op:randomUUID()})
  use(p,1)
  assert.throws(next,{code:'LIMIT'})
  use(p,2);use(p,3);use(p,4,'walk')
  assert.throws(()=>db.supplementDiy(other,{...p,op:randomUUID()}))
  assert.throws(()=>db.supplementDiy(ctx,{...p,revision:randomUUID(),op:randomUUID()}))
  const renew=randomUUID(),q={...db.supplementDiy(ctx,{...p,op:renew}),op:renew}
  assert.notEqual(q.bid,p.bid)
  assert.equal(q.expires,p.expires)
  assert.equal(db.current(ctx,p.bid).state,'REVOKED')
  assert.equal(db.usage(ctx,p.bid).business.used.around,3)
  const {business}=db.usage(ctx,q.bid)
  assert.equal(business.limits.around,2)
  assert.equal(business.limits.walk,19)
  assert.equal(business.limits.text,0)
  use(q,1);use(q,2)
  assert.throws(()=>use(q,3),{code:'LIMIT'})
  assert.throws(()=>db.supplementDiy(ctx,{...q,op:randomUUID()}),{code:'LIMIT'})
  assert.equal(db.usage(ctx,q.bid).session.used.around,5)
})

test('fresh operation required, old grant and old path attempt cannot grant the successor',t=>{
  const db=new Store(':memory:'),ctx=db.createSession()
  t.after(()=>db.close())
  const op=randomUUID(),p={...db.begin(ctx,{op,mode:'quick'}),op}
  const advance=(ref,state)=>db.transition(ctx,{...ref,op:randomUUID()},state,true)
  for(let index=1;index<=4;index++){
    const dispatch=db.reserve(ctx,{...p,index,kind:index===4?'walk':'around'})
    db.settle(ctx,dispatch,'ok')
  }
  const old=advance(advance(advance(p,'READY'),'CHECKING'),'GRANTED')
  assert.throws(()=>db.supplementDiy(ctx,{...old,op:randomUUID()}),{code:'LOCKED'})
  const draft=advance(old,'DRAFT')
  assert.throws(()=>db.supplementDiy(ctx,{...draft,op}),{code:'DUPLICATE'})
  assert.equal(db.latest(ctx).bid,p.bid)
  const next=db.supplementDiy(ctx,{...draft,op:randomUUID()})
  const checking=advance(advance(next,'READY'),'CHECKING')
  assert.throws(()=>advance(checking,'GRANTED'),{code:'INCOMPLETE'})
  assert.throws(()=>db.confirm(ctx,{...checking,op:randomUUID(),confirmId:old.confirmId,save:true}),{code:'TOKEN'})
  assert.throws(()=>db.confirm(ctx,{...old,op:randomUUID(),save:true}),{code:'STALE'})
})
