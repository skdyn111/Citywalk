// Browser module. The host owns authentication, op, bid and revision.
export const themes = Object.freeze({
  history: '历史', water: '滨水', garden: '园林', market: '市井', craft: '手作',
})
export const durations = Object.freeze([30, 45, 60, 90])
export const TRANSIT_HINT_METERS=550
export const quickMinutes = Object.freeze({min: 30, max: 180})
export const validQuickMinutes = n => Number.isInteger(n) && n >= quickMinutes.min && n <= quickMinutes.max
export const quickDurationHint = `城市探索时长请填写 ${quickMinutes.min} 至 ${quickMinutes.max} 的整数分钟。`

// Minutes, search metres, local eligibility metres, pool size, suggested stay.
// Keep the original radius anchors. A longer walk can use more of the search
// area without increasing the request radius, page size or walking call cap.
const walkAnchors = [
  [30,  800,  500, 6,  6],
  [45, 1200,  650, 6,  6],
  [60, 1600, 1050, 7, 10],
  [90, 2200, 1600, 8, 10],
  [120,2200, 2150, 8, 13],
  [180,2200, 2200, 8, 18],
]
export function quickProfile(minutes,transport='walk') {
  if (!validQuickMinutes(minutes)||!['walk','bike','shared','transit'].includes(transport)) return null
  // Broaden the search only. Neither radius is a travel-time estimate.
  const scale=transport==='walk'?1:transport==='transit'?3:2
  const index = Math.max(1, walkAnchors.findIndex(row => minutes <= row[0]))
  const lo = walkAnchors[index - 1], hi = walkAnchors[index]
  const fraction = (minutes - lo[0]) / (hi[0] - lo[0])
  const between = i => Math.round(lo[i] + (hi[i] - lo[i]) * fraction)
  return {
    searchRadius: between(1)*scale, candidateRadius: between(2)*scale, candidateLimit: between(3),
    stopLimit: minutes <= 45 ? 2 : 3, stay: between(4),
  }
}

export function draftFor(mode) {
  if (!['quick', 'itinerary'].includes(mode)) throw new TypeError('请选择漫步或行程。')
  return {
    mode, date: new Date(Date.now() + 28800000).toISOString().slice(0, 10),
    depart: '10:00', start: '', endMode: mode === 'quick' ? 'return' : 'free', end: '',
    minutes: 45, theme: 'history', earliest: '', target: '', latest: '',
    maxWalk: null, maxSpend: null, avoidPaid: false,
    // An omitted walking allowance means zero. A switch to cycling must
    // include the user's own explicit reserveMinutes, including an explicit 0.
    transport: 'walk', activities: [],
  }
}

export function createPlannerClient(post) {
  const endpoint = action => payload => post('/api/' + action, payload)
  return Object.freeze({
    turn: endpoint('turn'), resolve: endpoint('resolve'), plan: endpoint('plan'),
    select: endpoint('select'), revise: endpoint('route-revision'),
  })
}
