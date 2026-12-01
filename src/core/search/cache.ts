import music from '@/store/search/music/state'
import songlist from '@/store/search/songlist/state'
import singer from '@/store/search/singer/state'
import album from '@/store/search/album/state'
import { getSearchResultCache, removeSearchResultCache, saveSearchResultCache } from '@/utils/data'
import { isSearchPending, onSearchSettled } from './request'

type Kind = 'music' | 'songlist' | 'singer' | 'album'
interface ListInfo { list: unknown[], key: string | null, page: number, limit: number, total: number, maxPage?: number }
interface Snapshot { savedAt: number, info: ListInfo, maxPages?: Partial<Record<LX.OnlineSource | 'all', number>> }
const IDLE_DELAY = 60_000
const MEMORY_LIMIT = 3000
const DISK_TTL = 15 * 60_000
const holders = new Map<string, number>()
const protectedResult = (kind: Kind, source: string) => holders.has('*') || holders.has(kind + '_' + source)
const diskKeys = new WeakMap<unknown[], string | null>()
let timer: ReturnType<typeof setTimeout> | null = null
let releasing: Promise<void> = Promise.resolve()
// 磁盘删除失败时也不能在本次运行中恢复已被新结果取代的快照。
const invalidated = new Set<string>()

const records = () => [
  ...Object.entries(music.listInfos).map(([source, info]) => ({ kind: 'music' as const, source, info: info as ListInfo })),
  ...Object.entries(songlist.listInfos).map(([source, info]) => ({ kind: 'songlist' as const, source, info: info as ListInfo })),
  { kind: 'singer' as const, source: 'tx', info: singer.listInfo as ListInfo },
  { kind: 'album' as const, source: 'tx', info: album.listInfo as ListInfo },
]

const scheduleRelease = (covered = false) => {
  if (timer) return
  const count = records().reduce((sum, { kind, source, info }) => sum + (protectedResult(kind, source) ? 0 : info.list.length), 0)
  if (!count) return
  const pressure = count > MEMORY_LIMIT
  timer = setTimeout(() => { void releaseIdleSearchCaches(pressure) }, pressure && !covered ? 0 : IDLE_DELAY)
}
onSearchSettled(scheduleRelease)

/** 首次加载/刷新成功后使旧快照失效；空结果同样有效，失败或取消的请求不调用。 */
export const invalidateSearchResult = (kind: Kind, source: string) => {
  const key = `${kind}_${source}`
  invalidated.add(key)
  // 与闲置保存串行：已经开始的旧快照写入必须先结束，再删除。
  releasing = releasing.catch(() => {}).then(async() => {
    try {
      await removeSearchResultCache(key)
    } catch (error) {
      console.warn('[Search] cache remove:', error instanceof Error ? error.message : error)
    }
  })
}

/** 仅保护可见的结果；短暂遮挡留出返回窗口，真正的系统内存压力不等待。 */
export const retainSearchResults = (kind?: Kind, source?: string) => {
  const key = kind ? kind + '_' + source : '*'
  holders.set(key, (holders.get(key) ?? 0) + 1)
  if (timer) clearTimeout(timer)
  timer = null
  scheduleRelease()
  let released = false
  return (covered = false) => {
    if (released) return
    released = true
    const count = holders.get(key)!
    if (count === 1) holders.delete(key)
    else holders.set(key, count - 1)
    if (timer) clearTimeout(timer)
    timer = null
    scheduleRelease(covered)
  }
}

const clearInfo = (info: ListInfo) => {
  // 重新赋值，不修改播放队列或尚未完成的调用持有的原数组。
  info.list = []
  info.key = null
  info.page = 0
  info.total = 0
  if (info.maxPage != null) info.maxPage = 0
}

export const releaseIdleSearchCaches = async(pressure = false) => {
  if (timer) clearTimeout(timer)
  timer = null
  if (pressure) {
    // 压力回收不能为即将释放的大列表再分配快照或等待写盘。
    for (const { kind, source, info } of records()) {
      if (protectedResult(kind, source) || !info.list.length || isSearchPending(kind, source)) continue
      const hasSnapshot = diskKeys.get(info.list) === info.key && !invalidated.has(`${kind}_${source}`)
      clearInfo(info)
      if (!hasSnapshot) invalidateSearchResult(kind, source)
    }
    return
  }
  releasing = releasing.catch(() => {}).then(async() => {
    for (const { kind, source, info } of records()) {
      if (protectedResult(kind, source) || !info.list.length || isSearchPending(kind, source)) continue
      const currentList = info.list
      const snapshot: Snapshot = {
        savedAt: Date.now(),
        info: { ...info, list: [...currentList] },
        maxPages: source !== 'all' ? undefined : kind === 'music' ? { ...music.maxPages } : { ...songlist.maxPages },
      }
      const key = `${kind}_${source}`
      let saved = false
      try {
        await saveSearchResultCache(key, snapshot)
        saved = true
      } catch (error) {
        console.warn('[Search] cache save:', error instanceof Error ? error.message : error)
      }
      if (info.list !== currentList || info.key !== snapshot.info.key) continue
      if (saved) { invalidated.delete(key); diskKeys.set(currentList, info.key) }
      if (protectedResult(kind, source)) continue
      clearInfo(info)
    }
  })
  return releasing
}

/** 淘汰后的同一搜索可从本地恢复所有已翻页结果，不增加音源请求。 */
export const restoreSearchResult = async(kind: Kind, source: string, text: string, signal?: AbortSignal) => {
  const cacheKey = `${kind}_${source}`
  const isInvalid = () => signal?.aborted === true || invalidated.has(cacheKey)
  const record = records().find(item => item.kind === kind && item.source === source)
  if (!record) return false
  if (!record.info.list.length) await releasing
  if (signal?.aborted) return false
  const expectedKey = (page: number) => kind === 'songlist' ? page + '__' + source + '__' + text : page + '__' + text
  let saved: Snapshot | null = null
  if (record.info.list.length) {
    if (record.info.key !== expectedKey(record.info.page)) return false
  } else {
    if (isInvalid()) return false
    saved = await getSearchResultCache<Snapshot>(cacheKey).catch(() => null)
    if (!saved || isInvalid() || record.info.list.length || !Number.isFinite(saved.savedAt) || Date.now() - saved.savedAt > DISK_TTL) return false
    if (!Array.isArray(saved.info?.list) || !saved.info.list.length || !Number.isInteger(saved.info.page) || saved.info.page < 1 || saved.info.key !== expectedKey(saved.info.page)) return false
    Object.assign(record.info, saved.info)
    diskKeys.set(record.info.list, record.info.key)
  }
  if (kind === 'music') {
    music.searchText = text
    music.source = source as typeof music.source
    if (source === 'all' && saved?.maxPages) Object.assign(music.maxPages, saved.maxPages)
  } else if (kind === 'songlist') {
    songlist.searchText = text
    songlist.source = source as typeof songlist.source
    if (source === 'all' && saved?.maxPages) Object.assign(songlist.maxPages, saved.maxPages)
  } else if (kind === 'singer') singer.searchText = text
  else album.searchText = text
  return true
}
