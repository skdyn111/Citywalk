// Pure validation. Only the opt-in browser adapter may acquire a device fix.
const sample = Object.freeze({ lng: 116.39, lat: 39.936 })
const precision = Object.freeze({ allow: 35, coarse: 120, inaccurate: 240 })
const errors = Object.freeze({
  deny: '定位权限被拒绝。可检查系统或站点设置，或手动输入起点。',
  timeout: '定位超时。可以手动输入起点，或自行重试。',
  unavailable: '当前无法定位，请手动输入起点。',
  manual: '已改用手动起点。',
  cancelled: '已取消本次定位。',
  busy: '上一次定位还未结束。',
  invalid: '定位数据格式或来源不正确，请手动输入起点。',
  stale: '采样已过期或时间异常，请重新定位或手动输入起点。',
  inaccurate: '精度不足，误差半径超过 200 米，请手动输入地标。',
  review: '位置可能偏到相邻街区，请先复核或手动输入起点。',
  region: '位置超出北京试点范围，请手动输入试点内的公开地标。',
  unsupported: '此演示只接受预设的模拟取点。',
})

export function locationError(code) {
  return { ok: false, code, message: errors[code] }
}

const fields = ['source', 'crs', 'lng', 'lat', 'accuracyM', 'capturedAtMs']

// Local preview may show a coarse fix. Confirmation validates it again, including age.
export function inspectSample(location, source, now = Date.now()) {
  if (!location || typeof location !== 'object' || Array.isArray(location)
    || Object.keys(location).length !== fields.length
    || !fields.every(key => Object.hasOwn(location, key))
    || !['mock', 'h5'].includes(source) || location.source !== source || location.crs !== 'WGS-84') {
    return locationError('invalid')
  }
  const { lng, lat, accuracyM, capturedAtMs } = location
  if (![lng, lat, accuracyM].every(Number.isFinite) || Math.abs(lng) > 180
    || Math.abs(lat) > 90 || accuracyM <= 0) return locationError('invalid')
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(capturedAtMs)
    || capturedAtMs < 0 || capturedAtMs > now || now - capturedAtMs > 60_000) {
    return locationError('stale')
  }
  if (accuracyM > 200) return locationError('inaccurate')
  if (source === 'mock' && (lng !== sample.lng || lat !== sample.lat)) return locationError('unsupported')
  if (source === 'h5' && !inPilotArea(lng, lat)) return locationError('region')
  return { ok: true, location: Object.freeze({ ...location }), needsReview: accuracyM > 50 }
}

// Match the planning engine's coarse envelope. This is not a city boundary.
export const inPilotArea = (lng, lat) => Number.isFinite(lng) && Number.isFinite(lat)
  && lng >= 115 && lng <= 118 && lat >= 39 && lat <= 42

function validate(location, source, { reviewed = false, now = Date.now() } = {}) {
  const result = inspectSample(location, source, now)
  if (result.ok && result.needsReview && reviewed !== true) return locationError('review')
  return result
}

export const validateLocation = (location, options) => validate(location, 'mock', options)
export const validateBrowserLocation = (location, options) => validate(location, 'h5', options)

export async function locateOnce(scenario = 'allow', { signal } = {}) {
  // Allow a synchronous cancel or draft change to supersede this click.
  await Promise.resolve()
  if (signal?.aborted) return locationError('cancelled')
  if (['deny', 'timeout', 'manual', 'unavailable'].includes(scenario)) return locationError(scenario)
  if (typeof scenario !== 'string' || !Object.hasOwn(precision, scenario)) return locationError('unsupported')
  const capturedAtMs = Date.now()
  return inspectSample({
    source: 'mock', crs: 'WGS-84', ...sample, accuracyM: precision[scenario], capturedAtMs,
  }, 'mock', capturedAtMs)
}
