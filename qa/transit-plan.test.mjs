import {test} from 'node:test'
import assert from 'node:assert/strict'
import {draftFor,quickProfile} from '../app/planning/client.mjs'
import {validate} from '../app/planning/validate.mjs'
import {checkRequest} from '../app/planning/reference.mjs'
import * as reference from '../app/planning/reference.mjs'
import {diyParameters,nextDiyQuery} from '../app/planning/diy-search.mjs'
import {compareDiy} from '../app/planning/diy-score.mjs'
import {walkBudgetIssue} from '../app/planning/walk-budget.mjs'
import * as planner from '../app/planning/planner.mjs'

// No transport responses, estimated paths or simulated schedules.
const draft={...draftFor('quick'),start:'北新桥地铁站',transport:'transit',reserveMinutes:0,minutes:90}
test('快速漫步公交允许步行上限，不接受非零骑行预留，也不开放智能行程公交',()=>{
  assert.doesNotThrow(()=>validate({...draft,maxWalk:0},'quick',true))
  assert.doesNotThrow(()=>checkRequest(draft))
  for(const reserveMinutes of [10,-1,1.2,null,'0']){
    assert.throws(()=>validate({...draft,reserveMinutes},'quick',true),{code:'RESERVE'})
  }
  const {reserveMinutes,...smart}={...draft,mode:'itinerary'}
  assert.throws(()=>validate(smart,'itinerary',true),{code:'TRANSPORT'})
  assert.match(walkBudgetIssue(3,2,'business','transit').message,/公交/)
})

test('公交费用上限和免费要求在检索前明确拒绝，不能按零票价处理',()=>{
  for(const extra of [{maxSpend:0},{maxSpend:100},{avoidPaid:true}]){
    const d={...draft,...extra}
    assert.throws(()=>validate(d,'quick',true),{code:'TRANSIT_FARE',message:/票价/})
    assert.throws(()=>checkRequest(d),{code:'TRANSIT_FARE'})
    assert.throws(()=>planner.candidates({draft:d,environment:'amap_live',points:[]}),{code:'TRANSIT_FARE'})
  }
})

test('固定主题与 DIY 公交投影扩大搜索范围，步行与骑行保持原有半径',()=>{
  for(const minutes of [30,45,60,90,120,180]){
    const walk=quickProfile(minutes),transit=quickProfile(minutes,'transit')
    assert.ok(transit)
    assert.equal(transit.searchRadius,walk.searchRadius*3)
    assert.equal(transit.candidateRadius,walk.candidateRadius*3)
    assert.equal(transit.stopLimit,walk.stopLimit)
    assert.equal(quickProfile(minutes,'bike').searchRadius,walk.searchRadius*2)
    assert.equal(diyParameters({interests:['historic']},minutes,'transit').radius,String(transit.searchRadius))
  }
})

test('空前缀取当日原始出发秒数，错误前缀直接拒绝',()=>{
  assert.equal(typeof planner.nextLegDeparture,'function')
  const base={draft:{...draft,depart:'23:58'},points:[{id:draft.start}],candidate:{order:[]},
    environment:'amap_live',reference:true,integrated:true}
  assert.equal(planner.nextLegDeparture({...base,legs:[]}),23*3600+58*60)
  for(const legs of [null,undefined,[null]])assert.throws(()=>planner.nextLegDeparture({...base,legs}),{code:'LEG'})
})

test('直线距离只用于公交核验先后，已核验按总移动与等待比较',()=>{
  const rank={q:1,d:0,h:0,novelty:'balanced'}
  const a={rank,order:[],reward:100,proximity:400,transitHint:false}
  const b={...a,proximity:1200,transitHint:true}
  assert.ok(compareDiy(a,b)>0)
  const known=new Map([[a,{travel:1,walk:1,wait:0}],[b,{travel:3,walk:0,wait:0}]])
  assert.ok(compareDiy(a,b,known)<0)
})

test('只有接驳步行不能算公交，候车与分钟进位只在总移动中计一次',()=>{
  assert.equal(typeof planner.transitTotals,'function')
  assert.throws(()=>planner.transitTotals(0,0,0,0,0),{code:'NO_TRANSIT'})
  assert.throws(()=>planner.transitTotals(90,60,90,60,1),{code:'NO_TRANSIT'})
  assert.deepEqual(planner.transitTotals(90,60,20,10,1),{transitSeconds:70,transitMeters:50})
  assert.equal(planner.travelBudget(600,0,90,60,30),330)
})

test('候选截断前保留可接驳远处看点和近处看点，550 米边界计入远处',()=>{
  assert.equal(typeof reference.transitCandidateOrder,'function')
  const input=[12,60,120,240,300,430,490,549,550,660,999]
  const sorted=reference.transitCandidateOrder(input,m=>m)
  assert.deepEqual(sorted.slice(0,6),[550,12,660,60,999,120])
  assert.deepEqual(sorted.toSorted((a,b)=>a-b),input)
  assert.deepEqual(reference.transitCandidateOrder([400,500],m=>m),[400,500])
})

test('同分备选兼顾不同看点，优先核验具备公交间距的方案',()=>{
  const record=(place,transitHint)=>({order:[{place}],transitHint,reward:100,rank:{themes:[]}})
  const options=[record('甲',true),record('乙',false),record('丙',true)]
  assert.deepEqual(planner.chooseDiyOptions(options).map(r=>r.order[0].place),['甲','丙','乙'])
})

test('公交候选全部靠近起点时优先继续搜外圈，步行仍围绕核心站补查',()=>{
  const origin={lng:0,lat:0},key='garden'
  const sites=[1,2].map(id=>({id,features:[key],lng:0,lat:id/10000}))
  const state={origin,minutes:90,sites,viable:false,remaining:2,
    preference:{criteria:[{key,weight:5}]},
    pages:[{query:{interests:[key]},rows:sites,rawCount:25,maxDistance:200}]}
  assert.equal(nextDiyQuery({...state,transport:'walk'}).center,sites[0])
  const next=nextDiyQuery({...state,transport:'transit'})
  assert.equal(next.center,origin)
  assert.equal(next.query.page,2)
})
