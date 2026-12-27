import {test} from 'node:test'
import assert from 'node:assert/strict'
import {diyParameters,nextDiyQuery} from '../app/planning/diy-search.mjs'
import {INTERESTS} from '../app/planning/interests.mjs'

// Only the order of requests with no candidates. Center from live/browser.mjs.
// No POIs, route data, provider or network.
function sequence(weights,requiredKeys){
  const criteria=Object.entries(weights).map(([key,weight])=>({key,weight}))
  const pages=[]
  return (remaining=3)=>{
    const pick=nextDiyQuery({preference:{criteria,requiredKeys},minutes:90,
      origin:{name:'北京市',lng:116.397,lat:39.908},pages,remaining,viable:false})
    if(!pick)return null
    pages.push({...pick,rows:[]})
    return diyParameters(pick.query,90)
  }
}

test('咖啡餐饮优先定向查咖啡，未命中时仍能查广义餐饮，最多三查',()=>{
  const next=sequence({food:5})
  const first=next()
  assert.equal(first.keywords,'咖啡')
  assert.equal(first.sortrule,'weight')
  const fallback=next()
  assert.equal(fallback.types,'050000')
  assert.equal(fallback.sortrule,'distance')
  assert.equal(next().keywords,'小吃')
  assert.equal(next(),null)
})

test('并列必选项先各检索一次，独立书店按精确词补查，不扩大匹配依据',()=>{
  const next=sequence({modern:4,bookstore:5,food:5})
  assert.equal(next(3).keywords,'独立书店')
  assert.equal(next(2).keywords,'咖啡')
  assert.equal(next(1).keywords,'独立书屋')
  assert.equal(next(0),null)
  assert.ok(INTERESTS.find(i=>i.key==='bookstore').keywords.every(k=>k.startsWith('独立')))
})

test('本次必选覆盖原始权重，周边次数耗尽不补查',()=>{
  const next=sequence({modern:4,bookstore:5,food:5},['food','modern'])
  assert.equal(next(2).keywords,'咖啡')
  assert.equal(next(1).types,'080100|110200|120200')
  assert.equal(next(0),null)
})

test('定向查找和类别兜底都只接受受限参数，不改变其他兴趣',()=>{
  const food={interests:['food']}
  for(const query of [
    {...food,category:'050000'},{...food,category:true,keyword:'咖啡'},
    {...food,keyword:'独立书店'},{...food,page:2,keyword:'咖啡'},
    {interests:['food','bookstore'],category:true},{interests:['modern'],category:true}
  ])assert.equal(diyParameters(query,90),null)
  assert.equal(diyParameters({...food,category:true,page:2},90).types,'050000')
  assert.equal(diyParameters({interests:['bookstore','food']},90).types,'050000|060000')
  assert.equal(diyParameters({interests:['garden']},90).types,'110100')
})
