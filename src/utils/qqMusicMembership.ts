import { playbackLog } from '@/utils/playbackLog'

// QQ 音乐会员不是单曲的播放授权。只在明确非会员时收窄账号取链的音质上限。
interface Membership { vip: boolean, until: number }
type UnknownReason = 'no_session' | 'request_failed' | 'invalid_response'
interface Reading { account: string, membership: Membership | null, reason?: UnknownReason }
export type QQMusicMembershipTrigger = 'startup' | 'account' | 'manual' | 'renewal'

// 诊断只输出三态及来源，不把账号、票据或接口原文传给日志系统。
const logMembership = (vip: boolean | null, trigger: QQMusicMembershipTrigger, reason?: UnknownReason) => {
  const status = vip == null ? 'unknown' : vip ? 'vip' : 'non_vip'
  playbackLog('qq.membership', () => ({ status, source: 'lookup', trigger, reason }))
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value != null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
const zero = (value: unknown) => value === 0 || value === '0'

// 纯日期在北京时间当天结束时到期，不能用手机本地时区解析。
const expiryTime = (value: unknown) => {
  if (typeof value !== 'string' && typeof value !== 'number') return NaN
  const raw = String(value).trim()
  if (/^\d{10}$/.test(raw)) return Number(raw) * 1000
  if (/^\d{13}$/.test(raw)) return Number(raw)
  const parts = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}):(\d{2}))?$/.exec(raw) ??
    /^(\d{4})(\d{2})(\d{2})(?:(\d{2})(\d{2})(\d{2}))?$/.exec(raw)
  if (!parts) return NaN
  const [, y, m, d, h, min, sec] = parts
  const utc = new Date(Date.UTC(+y, +m - 1, +d, +(h ?? 0), +(min ?? 0), +(sec ?? 0)))
  if (utc.getUTCFullYear() !== +y || utc.getUTCMonth() !== +m - 1 || utc.getUTCDate() !== +d ||
    +(h ?? 0) > 23 || +(min ?? 0) > 59 || +(sec ?? 0) > 59) return NaN
  return utc.getTime() - 8 * 3_600_000 + (h == null ? 86_400_000 : 0)
}

export const parseQQMusicMembership = (body: unknown, now = Date.now()): Membership | null => {
  const root = record(body)
  const block = record(root?.membership)
  const data = record(block?.data)
  const identity = record(data?.identity)
  if (!zero(root?.code) || !zero(block?.code) || !identity || !data) return null
  let known = false; let ambiguous = false; let activeUntil = 0
  for (const [flag, end] of [
    [identity.vip, identity.overdate], [identity.HugeVip, identity.HugeVipEnd], [data.svip, data.send],
    [identity.eight, identity.eightEnd], [identity.twelve, identity.twelveEnd], [identity.CPLoverFlag, identity.CPLoverEnd],
  ]) {
    if (flag == null) continue
    if (zero(flag)) { known = true; continue }
    if (flag !== 1 && flag !== '1') { ambiguous = true; continue }
    const until = end == null || (typeof end === 'string' && !end.trim()) ? Infinity : expiryTime(end)
    if (Number.isNaN(until)) { ambiguous = true; continue }
    known = true
    activeUntil = Math.max(activeUntil, until)
  }
  if (activeUntil > now) return { vip: true, until: activeUntil }
  return known && !ambiguous ? { vip: false, until: Infinity } : null
}

let revision = 0
let playbackRevision = 0
let cached: Reading | null = null
let pending: { controller: AbortController, promise: Promise<boolean | null> } | null = null
// 启动查询返回前也能播放，但不能命中另一次启动时尚未验证账号的链接。
const unverifiedAccount = `unchecked-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
const expired = () => cached?.membership != null && cached.membership.until <= Date.now()

/** 播放只读会话状态。已知到期日一过转为未知，不会因此触发联网。 */
export const getCachedQQMusicPlaybackMembership = () => expired() ? null : cached?.membership?.vip ?? null

// 账号变化、限质变化及实际到期时，旧预加载不能交接。
export const getQQMusicPlaybackRevision = () => playbackRevision + Number(expired())

export const resetQQMusicMembership = () => {
  playbackRevision = getQQMusicPlaybackRevision() + 1
  revision++
  cached = null
  pending?.controller.abort()
  pending = null
}

/** 链接缓存区分账号和会员状态；这里不保存票据。 */
export const getQQMusicMembershipContext = () => {
  let scope = cached?.account ?? ''
  if (!scope && cached?.reason !== 'no_session') scope = unverifiedAccount
  return `${revision}:${scope}:${String(getCachedQQMusicPlaybackMembership())}`
}

export const refreshQQMusicMembership = async(trigger: QQMusicMembershipTrigger, load: (signal: AbortSignal) => Promise<Reading>): Promise<boolean | null> => {
  // 续期拿到了新票据，不能共享旧票据上的在途结果；仍保留已确认的缓存。
  if (trigger === 'renewal') pending?.controller.abort()
  else if (pending) return pending.promise
  const controller = new AbortController()
  const promise = load(controller.signal).catch((): Reading => ({ account: '', membership: null, reason: 'request_failed' })).then(({ account, membership, reason }) => {
    if (pending?.controller !== controller) return null
    // 同一账号暂时查失败时保留上一次确认的结果，避免重新放开非会员限质。
    if (membership !== null || cached == null || (account && account !== cached.account) || reason === 'no_session') {
      const before = getQQMusicPlaybackRevision()
      const wasLimited = getCachedQQMusicPlaybackMembership() === false
      cached = { account, membership, reason }
      playbackRevision = before + Number(wasLimited !== (getCachedQQMusicPlaybackMembership() === false))
    }
    const vip = getCachedQQMusicPlaybackMembership()
    logMembership(vip, trigger, reason)
    return vip
  }).finally(() => { if (pending?.controller === controller) pending = null })
  pending = { controller, promise }
  return promise
}
