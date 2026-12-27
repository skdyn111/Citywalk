import test from 'node:test'
import assert from 'node:assert/strict'
import {scenario} from './scenario.mjs'

test('F4 · 停留建议单独保存，只有授权的主题评价会改变示例中的推荐顺序', async () => {
  const s = await scenario()
  assert.deepEqual(s.initial.routes[0].stops, ['1','2'])
  assert.deepEqual(s.stay, s.initial)
  assert.deepEqual(s.enabled.routes, s.initial.routes)
  assert.equal(s.liked.weight, 0.2)
  assert.deepEqual(s.liked.routes[0].stops, ['1','3'])
  assert.equal(s.liked.routes[0].history, 0.1)
  assert.equal(s.liked.routes.length, 3)
  for (const r of s.liked.routes) {
    assert.equal(r.coverage, 100)
    assert.deepEqual(r.minutes, [6,6])
  }
  assert.equal(s.isolated, true)
  assert.deepEqual(s.other, s.enabled)
  assert.deepEqual(s.restored, s.liked)
  assert.deepEqual(s.withdrawn, s.enabled)
  assert.deepEqual(s.receipt, {stars:4, minutes:20})
})
