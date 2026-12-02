import { throwIfAborted } from '@/utils/abort'
import { waitForPromise } from '@/utils/abortable'
import getQQMusicInfo from '@/utils/musicSdk/tx/musicInfo'
import { playbackLog } from '@/utils/playbackLog'
import { getMusicDurationMs } from './musicUrlValidation'

interface CatalogInfo {
  qualitys: LX.Music.MusicQualityType[]
  mediaMid: string
  interval: string | null
}

const CACHE_LIMIT = 128
const CACHE_TTL = 5 * 60_000
const FAILURE_TTL = 30_000
const CONCURRENCY = 4
const cache = new Map<string, { value: CatalogInfo | null, expires: number }>()
interface CatalogTask {
  mid: string
  controller: AbortController
  users: number
  promise: Promise<CatalogInfo | null>
  resolve: (value: CatalogInfo | null) => void
}
const pending = new Map<string, CatalogTask>()
const queued = new Set<CatalogTask>()
let activeRequests = 0

// A slot owns only the lookup key, never the consumer's song/list. Keep it until the actual IO settles.
const fetchTask = async(task: CatalogTask) => {
  let value: CatalogInfo | null = null
  try {
    const info = await getQQMusicInfo(task.mid, { timeout: 5000, signal: task.controller.signal })
    if (info && info.songmid === task.mid) {
      const qualitys = info.types as LX.Music.MusicQualityType[]
      const interval = getMusicDurationMs(info.interval) ? info.interval : null
      if (qualitys.length || interval) value = { qualitys, mediaMid: info.strMediaMid as string, interval }
    }
  } catch {} finally {
    if (pending.get(task.mid) === task) {
      pending.delete(task.mid)
      cache.delete(task.mid)
      // 不完整的回包仍复用已有字段，但不给缺少的字段完整结果的缓存期限。
      const ttl = value?.interval != null && value.qualitys.length > 0 ? CACHE_TTL : FAILURE_TTL
      cache.set(task.mid, { value, expires: Date.now() + ttl })
      if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!)
    }
    task.resolve(value)
    activeRequests--
    dispatch()
  }
}
const dispatch = () => {
  while (activeRequests < CONCURRENCY && queued.size) {
    const task = queued.values().next().value!
    queued.delete(task)
    activeRequests++
    void fetchTask(task)
  }
}

const readCatalog = async(mid: string, signal?: AbortSignal): Promise<CatalogInfo | null> => {
  throwIfAborted(signal)
  const cached = cache.get(mid)
  if (cached && cached.expires > Date.now()) return cached.value
  let task = pending.get(mid)
  if (!task) {
    let resolveTask!: CatalogTask['resolve']
    const promise = new Promise<CatalogInfo | null>(resolve => { resolveTask = resolve })
    task = { mid, users: 0, controller: new AbortController(), promise, resolve: resolveTask }
    pending.set(mid, task)
    queued.add(task)
  }
  task.users++
  let released = false
  const release = () => {
    if (released) return
    released = true
    if (--task.users === 0 && pending.get(mid) === task) {
      pending.delete(mid)
      queued.delete(task)
      task.controller.abort()
      task.resolve(null)
    }
  }
  signal?.addEventListener('abort', release, { once: true })
  try {
    throwIfAborted(signal)
    dispatch()
    return await waitForPromise(task.promise, signal)
  } finally {
    signal?.removeEventListener('abort', release)
    release()
  }
}

export const prepareDownloadMusicInfo = async(musicInfo: LX.Music.MusicInfoOnline, signal?: AbortSignal): Promise<LX.Music.MusicInfoOnline> => {
  throwIfAborted(signal)
  if (musicInfo.source !== 'tx') return musicInfo
  const songMid = [musicInfo.meta.songId, musicInfo.id.replace(/^tx_/, '')]
    .find((value): value is string => typeof value === 'string' && /^[a-zA-Z0-9]{14}$/.test(value))
  if (!songMid) return musicInfo
  const info = await readCatalog(songMid, signal)
  throwIfAborted(signal)
  playbackLog('download.catalog', () => ({ musicId: musicInfo.id, available: !!info, qualities: info?.qualitys.map(item => item.type) }))
  if (!info || (!info.qualitys.length && getMusicDurationMs(musicInfo.interval))) return musicInfo
  const interval = info.interval ?? musicInfo.interval
  const mediaMid = info.mediaMid === '' ? musicInfo.meta.strMediaMid : info.mediaMid
  const sameQualities = !info.qualitys.length || (musicInfo.meta.qualitys?.length === info.qualitys.length &&
    Object.keys(musicInfo.meta._qualitys ?? {}).length === info.qualitys.length &&
    info.qualitys.every(({ type, size }, index) => musicInfo.meta.qualitys[index].type === type &&
      musicInfo.meta.qualitys[index].size === size && musicInfo.meta._qualitys?.[type]?.size === size))
  if (musicInfo.meta.strMediaMid === mediaMid && musicInfo.interval === interval && sameQualities) return musicInfo
  // 详情只返回时长时，保留原有音质；补查不能清掉歌单已知的档位。
  const meta = { ...musicInfo.meta, strMediaMid: mediaMid }
  if (info.qualitys.length) {
    const qualitys = info.qualitys.map(item => ({ ...item }))
    meta.qualitys = qualitys
    meta._qualitys = Object.fromEntries(qualitys.map(({ type, size }) => [type, { size }]))
  }
  return { ...musicInfo, interval, meta }
}
