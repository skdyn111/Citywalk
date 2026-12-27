import {inPilot,usable} from './geometry.mjs'

const staleMs = 45_000
// A station change remounts the controls. Keep only a deadline for this
// page, so a quick, explicitly consented restart cannot burst requests.
const nextSend = new WeakMap()
const failed = '坐标转换未完成，已停止定位。'
const expired = '位置已过期，已停止定位。'
const denied = '定位授权不可用，已停止定位。'
const unavailable = '暂时无法获取位置，已停止定位。'
const errors = {
  LIMIT:'定位转换额度已用完，已停止定位。',
  LIVE_LIMIT:'定位转换额度已用完，已停止定位。',
  GUIDE_RATE:'定位请求过于频繁，已停止定位。请稍后再试。',
  GUIDE_SAMPLE:expired,
  EXPIRED:denied, STALE:denied, LIVE_DISABLED:denied,
}

export const intervalMs = caps => Number.isSafeInteger(caps?.guideIntervalMs)
  ? Math.max(16_000,caps.guideIntervalMs) : 16_000

export function canTrack(j,caps,convert) {
  return caps?.mode === 'live' && caps.guide === true && caps.location === true
    && typeof convert === 'function' && j?.state === 'WALKING'
    && typeof j.tripId === 'string' && Boolean(j.tripId) && Number.isSafeInteger(j.version)
    && usable(j,caps)
}

