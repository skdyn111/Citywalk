import { inspectSample, locationError } from './location.mjs'

// A live business page must inject its own window. The technical demo imports
// only the synthetic sampler. No permission probes or background acquisition.
export function createBrowserLocator(host, { allowLoopback = false, allowOwnerDesktop = false } = {}) {
  let busy = false
  return async function capture({ consent = false, signal } = {}) {
    if (signal?.aborted) return locationError('cancelled')
    if (busy) return locationError('busy')
    const local = host?.location?.protocol === 'http:' && (
      allowLoopback === true && host.location.origin === 'http://127.0.0.1:4611' ||
      allowOwnerDesktop === true && host.location.origin === 'http://127.0.0.1:4744'
    )
    if (consent !== true || !host || host.top !== host || host.isSecureContext !== true
      || (!local && host.location?.protocol !== 'https:') || host.document?.visibilityState !== 'visible'
      || host.navigator?.userActivation?.isActive !== true) return locationError('deny')

    busy = true
    return new Promise(resolve => {
      let done = false
      // The platform's own timeout excludes time spent in permission prompts.
      const deadline = setTimeout(() => finish(locationError('timeout')), 30_000)
      function finish(result) {
        if (done) return
        done = true
        clearTimeout(deadline)
        busy = false
        signal?.removeEventListener('abort', cancel)
        host.document.removeEventListener('visibilitychange', onVisibility)
        host.removeEventListener('pagehide', cancel)
        resolve(result)
      }
      function cancel() { finish(locationError('cancelled')) }
      function onVisibility() {
        if (host.document.visibilityState !== 'visible') cancel()
      }
      signal?.addEventListener('abort', cancel, { once: true })
      host.document.addEventListener('visibilitychange', onVisibility)
      host.addEventListener('pagehide', cancel)
      try {
        const geo = host.navigator.geolocation
        if (typeof geo?.getCurrentPosition !== 'function') return finish(locationError('unavailable'))
        geo.getCurrentPosition(pos => {
          if (done) return
          if (host.document.visibilityState !== 'visible') return cancel()
          const coords = pos?.coords
          finish(inspectSample({
            source: 'h5', crs: 'WGS-84', lng: coords?.longitude, lat: coords?.latitude,
            accuracyM: coords?.accuracy, capturedAtMs: pos?.timestamp,
          }, 'h5'))
        }, error => {
          finish(locationError(error?.code === 1 ? 'deny' : error?.code === 3 ? 'timeout' : 'unavailable'))
        }, { enableHighAccuracy: true, maximumAge: 0, timeout: 10_000 })
      } catch {
        finish(locationError('unavailable'))
      }
    })
  }
}
