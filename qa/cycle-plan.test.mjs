import {test} from 'node:test'
import assert from 'node:assert/strict'
import {draftFor,quickProfile} from '../app/planning/client.mjs'
import {validate} from '../app/planning/validate.mjs'
import {checkRequest} from '../app/planning/reference.mjs'
import {diyParameters} from '../app/planning/diy-search.mjs'
import {walkBudgetIssue} from '../app/planning/walk-budget.mjs'
import * as planner from '../app/planning/planner.mjs'

// Form, arithmetic and lookup projections only. No POIs, route legs or network.
const quick={...draftFor('quick'),start:'北新桥地铁站',minutes:90}
for(const transport of ['bike','shared']){
  const cycle={...quick,transport}
  test(transport+' 要求显式填写 0–60 分钟的全程预留，且须小于总时长',()=>{
    for(const reserveMinutes of [0,1,60]){
      const d={...cycle,reserveMinutes}
      assert.doesNotThrow(()=>validate(d,'quick',true))
      assert.doesNotThrow(()=>checkRequest(d))
    }
    for(const reserveMinutes of [undefined,null,1.1,-1,'3',61]){
      assert.throws(()=>validate({...cycle,reserveMinutes},'quick',true),{code:'RESERVE'})
    }
    assert.throws(()=>validate({...cycle,minutes:45,reserveMinutes:45},'quick',true),{code:'RESERVE'})
  })
  test(transport+' 截止时间与跨日预算同时扣除停车或取还时间和 90 秒',()=>{
    const d={...cycle,depart:'23:50',latest:'+1 00:01',reserveMinutes:10}
    assert.throws(()=>validate(d,'quick',true),{code:'TIME_LIMIT'})
    assert.throws(()=>checkRequest(d),{code:'TIME_LIMIT'})
    assert.throws(()=>planner.candidates({draft:d,environment:'amap_live',points:[]}),{code:'TIME_LIMIT'})
    assert.doesNotThrow(()=>validate({...d,latest:'+1 00:20'},'quick',true))
  })
  test(transport+' 扩大检索和本地筛选半径，保持站数和候选上限一致',()=>{
    for(const minutes of [30,45,60,90,120,180]){
      const standard=quickProfile(minutes),extended=quickProfile(minutes,transport)
      assert.equal(extended.searchRadius,standard.searchRadius*2)
      assert.equal(extended.candidateRadius,standard.candidateRadius*2)
      assert.ok(extended.searchRadius<=4400)
      assert.equal(extended.stopLimit,standard.stopLimit)
      assert.equal(extended.candidateLimit,standard.candidateLimit)
      assert.equal(diyParameters({interests:['garden']},minutes,transport).radius,String(extended.searchRadius))
    }
    assert.match(walkBudgetIssue(2,1,'business',transport).message,/骑行/)
  })
}
test('旧步行草稿兼容，步行拒绝非零预留，智能行程不新增骑行字段',()=>{
  assert.doesNotThrow(()=>validate(quick,'quick',true))
  assert.doesNotThrow(()=>validate({...quick,reserveMinutes:0},'quick',true))
  assert.throws(()=>validate({...quick,reserveMinutes:1},'quick',true),{code:'RESERVE'})
  assert.throws(()=>validate({...quick,transport:'car'},'quick',true),{code:'TRANSPORT'})
  const smart=draftFor('itinerary')
  assert.ok(!Object.hasOwn(smart,'reserveMinutes'))
  assert.throws(()=>validate({...smart,reserveMinutes:0},'itinerary',false),{code:'DRAFT'})
  assert.equal(quickProfile(90,'car'),null)
  assert.equal(diyParameters({interests:['garden']},90,'car'),null)
})
test('移动、停留、等待和骑行预留分别扣减，90 秒机动时间只扣一次',()=>{
  assert.equal(typeof planner.travelBudget,'function')
  const available=90*60-90
  assert.equal(planner.travelBudget(90*60,0,0,0),available)
  assert.equal(planner.travelBudget(90*60,300,60,120),available-480)
  assert.equal(planner.travelBudget(90*60,300,60,120,30),available-510)
})
test('步行上限只约束步行距离，无法核对的步行分量不通过',()=>{
  assert.equal(typeof planner.checkWalkLimit,'function')
  assert.doesNotThrow(()=>planner.checkWalkLimit(0,0))
  assert.doesNotThrow(()=>planner.checkWalkLimit(null,100))
  assert.throws(()=>planner.checkWalkLimit(1,2),{code:'WALK_LIMIT',overMeters:1})
  for(const invalid of [undefined,NaN,-1,0.2]){
    assert.throws(()=>planner.checkWalkLimit(0,invalid),{code:'LEG'})
  }
})