// The only component allowed to read a browser fix. No persistence or queues.
// The host calls stop() on visibility, page, journey or capability changes.
export function createTracker(host,{convert,onPoint,onFailure,onTracking,allowed}) {
  let active

  function stop() {
    if (!active) return
    const old = active
    active = null
    clearTimeout(old.timer)
    clearTimeout(old.courseTimer)
    old.controller.abort()
    old.permission?.removeEventListener('change',old.change)
    old.offset = old.point = null
    if (old.running) {
      try { old.geo.clearWatch(old.id) } finally { onTracking?.(false) }
    }
  }

  function start(event,j,caps) {
    if (active) return
    const nav = host.navigator
    if (event?.isTrusted !== true || event.type !== 'click'
      || host.isSecureContext !== true || host.location.protocol !== 'https:' || host.top !== host
      || host.document.visibilityState !== 'visible' || nav.userActivation?.isActive !== true
      || !canTrack(j,caps,convert) || !allowed()) return onFailure(denied)
    const entry = active = {controller:new AbortController()}
    function fail(message) {
      if (active !== entry) return
      stop()
      onFailure(message)
    }
    function valid() {
      if (active !== entry) return false
      if (host.document.visibilityState !== 'visible' || !allowed() || !canTrack(j,caps,convert)) {
        fail(denied)
        return false
      }
      return true
    }
    function deadline(ms,message) {
      clearTimeout(entry.timer)
      entry.timer = setTimeout(() => fail(message),Math.min(ms,j.expiresAt-Date.now(),caps.until-Date.now()))
    }
    function clearCourse() {
      if (!valid() || entry.point?.heading===undefined) return
      const {heading,...still}=entry.point
      entry.point=Object.freeze(still)
      onPoint(entry.point)
    }
    // Convert outside the browser callback. Never retain a WGS-84 fix between
    // callbacks. An approximate, rounded local offset serves only as a motion
    // filter and is never used to draw or send an estimated GCJ-02 position.
    function receive(position) {
      if (!valid()) return
      const now = Date.now(), capturedAtMs = position?.timestamp
      const {longitude:lng,latitude:lat,accuracy:accuracyM,heading,speed} = position?.coords ?? {}
      if (!Number.isSafeInteger(capturedAtMs) || capturedAtMs > now || now-capturedAtMs >= staleMs)
        return fail(expired)
      if (!inPilot(lng,lat)) return fail('位置超出北京试点范围，已停止定位。')
      if (!Number.isFinite(accuracyM) || accuracyM <= 0 || accuracyM > 50)
        return fail('定位精度不足，已停止定位。请到开阔处重试。')
      // A course is a measured movement, never a compass or an instruction.
      // Remove it as soon as the device stops, even between conversions.
      const course=Number.isFinite(heading)&&heading>=0&&heading<360&&accuracyM<=25
        &&Number.isFinite(speed)&&speed>=.5 ? heading : undefined
      if(course===undefined){
        entry.still=capturedAtMs
        if(capturedAtMs>=entry.point?.capturedAtMs)clearCourse()
      }
      if (entry.busy || now < (nextSend.get(host) ?? 0)) return
      if (entry.point) {
        const dx = (lng+entry.offset.x-entry.point.lng)*85000
        const dy = (lat+entry.offset.y-entry.point.lat)*111195
        const threshold = Math.max(8,Math.min(15,Math.max(accuracyM,entry.point.accuracyM)/2))
        if (capturedAtMs <= entry.point.capturedAtMs || Math.hypot(dx,dy)<threshold) return
      }
      nextSend.set(host,now + intervalMs(caps))
      entry.busy = true
      const {tripId,version,station} = j
      const task = {tripId,version,station,signal:entry.controller.signal}
      try {
        const result = convert({source:'h5',crs:'WGS-84',lng,lat,accuracyM,capturedAtMs},task)
        // Only pass a coarse grid centre into the asynchronous completion.
        settle(result,Math.round(lng*40000)/40000,Math.round(lat*40000)/40000,accuracyM,capturedAtMs,course)
      } catch { fail(failed) }
    }
    async function settle(result,x,y,accuracyM,capturedAtMs,heading) {
      try {
        const value = await result
        if (!valid()) return
        if (!inPilot(value?.lng,value?.lat) || (value.crs != null && value.crs !== 'GCJ-02')
          || (value.capturedAtMs != null && value.capturedAtMs !== capturedAtMs)
          || value.simulated === true) return fail(failed)
        const age = Date.now()-capturedAtMs
        if (age < 0 || age >= staleMs) return fail(expired)
        const {lng,lat} = value
        entry.busy = false
        entry.offset = {x:lng-x,y:lat-y}
        clearTimeout(entry.courseTimer)
        if(entry.still>=capturedAtMs||age>=16000)heading=undefined
        if(heading!==undefined)entry.courseTimer=setTimeout(clearCourse,16000-age)
        entry.point = Object.freeze({lng,lat,accuracyM,capturedAtMs,...(heading===undefined?{}:{heading})})
        deadline(staleMs-age,expired)
        onPoint(entry.point)
      } catch (error) {
        fail(Object.hasOwn(errors,error?.code) ? errors[error.code] : failed)
      }
    }
    try {
      entry.geo = nav.geolocation
      if (typeof entry.geo?.watchPosition !== 'function' || typeof entry.geo.clearWatch !== 'function')
        return fail(unavailable)
      deadline(30_000,'定位等待超时，已停止定位。')
      const id = entry.geo.watchPosition(receive,error => fail(
        error?.code === 1 ? denied : error?.code === 3 ? '定位超时，已停止定位。' : unavailable
      ),{enableHighAccuracy:true,maximumAge:0,timeout:15_000})
      if (active !== entry) return entry.geo.clearWatch(id)
      entry.id = id
      entry.running = true
      onTracking?.(true)
    } catch { return fail(unavailable) }
    // Optional API, only after the explicit, trusted consent click. The
    // watch error callback also handles denial on platforms without it.
    try {
      nav.permissions?.query({name:'geolocation'}).then(permission => {
        if (active !== entry) return
        if (permission.state === 'denied') return fail(denied)
        entry.permission = permission
        entry.change = () => { if (permission.state !== 'granted') fail(denied) }
        permission.addEventListener('change',entry.change)
      }).catch(()=>{})
    } catch { /* The browser's watch handles permission errors. */ }
  }
  return {start,stop}
}
