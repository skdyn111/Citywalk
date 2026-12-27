import { inspectSample, locateOnce, locationError, validateLocation } from './location.mjs'

// One hand-authored fixture pair. No transform formula, external requests or secrets.
// Call only after validating the operation and reserving coord_convert separately.
export function convertMock(location, options) {
  const checked = validateLocation(location, options)
  if (!checked.ok) return checked
  return {
    ok: true,
    point: Object.freeze({
      lng: 116.396, lat: 39.937, crs: 'GCJ-02',
      accuracyM: checked.location.accuracyM, simulated: true,
    }),
  }
}

// Standalone page's in-memory equivalent of one capture + one confirmation.
// The integrated backend owns its own durable operation/reservation lifecycle.
export function createMockStart({ reserve, now = Date.now, capture = locateOnce } = {}) {
  let active, preview

  function cancel() {
    active?.abort()
    active = preview = undefined
  }

  function debit(kind, op) {
    try {
      return reserve({ kind, op }) === true
    } catch {
      return false
    }
  }

  return Object.freeze({
    cancel,
    async sample(scenario) {
      if (scenario === 'manual') {
        cancel()
        return locationError('manual')
      }
      if (active) return locationError('busy')
      preview = undefined
      const controller = active = new AbortController()
      try {
        const result = await capture(scenario, { signal: controller.signal })
        if (controller.signal.aborted) return locationError('cancelled')
        if (!result.ok) return result
        const checked = inspectSample(result.location, 'mock', now())
        if (checked.ok) preview = checked.location
        return checked
      } catch {
        return locationError('unavailable')
      } finally {
        if (active === controller) active = undefined
      }
    },
    confirm({ reviewed = false } = {}) {
      const location = preview
      const options = { reviewed, now: now() }
      const checked = validateLocation(location, options)
      if (!checked.ok && checked.code === 'review') return checked
      preview = undefined
      if (!checked.ok) return checked
      const op = globalThis.crypto.randomUUID()
      if (!debit('location', op) || !debit('coord_convert', op)) {
        return { ok: false, code: 'quota', message: '本次模拟额度不足，请使用手动起点。' }
      }
      return convertMock(checked.location, options)
    },
  })
}
