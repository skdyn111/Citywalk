// Reproduce the F4 comparison with a fresh SQLite database and three fictional sites.
// No remote route is generated. Site numbers and visitor labels are local fixtures.
import {randomUUID} from 'node:crypto'
import {Store} from '../app/db/store.mjs'
import {Hub} from '../app/hub.mjs'
import {draftFor} from '../app/planning/client.mjs'
import {legacyTags} from '../app/planning/preference.mjs'
import {normalizeInterest} from '../app/planning/interests.mjs'
import {candidates} from '../app/planning/planner.mjs'

function completedWalk(db, visitor) {
  const op = randomUUID()
  let step = db.begin(visitor, {mode:'quick', op})
  const reservation = db.reserve(visitor, {...step, op, kind:'walk'})
  db.settle(visitor, reservation, 'ok')
  for (const phase of ['READY','CHECKING','GRANTED']) {
    step = db.transition(visitor, {...step, op:randomUUID()}, phase)
  }
  const draft = {...draftFor('quick'), start:'演示广场', activities:[]}
  const {tripId} = db.confirm(visitor, {...step, save:true, op:randomUUID(),
    snapshot:{draft}, walk:{stopCount:3, expiresAt:visitor.expiresAt}})
  for (const action of ['start','arrive','next','arrive','next','arrive','finish']) {
    db.advance(visitor, {tripId, action, op:randomUUID(), version:db.execution(visitor,tripId).version})
  }
  return tripId
}

function rank(db, visitor) {
  const {enabled, weights} = db.profile(visitor)
  const preference = {name:'本次兴趣', pace:'normal', novelty:'interest',
    criteria:[{...normalizeInterest('industrial'), weight:5}]}
  const origin = {id:'0', poi_id:'site0', name:'出发点', typecode:'190300', kind:'culture',
    coordinate_system:'GCJ-02', lat:39.9, lng:116.4}
  const sites = ['garden','art','historic'].map((extra,i) => {
    const features = ['industrial', extra]
    return {id:String(i+1), name:'地点'+(i+1), features, kind:'culture', visit:'outside',
      stay:6, referenceCandidate:true, tags:legacyTags(features)}
  })
  const options = candidates({draft:{...draftFor('quick'),start:origin.id}, points:[origin,...sites],
    preference, weights, reference:true, integrated:true, environment:'mock_reference'})
  return {enabled, weight:weights.history ?? null, routes:options.map(r => ({
    stops:r.order.map(o => o.place), coverage:r.reward, history:r.rank.h,
    minutes:r.order.map(o => o.stay)
  }))}
}

export async function scenario() {
  const db = new Store(':memory:')
  const hub = new Hub(db)
  try {
    const a = db.createSession('demo')
    const b = db.createSession('demo')
    const tripId = completedWalk(db, a)
    async function optIn(visitor) {
      await hub.run(visitor, 'preferences', {enabled:true, settings:{}, version:db.profile(visitor).version})
    }
    const result = {initial:rank(db, a)}
    await hub.run(a, 'route-feedback', {tripId, revision:0, stars:4})
    await hub.run(a, 'route-feedback', {tripId, revision:1, stay:{fit:'short', stations:[{station:2,minutes:20}]}})
    result.stay = rank(db, a)
    await optIn(a)
    result.enabled = rank(db, a)
    await hub.run(a, 'feedback', {tripId, version:0, ratings:{history:1}})
    result.liked = rank(db, a)
    await optIn(b)
    result.other = rank(db, b)
    try {
      await hub.run(b, 'feedback-state', {tripId})
      throw Error('Expected visitor isolation')
    } catch (error) {
      if (error.code !== 'OWNER') throw error
      result.isolated = true
    }
    const {secret} = db.retention(a, true, {consent:true})
    db.logout(a)
    const restored = db.restoreSession(secret, 'demo').ctx
    result.restored = rank(db, restored)
    await hub.run(restored, 'feedback', {tripId, version:1, withdraw:true})
    result.withdrawn = rank(db, restored)
    const {route} = await hub.run(restored, 'feedback-state', {tripId})
    result.receipt = {stars:route.stars, minutes:route.stay.stations[0].minutes}
    return result
  } finally {
    hub.close()
    db.close()
  }
}
