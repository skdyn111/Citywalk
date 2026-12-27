// An in-process simulator, never an SDK loader, URL parser or network proxy.
const kinds = Object.freeze({
  sdk: 'map_direct', init: 'map_proxy', styles: 'map_proxy',
  litetile: 'map_proxy', tile: 'map_direct',
})
const messages = Object.freeze({
  MAP_STOPPED: '地图模拟已停用，手动起点仍可使用。',
  MAP_SCOPE: '请重新确认当前会话和清单版本。',
  MAP_OP: '缺少有效的操作号。',
  MAP_REPLAY: '这次操作已处理，未重复计次。',
  MAP_QUOTA: '未获额度，已关闭本次地图授权。',
  MAP_TICKET: '票据无效、已兑换或已过期。',
  MAP_PROOF: '地图凭据无效、已撤销或已过期。',
  MAP_RESOURCE: '仅允许模拟清单中的资源。',
  MAP_ORDER: '请按顺序模拟脚本和初始化，每个实例各一次。',
})
const failure = code => ({ ok: false, code, message: messages[code] })
const validId = value => typeof value === 'string' && value.length <= 128 && value.trim().length > 0

function binding(scope) {
  const { userId, sessionId, bid, revision } = scope ?? {}
  if (![userId, sessionId, bid].every(validId)
    || !(validId(revision) || (Number.isSafeInteger(revision) && revision >= 0))) return null
  return JSON.stringify([userId, sessionId, bid, revision])
}

export function createMockMapGate({ reserve, now = Date.now, enabled = false } = {}) {
  let stopped = enabled !== true
  const leases = new Map()
  const spent = new Set()

  function check(scope, action) {
    if (stopped) return failure('MAP_STOPPED')
    const key = binding(scope)
    if (key === null) return failure('MAP_SCOPE')
    const time = now()
    if (!Number.isSafeInteger(time) || time < 0) return failure('MAP_STOPPED')
    for (const [id, lease] of leases) {
      if (time >= lease.expiresAtMs) leases.delete(id)
    }
    return action(key, leases.get(key), time)
  }

  function debit(scope, key, op, kind) {
    if (!validId(op)) return failure('MAP_OP')
    const id = JSON.stringify([key, op])
    if (spent.has(id)) return failure('MAP_REPLAY')
    // Reserve synchronously. Suppress replay even when the ledger outcome is unknown.
    spent.add(id)
    try {
      if (reserve({ kind, scope, op }) === true && !stopped) return null
    } catch {
      // No raw exceptions or request data cross this boundary.
    }
    leases.delete(key)
    return failure(stopped ? 'MAP_STOPPED' : 'MAP_QUOTA')
  }

  return Object.freeze({
    issue(scope, op) {
      return check(scope, (key, previous, time) => {
        const denied = debit(scope, key, op, 'map_init')
        if (denied) return denied
        const ticket = globalThis.crypto.randomUUID()
        const expiresAtMs = time + 15_000
        leases.set(key, { ticket, expiresAtMs })
        return { ok: true, ticket, expiresAtMs, simulated: true }
      })
    },
    redeem(scope, ticket) {
      return check(scope, (key, lease, time) => {
        if (!lease?.ticket || ticket !== lease.ticket) return failure('MAP_TICKET')
        const proof = globalThis.crypto.randomUUID()
        const expiresAtMs = time + 120_000
        leases.set(key, { proof, expiresAtMs, next: 'sdk' })
        return { ok: true, proof, expiresAtMs, simulated: true }
      })
    },
    resource(scope, proof, op, resource) {
      return check(scope, (key, lease) => {
        if (!lease?.proof || proof !== lease.proof) return failure('MAP_PROOF')
        if (typeof resource !== 'string' || !Object.hasOwn(kinds, resource)) return failure('MAP_RESOURCE')
        const phase = resource === 'sdk' || resource === 'init' ? resource : 'draw'
        if (lease.next !== phase) return failure('MAP_ORDER')
        const kind = kinds[resource]
        const denied = debit(scope, key, op, kind)
        if (denied) return denied
        lease.next = resource === 'sdk' ? 'init' : 'draw'
        return { ok: true, kind, resource, simulated: true }
      })
    },
    revoke(scope) {
      const key = binding(scope)
      if (key === null) return failure('MAP_SCOPE')
      leases.delete(key)
      return { ok: true, simulated: true }
    },
    stop() {
      stopped = true
      leases.clear()
      spent.clear()
      return { ok: true, simulated: true }
    },
  })
}
