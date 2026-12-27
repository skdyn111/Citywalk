import { createHash } from 'node:crypto'

export function check(valid, code='INVALID', message='请核对输入', status=400) {
  if (!valid) throw Object.assign(Error(message), {code,status})
}

export function id(value) {
  check(typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value), 'BAD_ID', '编号无效')
  return value
}

export const digest = value => createHash('sha256').update(value).digest('hex')
export const owns = found => check(found, 'OWNER', '未找到本次会话的记录', 404)
export const stale = valid => check(valid, 'STALE', '清单已变更，请重新核对', 409)
export const fresh = valid => check(valid, 'DUPLICATE', '这次操作已经处理', 409)
