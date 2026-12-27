import { inPilotArea, validateBrowserLocation } from './location.mjs'

const failure = (code, status, message) => ({
  ok: false, code, status, message, ...(code === 'LIVE_UNKNOWN' ? { unknown: true } : {}),
})
const disabled = () => failure('LIVE_DISABLED', 403, '当前未开放坐标转换，请手动输入起点。')
const unknown = () => failure('LIVE_UNKNOWN', 504, '转换结果不明，未自动重发。请手动输入起点。')
const rejected = () => failure('LIVE_REJECTED', 502, '未取得有效的转换结果，请手动输入起点。')

// AMap accepts up to six fractional digits on input. Its response may have
// greater precision. Accept one decimal pair only, with no list or extra text.
function readPoint(payload, accuracyM) {
  if (payload?.status !== '1' || payload.infocode !== '10000'
    || typeof payload.locations !== 'string' || payload.locations.length > 48
    || !/^\d{3}(?:\.\d+)?,\d{2}(?:\.\d+)?$/.test(payload.locations)) return rejected()
  const [lng, lat] = payload.locations.split(',').map(Number)
  if (!inPilotArea(lng, lat)) return rejected()
  return {
    ok: true,
    point: Object.freeze({ lng, lat, crs: 'GCJ-02', accuracyM, simulated: false }),
  }
}

// Server only. The hub spends a one-use capture ticket and independently
// reserves coord_convert. The provider owns keys, URL, timeout and its gate.
export function createAmapConverter({ send, authorize, now = Date.now } = {}) {
  const submitted = new WeakSet()
  return async function convert(location, { reviewed = false, signal } = {}) {
    if (signal?.aborted) return failure('CANCELLED', 409, '已取消转换。')
    const checked = validateBrowserLocation(location, { reviewed, now: now() })
    if (!checked.ok) return { ...checked, status: checked.code === 'stale' ? 410 : 422 }
    if (submitted.has(location)) return failure('LOCATION_REPLAY', 409, '该位置已提交，请勿重复转换。')
    try {
      if (typeof send !== 'function' || authorize?.('coord_convert') !== true) return disabled()
    } catch {
      return disabled()
    }
    submitted.add(location)
    const { lng, lat, accuracyM } = checked.location
    const params = { locations: [lng.toFixed(6), lat.toFixed(6)].join(','), coordsys: 'gps' }
    try {
      const result = await send({ kind: 'coord_convert', params, ...(signal ? { signal } : {}) })
      if (signal?.aborted) return unknown()
      return readPoint(result, accuracyM)
    } catch (error) {
      if (signal?.aborted || error?.unknown === true || error?.code === 'LIVE_UNKNOWN') return unknown()
      if (error?.code === 'LIVE_STOP') return failure('LIVE_STOP',403,'服务拒绝或安全校验未通过，已停止外部服务。')
      if (error?.code === 'LIVE_DISABLED') return disabled()
      if (error?.code === 'LIVE_INPUT') return failure('LIVE_INPUT', 400, '转换参数无效，请手动输入起点。')
      if (error?.code === 'LIVE_LIMIT') return failure('LIVE_LIMIT', 429, '本次转换次数已用完，请手动输入起点。')
      if (error?.code === 'LIVE_REJECTED') return rejected()
      return unknown()
    }
  }
}
