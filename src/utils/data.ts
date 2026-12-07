import { getData, saveData, saveDataDirect, getAllKeys, removeDataMultiple, removeDataMultipleDirect, saveDataMultiple, saveDataMultipleDirect, removeData, getDataMultiple } from '@/plugins/storage'
import { DEFAULT_SETTING, LIST_IDS, storageDataPrefix, type NAV_ID_Type } from '@/config/constant'
import { isRemovedUserList } from './legacyList'
import { throttle } from './common'
import { getSecureItem, removeSecureItem, setSecureItem } from './nativeModules/secureStorage'
import { type CachedMusicUrl } from './musicUrlCache'
import { type UpdatePreferences } from '../../shared/release'
// import { gzip, ungzip } from '@/utils/nativeModules/gzip'
// import { readFile, writeFile, temporaryDirectoryPath, unlink } from '@/utils/fs'
// import { isNotificationsEnabled, openNotificationPermissionActivity, shareText } from '@/utils/nativeModules/utils'
// import { i18n } from '@/plugins/i18n'
// import musicSdk from '@/utils/musicSdk'

const fontSizeKey = storageDataPrefix.fontSize
const themeKey = storageDataPrefix.theme
const playInfoStorageKey = storageDataPrefix.playInfo
const userListKey = storageDataPrefix.userList
const viewPrevStateKey = storageDataPrefix.viewPrevState
const listScrollPositionKey = storageDataPrefix.listScrollPosition
const listUpdateInfoKey = storageDataPrefix.listUpdateInfo
const ignoreVersionFailTipTimeKey = storageDataPrefix.ignoreVersionFailTipTimeKey
const searchSettingKey = storageDataPrefix.searchSetting
const searchHistoryListKey = storageDataPrefix.searchHistoryList
export const getSearchResultCache = async<T>(key: string) => getData<T>(storageDataPrefix.searchResultsCache + key)
export const saveSearchResultCache = async(key: string, value: unknown) => saveData(storageDataPrefix.searchResultsCache + key, value)
export const removeSearchResultCache = async(key: string) => removeData(storageDataPrefix.searchResultsCache + key)
export const getBrowseDetailCacheIndex = async() => await getData<Record<string, number>>(storageDataPrefix.browseDetailCacheIndex) ?? {}
export const saveBrowseDetailCacheIndex = async(index: Record<string, number>) => saveDataDirect(storageDataPrefix.browseDetailCacheIndex, index)
export const getBrowseDetailCache = async<T>(key: string) => getData<T>(storageDataPrefix.browseDetailCacheItem + key)
const detailCacheKeys = new Map<string, Set<string>>()
let detailKeysLoaded = false
let detailKeysLoading: Promise<void> | null = null
const rememberDetailKey = (key: string) => {
  const group = key.split('::')[0]
  let keys = detailCacheKeys.get(group)
  if (!keys) detailCacheKeys.set(group, keys = new Set())
  keys.add(key)
}
const loadDetailKeys = async() => {
  if (detailKeysLoaded) return
  if (detailKeysLoading) return detailKeysLoading
  detailKeysLoading = (async() => {
    for (const key of await getAllKeys()) {
      if (key.startsWith(storageDataPrefix.browseDetailCacheItem)) rememberDetailKey(key)
    }
    detailKeysLoaded = true
  })().finally(() => { detailKeysLoading = null })
  return detailKeysLoading
}
export const saveBrowseDetailCache = async(key: string, value: unknown) => {
  await loadDetailKeys()
  const storedKey = storageDataPrefix.browseDetailCacheItem + key
  await saveData(storedKey, value)
  rememberDetailKey(storedKey)
}
export const removeBrowseDetailCaches = async(keys: string[], { includePages = true } = {}) => {
  if (!keys.length) return
  const groups = new Set(keys.map(key => storageDataPrefix.browseDetailCacheItem + key))
  if (!includePages) {
    await removeDataMultiple([...groups])
    for (const key of groups) detailCacheKeys.get(key.split('::')[0])?.delete(key)
    return
  }
  await loadDetailKeys()
  const pages = [...groups].flatMap(key => [...(detailCacheKeys.get(key) ?? [])])
  await removeDataMultiple([...new Set([...groups, ...pages])])
  for (const group of groups) detailCacheKeys.delete(group)
}
const listPrefix = storageDataPrefix.list
const dislikeListPrefix = storageDataPrefix.dislikeList
const userApiPrefix = storageDataPrefix.userApi
const openStoragePathPrefix = storageDataPrefix.openStoragePath
const downloadTasksKey = storageDataPrefix.downloadTasks
const downloadTasksActiveKey = storageDataPrefix.downloadTasksActive
const downloadTasksHistoryKey = storageDataPrefix.downloadTasksHistory
const downloadTasksMigratedKey = storageDataPrefix.downloadTasksMigrated
const downloadPathKey = storageDataPrefix.downloadPath
const playQueueKey = storageDataPrefix.playQueue
const tempListMetaKey = storageDataPrefix.tempListMeta
const playHistoryKey = storageDataPrefix.playHistory
const qqMusicCookieKey = storageDataPrefix.qqMusicCookie
const qqMusicUserKey = storageDataPrefix.qqMusicUser
const qqMusicDeviceIdKey = storageDataPrefix.qqMusicDeviceId
const qqMusicPlaylistsKey = storageDataPrefix.qqMusicPlaylists
const qqMusicDailyRecommendKey = storageDataPrefix.qqMusicDailyRecommend
const qqMusicDailyPlaylistKey = storageDataPrefix.qqMusicDailyPlaylist
const qqMusicHeartRadarKey = storageDataPrefix.qqMusicHeartRadar
const qqMusicHeartRadarPositionKey = storageDataPrefix.qqMusicHeartRadarPosition
const qqMusicLikedSongsKey = storageDataPrefix.qqMusicLikedSongs
const qqMusicLikedSongsStaleKey = storageDataPrefix.qqMusicLikedSongsStale
const qqMusicRefreshDayKey = storageDataPrefix.qqMusicRefreshDay

/** 会跨天自动刷新的缓存：每日推荐 / 猜你喜欢 / 红心雷达 */
export type QQMusicRefreshKind = 'playlist' | 'recommend' | 'radar'
const qqMusicPlaylistSongsKey = storageDataPrefix.qqMusicPlaylistSongs
const qqMusicPlaylistSongsIndexKey = storageDataPrefix.qqMusicPlaylistSongsIndex
const qqMusicPlaylistSongsItemPrefix = storageDataPrefix.qqMusicPlaylistSongsItem
const qqMusicDailyPositionKey = storageDataPrefix.qqMusicDailyPosition
const qqMusicRecommendPlaylistsKey = storageDataPrefix.qqMusicRecommendPlaylists
const qqMusicRecommendSessionKey = storageDataPrefix.qqMusicRecommendSession

// const defaultListKey = listPrefix + 'default'
// const loveListKey = listPrefix + 'love'

// 旧列表的滚动位置和更新记录仅保留删除、覆盖清理路径，供迁移及备份导入使用。
let listPosition: LX.List.ListPositionInfo
let listUpdateInfo: LX.List.ListUpdateInfo

let searchSetting: typeof DEFAULT_SETTING['search']
let searchHistoryList: string[]

const saveListPositionThrottle = throttle(() => {
  void saveData(listScrollPositionKey, listPosition)
}, 1000)
const saveSearchSettingThrottle = throttle(() => {
  void saveData(searchSettingKey, searchSetting)
}, 1000)
const saveSearchHistoryThrottle = throttle(() => {
  void saveData(searchHistoryListKey, searchHistoryList)
}, 1000)
const saveViewPrevStateThrottle = throttle((state) => {
  void saveData(viewPrevStateKey, state)
}, 1000)

export const getFontSize = async() => (await getData<number>(fontSizeKey) ?? 1)
export const saveFontSize = async(size: number) => {
  await saveData(fontSizeKey, size)
}

export const getUserTheme = async() => (await getData<LX.Theme[]>(themeKey) ?? [])


const initPosition = async() => {
  // eslint-disable-next-line require-atomic-updates
  listPosition ??= await getData(listScrollPositionKey) ?? {}
}
export const removeListPosition = async(id: string) => {
  await initPosition()
  delete listPosition[id]
  saveListPositionThrottle()
}
export const overwriteListPosition = async(ids: string[]) => {
  await initPosition()
  const removedIds = []
  for (const id of Object.keys(listPosition)) {
    if (ids.includes(id)) continue
    removedIds.push(id)
  }
  for (const id of removedIds) delete listPosition[id]
  saveListPositionThrottle()
}

const saveListUpdateInfoThrottle = throttle(() => {
  void saveData(listUpdateInfoKey, listUpdateInfo)
}, 1000)

const initListUpdateInfo = async() => {
  // eslint-disable-next-line require-atomic-updates
  listUpdateInfo ??= await getData(listUpdateInfoKey) ?? {}
}
export const removeListUpdateInfo = async(id: string) => {
  await initListUpdateInfo()
  delete listUpdateInfo[id]
  saveListUpdateInfoThrottle()
}
export const overwriteListUpdateInfo = async(ids: string[]) => {
  await initListUpdateInfo()
  const removedIds = []
  for (const id of Object.keys(listUpdateInfo)) {
    if (ids.includes(id)) continue
    removedIds.push(id)
  }
  for (const id of removedIds) delete listUpdateInfo[id]
  saveListUpdateInfoThrottle()
}

export const getUpdatePreferences = async() => getData<UpdatePreferences>(storageDataPrefix.updatePreferences)
export const saveUpdatePreferences = async(preferences: UpdatePreferences) => saveData(storageDataPrefix.updatePreferences, preferences)

let ignoreVersionFailTipTime: number | null
export const saveIgnoreVersionFailTipTime = (time: number | null) => {
  ignoreVersionFailTipTime = time
  if (time == null) {
    void removeData(ignoreVersionFailTipTimeKey)
  } else {
    void saveData(ignoreVersionFailTipTimeKey, time)
  }
}
// 获取忽略更新的版本号
export const getIgnoreVersionFailTipTime = async() => {
  // eslint-disable-next-line require-atomic-updates
  if (ignoreVersionFailTipTime === undefined) ignoreVersionFailTipTime = (await getData<number | null>(ignoreVersionFailTipTimeKey))
  return ignoreVersionFailTipTime ?? 0
}

let openStoragePath: string | null = ''
export const saveOpenStoragePath = async(path: string) => {
  if (path) {
    openStoragePath = path
    await saveData(openStoragePathPrefix, path)
  } else {
    if (!openStoragePath) return
    openStoragePath = null
    await removeData(openStoragePathPrefix)
  }
}
// 获取上次打开的存储路径
export const getOpenStoragePath = async() => {
  if (openStoragePath === '') {
    // eslint-disable-next-line require-atomic-updates
    openStoragePath = await getData<string | null>(openStoragePathPrefix)
  }
  return openStoragePath
}

export const getSearchSetting = async() => {
  // eslint-disable-next-line require-atomic-updates
  searchSetting ??= await getData(searchSettingKey) ?? { ...DEFAULT_SETTING.search }
  return { ...searchSetting }
}
export const saveSearchSetting = async(setting: Partial<typeof DEFAULT_SETTING['search']>) => {
  if (!searchSetting) await getSearchSetting()
  let requiredSave = false
  if (setting.source && searchSetting.source != setting.source) requiredSave = true
  if (setting.type && searchSetting.type != setting.type) requiredSave = true
  if (setting.temp_source && searchSetting.temp_source != setting.temp_source) requiredSave = true

  if (!requiredSave) return
  searchSetting = Object.assign(searchSetting, setting)
  saveSearchSettingThrottle()
}

export const getSearchHistory = async() => {
  // eslint-disable-next-line require-atomic-updates
  searchHistoryList ??= await getData(searchHistoryListKey) ?? []
  return [...searchHistoryList]
}
export const saveSearchHistory = async(historyList: typeof searchHistoryList) => {
  // if (!searchHistoryList) await getSearchHistory()
  searchHistoryList = historyList
  saveSearchHistoryThrottle()
}

export const getViewPrevState = async() => {
  return (await getData<{ id: string }>(viewPrevStateKey)) ?? { ...DEFAULT_SETTING.viewPrevState }
}
export const saveViewPrevState = (state: { id: NAV_ID_Type }) => {
  saveViewPrevStateThrottle(state)
}

/**
 * 临时播放列表的来源标记。以前只在内存里，重启后就是空的，
 * 导致「每日推荐」的自动续播在重启后判断不出这是推荐队列、再也不续歌。
 */
export const getTempListMeta = async(): Promise<{ id: string }> => {
  return (await getData<{ id: string }>(tempListMetaKey)) ?? { id: '' }
}
export const saveTempListMeta = async(state: { id: string }) => {
  await saveData(tempListMetaKey, state)
}


/**
 * 获取用户列表
 */
export const getUserLists = async(): Promise<LX.List.UserListInfo[]> => {
  const rawList = await getData<LX.List.UserListInfo[]>(userListKey) ?? []
  const list = rawList.filter(info => !isRemovedUserList(info))
  if (list.length !== rawList.length) {
    // 清理是尽力而为：存储偶发失败不能把启动流程整个卡死，下次启动还会再试。
    try {
      // 连同歌曲和位置记录一起清掉，不能只删目录留下整份歌曲。
      // 旧备份可能含异常的内置 id，本地音乐和播放队列由各自模块管理。
      const protectedIds = new Set<string | null>([...Object.values(LIST_IDS), ...list.map(info => info.id)])
      const removedIds = rawList.filter(info => isRemovedUserList(info) && !protectedIds.has(info.id)).map(info => info.id)
      await removeListMusics(removedIds)
      for (const id of removedIds) {
        await removeListPosition(id)
        await removeListUpdateInfo(id)
      }
      await saveData(userListKey, list)
    } catch (error) {
      console.warn('[List] 清理旧歌单失败，先跳过:', error instanceof Error ? error.message : error)
    }
  }
  return list
}

/**
 * 保存用户列表
 * @param listInfo
 */
export const saveUserList = async(listInfo: LX.List.UserListInfo[]) => {
  await saveData(userListKey, listInfo)
}

/**
 * 获取列表内歌曲
 * @param listId 列表id
 * @returns
 */
export const getListMusics = async(listId: string): Promise<LX.Music.MusicInfo[]> => {
  const list = await getData<LX.Music.MusicInfo[]>(listPrefix + listId)
  return list ?? []
}

/**
 * 保存列表内歌曲
 * @param listData 列表数据
 */
export const saveListMusics = async(listData: Array<{ id: string, musics: LX.Music.MusicInfo[] }>) => {
  // 空数组没有可写的内容；调用方在没有任何列表可保存时会传进来
  if (!listData.length) return
  if (listData.length > 1) {
    await saveDataMultiple(listData.map(list => ([listPrefix + list.id, list.musics])))
  } else {
    const list = listData[0]
    await saveData(listPrefix + list.id, list.musics)
  }
}

/**
 * 移除歌曲列表
 * @param ids
 */
export const removeListMusics = async(ids: string[]): Promise<void> => {
  if (!ids.length) return
  if (ids.length > 1) {
    await removeDataMultiple(ids.map(id => {
      // delete global.lx.listScrollPosition[id]
      // delete global.lx.listSort[id]
      return listPrefix + id
    }))
  } else {
    await removeData(listPrefix + ids[0])
  }
  // await saveData(listSortPrefix, global.lx.listSort)
  // delaySaveListScrollPosition(global.lx.listScrollPosition)
}

export const qualitys = ['128k', '320k', 'flac', 'flac24bit']
export const hasMusicUrlByMusic = async(musicInfo: LX.Music.MusicInfo) => {
  return getDataMultiple(qualitys.map(q => `${storageDataPrefix.musicUrl}${musicInfo.id}_${q}`)).then((urls) => {
    return urls.some(([, url]) => !!url)
  })
}
export const clearMusicUrlByMusic = async(musicInfo: LX.Music.MusicInfo) => {
  await removeDataMultiple(qualitys.map(q => `${storageDataPrefix.musicUrl}${musicInfo.id}_${q}`))
}
export const getMusicUrl = async(musicInfo: LX.Music.MusicInfo, type: LX.Quality, context: string, allowQualityFallback = false) => {
  const cached = await getData<CachedMusicUrl | string>(`${storageDataPrefix.musicUrl}${musicInfo.id}_${type}`)
  // 旧字符串没有来源信息，首次使用重新取址；仍沿用原 key，避免按设置组合无限累积缓存。
  if (!cached || typeof cached !== 'object' || cached.context !== context || typeof cached.url !== 'string') return ''
  const actualQuality = cached.actualQuality ?? type
  // 只有播放明确允许降档；下载及内部精确取址不能把低档映射当作指定音质。
  if (actualQuality !== type && (!allowQualityFallback || !qualitys.includes(actualQuality) || qualitys.indexOf(actualQuality) > qualitys.indexOf(type))) return ''
  return cached.url
}
export const saveMusicUrl = async(musicInfo: LX.Music.MusicInfo, type: LX.Quality, url: string, context: string, actualQuality: LX.Quality = type) => saveData(`${storageDataPrefix.musicUrl}${musicInfo.id}_${type}`, { url, context, actualQuality } satisfies CachedMusicUrl)
export const clearMusicUrl = async(keys?: string[]) => {
  if (!keys) keys = (await getAllKeys()).filter(key => key.startsWith(storageDataPrefix.musicUrl))
  await removeDataMultiple(keys)
}
export const saveLyric = async(musicInfo: LX.Music.MusicInfo, lyricInfo: LX.Music.LyricInfo) => saveData(`${storageDataPrefix.lyric}${musicInfo.id}`, lyricInfo)
export const clearLyric = async(keys?: string[]) => {
  if (!keys) keys = (await getAllKeys()).filter(key => key.startsWith(storageDataPrefix.lyric))
  await removeDataMultiple(keys)
}
export const getPlayerLyric = async(musicInfo: LX.Music.MusicInfo): Promise<LX.Player.LyricInfo> => {
  return getDataMultiple([
    `${storageDataPrefix.lyric}${musicInfo.id}`,
    `${storageDataPrefix.lyric}${musicInfo.id}_edited`,
  ]).then(([lrcInfo, lrcInfo_edited]) => {
    const lyricInfo: LX.Music.LyricInfo = lrcInfo_edited[1] as LX.Music.LyricInfo | null ?? {
      lyric: '',
    }
    let rawLyricInfo: LX.Music.LyricInfo = lrcInfo[1] as LX.Music.LyricInfo | null ?? {
      lyric: '',
    }
    return lyricInfo.lyric ? {
      ...lyricInfo,
      rawlrcInfo: rawLyricInfo,
      isEdited: true,
    } : {
      ...rawLyricInfo,
      rawlrcInfo: rawLyricInfo,
      isEdited: false,
    }
  })
}
export const clearOtherSource = async(keys?: string[]) => {
  if (!keys) keys = (await getAllKeys()).filter(key => key.startsWith(storageDataPrefix.musicOtherSource))
  await removeDataMultiple(keys)
}

/**
 * 获取不喜欢列表信息
 * @returns 不喜欢列表信息
 */
export const getDislikeListRules = async() => {
  return await getData<string>(dislikeListPrefix) ?? ''
}
/**
 * 保存列表信息
 * @param rules 规则信息
 */
export const saveDislikeListRules = async(rules: string) => {
  await saveData(dislikeListPrefix, rules)
}

// export const clearMusicUrlAndLyric = async() => {
//   let keys = (await getAllKeys()).filter(key => key.startsWith(storageDataPrefix.musicUrl) || key.startsWith(storageDataPrefix.lyric))
//   await removeDataMultiple(keys)
// }

export const getMetaCache = async() => {
  const keys = await getAllKeys()
  const info = {
    otherSourceKeys: [] as string[],
    // musicUrlKeys: [] as string[],
    lyricKeys: [] as string[],
  }

  for (const key of keys) {
    if (key.startsWith(storageDataPrefix.musicOtherSource)) info.otherSourceKeys.push(key)
    else if (key.startsWith(storageDataPrefix.lyric)) info.lyricKeys.push(key)
  }

  return info
}

export const savePlayInfo = async(playInfo: LX.Player.SavedPlayInfo) => {
  return saveData(playInfoStorageKey, playInfo)
}
// 获取上次关闭时的当前歌曲播放信息
export const getPlayInfo = async() => {
  return getData<LX.Player.SavedPlayInfo | null>(playInfoStorageKey)
}

/** @deprecated 旧版单 key，仅用于迁移读取/删除 */
export const getDownloadTasks = async(): Promise<LX.Download.DownloadTask[]> => {
  return await getData<LX.Download.DownloadTask[]>(downloadTasksKey) ?? []
}

/** @deprecated 旧版单 key，仅用于迁移读取/删除 */
export const removeDownloadTasks = async() => removeData(downloadTasksKey)

// 活跃下载按任务保存。只缓存轻量 ID 索引；状态变化不再序列化整表歌曲元数据。
let downloadActiveIds: string[] | null | undefined
let downloadActiveIdSet = new Set<string>()
let downloadActiveOperations: Promise<void> = Promise.resolve()
let downloadActiveOrphansPruned = false
let downloadActiveLegacyRemoved = false
const activeTaskKey = (id: string) => storageDataPrefix.downloadActiveItem + encodeURIComponent(id)
const withDownloadActiveStorage = async<T>(work: () => Promise<T>): Promise<T> => {
  const result = downloadActiveOperations.then(work)
  downloadActiveOperations = result.then(() => {}, () => {})
  return result
}
const loadDownloadActiveIds = async() => {
  if (downloadActiveIds !== undefined) return downloadActiveIds
  const index = await getData<{ v: number, ids: string[] }>(storageDataPrefix.downloadActiveIndex)
  if (index == null) {
    // JSON 损坏在通用存储层返回 null；已存在的损坏索引不能当成首次迁移。
    if ((await getAllKeys()).includes(storageDataPrefix.downloadActiveIndex)) throw new Error('Invalid active download index')
    // 所有入口都经 withDownloadActiveStorage 串行调用。
    // eslint-disable-next-line require-atomic-updates
    downloadActiveIds = null
  } else {
    if (index.v !== 1 || !Array.isArray(index.ids) || !index.ids.every(id => typeof id === 'string') || new Set(index.ids).size !== index.ids.length) {
      throw new Error('Invalid active download index')
    }
    // eslint-disable-next-line require-atomic-updates
    downloadActiveIds = index.ids
    downloadActiveIdSet = new Set(index.ids)
  }
  return downloadActiveIds
}
const removeActiveLegacy = async() => {
  if (downloadActiveLegacyRemoved) return
  try {
    await removeData(downloadTasksActiveKey)
    // withDownloadActiveStorage 保证旧数据清理不会并发执行。
    // eslint-disable-next-line require-atomic-updates
    downloadActiveLegacyRemoved = true
  } catch (error) { console.warn('[Download] legacy active cleanup:', error) }
}

export const getDownloadActiveTasks = async(): Promise<LX.Download.DownloadTask[]> => withDownloadActiveStorage(async() => {
  const ids = await loadDownloadActiveIds()
  if (ids === null) {
    // 首次成功保存会将旧数组和新索引/记录一起迁移，失败时旧数组仍可恢复。
    const legacy = await getData<LX.Download.DownloadTask[]>(downloadTasksActiveKey)
    if (legacy != null && !Array.isArray(legacy)) throw new Error('Invalid legacy active downloads')
    return legacy ?? []
  }
  const tasks: LX.Download.DownloadTask[] = []
  for (let offset = 0; offset < ids.length; offset += 100) {
    const page = ids.slice(offset, offset + 100)
    const records = await getDataMultiple(page.map(activeTaskKey))
    records.forEach(([, value], index) => {
      const task = value as LX.Download.DownloadTask | null
      if (!task || task.id !== page[index]) throw new Error('Missing or invalid active download: ' + page[index])
      tasks.push(task)
    })
  }
  if (!downloadActiveOrphansPruned) {
    try {
      const keep = new Set(ids.map(activeTaskKey))
      const orphans = (await getAllKeys()).filter(key => key.startsWith(storageDataPrefix.downloadActiveItem) && !keep.has(key))
      if (orphans.length) await removeDataMultiple(orphans)
      // 扫描、删除和后续保存共用同一条队列。
      // eslint-disable-next-line require-atomic-updates
      downloadActiveOrphansPruned = true
    } catch (error) { console.warn('[Download] orphan active cleanup:', error) }
  }
  await removeActiveLegacy()
  return tasks
})

/** changedIds 省略表示完整替换；运行中只保存脏任务，成员变化与新记录原子提交。 */
export const saveDownloadActiveTasks = async(tasks: LX.Download.DownloadTask[], changedIds?: ReadonlySet<string>) => withDownloadActiveStorage(async() => {
  const previous = await loadDownloadActiveIds()
  const ids = tasks.map(task => task.id)
  const indexChanged = previous === null || previous.length !== ids.length || previous.some((id, index) => id !== ids[index])
  const records: Array<[string, unknown]> = tasks
    .filter(task => previous === null || !changedIds || changedIds.has(task.id) || !downloadActiveIdSet.has(task.id))
    .map(task => [activeTaskKey(task.id), task])
  if (indexChanged) records.push([storageDataPrefix.downloadActiveIndex, { v: 1, ids }])
  // saveDataMultiple 在同一原生事务写入索引、完整记录和必要分片。
  // 保存失败前不改变内存索引，也不删除旧记录。
  if (records.length) await saveDataMultiple(records)
  if (indexChanged) {
    downloadActiveIds = ids
    downloadActiveIdSet = new Set(ids)
    const removed = previous?.filter(id => !downloadActiveIdSet.has(id)).map(activeTaskKey) ?? []
    if (removed.length) {
      try { await removeDataMultiple(removed) } catch (error) {
        downloadActiveOrphansPruned = false
        console.warn('[Download] removed active cleanup:', error)
      }
    }
  }
  await removeActiveLegacy()
})

export const getDownloadHistory = async(): Promise<LX.Download.DownloadHistoryItem[]> => {
  return await getData<LX.Download.DownloadHistoryItem[]>(downloadTasksHistoryKey) ?? []
}

export const saveDownloadHistory = async(history: LX.Download.DownloadHistoryItem[]) => {
  await saveData(downloadTasksHistoryKey, history)
}

export const removeLegacyDownloadHistory = async() => removeData(downloadTasksHistoryKey)
export const getDownloadHistoryMigrated = async() => (await getData<boolean>(storageDataPrefix.downloadHistoryMigrated)) === true
export const saveDownloadHistoryMigrated = async() => saveDataDirect(storageDataPrefix.downloadHistoryMigrated, true)
export const getDownloadHistoryKeys = async() => (await getAllKeys()).filter(key => key.startsWith(storageDataPrefix.downloadHistoryItem))
export const getDownloadHistoryItems = async(keys: string[]) => getDataMultiple(keys)
export const saveDownloadHistoryItems = async(items: Array<[string, LX.Download.DownloadHistoryItem]>) => saveDataMultipleDirect(items)
export const removeDownloadHistoryItems = async(keys: string[]) => removeDataMultipleDirect(keys)

export const getDownloadTasksMigrated = async() =>
  (await getData<boolean>(downloadTasksMigratedKey)) === true
export const saveDownloadTasksMigrated = async() => saveDataDirect(downloadTasksMigratedKey, true)

export interface DownloadCleanupRecord {
  kind: 'remove' | 'files'
  deleteFile: boolean
  targets: Array<{ id: string, nativeId?: string, filePath?: string, stop?: boolean }>
}
const downloadCleanupPrefix = '@download_cleanup__'
export const getDownloadCleanupRecords = async(): Promise<Array<[string, DownloadCleanupRecord]>> => {
  const keys = (await getAllKeys()).filter(key => key.startsWith(downloadCleanupPrefix))
  const records = await getDataMultiple(keys)
  return records.map(([key, raw]) => {
    const value = raw as DownloadCleanupRecord | null
    if (!value || (value.kind !== 'remove' && value.kind !== 'files') || typeof value.deleteFile !== 'boolean' || !Array.isArray(value.targets) ||
      !value.targets.every(target => target && typeof target.id === 'string' && (target.filePath == null || typeof target.filePath === 'string') &&
        (target.nativeId == null || typeof target.nativeId === 'string') && (target.stop == null || typeof target.stop === 'boolean'))) {
      throw new Error('Invalid download cleanup record: ' + key)
    }
    return [key, value]
  })
}
export const saveDownloadCleanupRecord = async(key: string, record: DownloadCleanupRecord) => saveData(key, record)
export const removeDownloadCleanupRecord = async(key: string) => removeData(key)
export const getDownloadCleanupKey = (id: string) => downloadCleanupPrefix + id

export const getDownloadPath = async(): Promise<LX.Download.DownloadDirectory | null> => {
  const value = await getData<LX.Download.DownloadDirectory | string>(downloadPathKey)
  if (!value) return null
  return typeof value == 'string' ? { uri: value, name: value } : value
}

export const saveDownloadPath = async(path: LX.Download.DownloadDirectory) => saveData(downloadPathKey, path)

interface PlayQueueWrite {
  queue: LX.Player.PlayQueueItem[]
  promise: Promise<void>
  resolve: () => void
  reject: (error: unknown) => void
}
let pendingPlayQueueWrite: PlayQueueWrite | null = null
let activePlayQueueWrite: PlayQueueWrite | null = null
const finishPlayQueueWrite = (write: PlayQueueWrite) => {
  if (activePlayQueueWrite === write) activePlayQueueWrite = null
}
const flushPlayQueueWrites = async() => {
  if (activePlayQueueWrite) return
  while (pendingPlayQueueWrite) {
    const write = activePlayQueueWrite = pendingPlayQueueWrite
    pendingPlayQueueWrite = null
    try {
      await saveData(playQueueKey, write.queue)
      write.resolve()
    } catch (error) {
      write.reject(error)
    } finally {
      finishPlayQueueWrite(write)
    }
  }
}
export const getPlayQueue = async() => {
  await (pendingPlayQueueWrite ?? activePlayQueueWrite)?.promise
  return await getData<LX.Player.PlayQueueItem[]>(playQueueKey) ?? []
}
export const savePlayQueue = async(queue: LX.Player.PlayQueueItem[]) => {
  // 当前写入不可替换；尚未开始的完整快照只保留最新一份。
  const snapshot = queue.map(item => ({ ...item }))
  if (pendingPlayQueueWrite) {
    pendingPlayQueueWrite.queue = snapshot
    return pendingPlayQueueWrite.promise
  }
  let resolvePromise!: () => void
  let rejectPromise!: (error: unknown) => void
  const promise = new Promise<void>((resolve, reject) => { resolvePromise = resolve; rejectPromise = reject })
  pendingPlayQueueWrite = { queue: snapshot, promise, resolve: resolvePromise, reject: rejectPromise }
  void flushPlayQueueWrites()
  return promise
}

// 播放历史在内存里留一份：每次切歌都要更新它，而整份（最多 300 首、几百 KB）的
// JSON 解析 + 序列化不该每首歌都做一遍。读取以内存为准，落盘节流到 1 秒一次
// （节流函数的实现会带着最后一次参数触发，所以不会丢最终状态）。
// 所有读写都走下面这三个函数，没有别处直接碰这个 key。
let playHistoryCache: LX.Player.PlayHistoryItem[] | null = null
let playHistoryLoading: Promise<LX.Player.PlayHistoryItem[]> | null = null
let playHistoryRevision = 0
let retainLoadedPlayHistory = false
interface PlayHistorySummary {
  v: 1
  count: number
  qqSeed: { id: string, name: string } | null
}
const playHistorySummaryKey = playHistoryKey + '_summary'
let playHistorySummary: PlayHistorySummary | null = null
let playHistorySummaryLoading: Promise<PlayHistorySummary> | null = null
let playHistorySummarySaving: Promise<void> | null = null
let playHistorySummaryNeedsMigration = false
let playHistoryDirty = false
let playHistorySaveFailed = false
let playHistoryWriting = false
let playHistoryWriteDue = false
const summarizePlayHistory = (history: LX.Player.PlayHistoryItem[]): PlayHistorySummary => {
  let qqSeed: PlayHistorySummary['qqSeed'] = null
  for (const item of history) {
    if (!item?.musicInfo || typeof item.musicInfo !== 'object') continue
    const info = 'metadata' in item.musicInfo ? item.musicInfo.metadata?.musicInfo : item.musicInfo
    if (!info || info.source !== 'tx' || !info.meta?.id) continue
    qqSeed = { id: String(info.meta.id), name: typeof info.name === 'string' ? info.name : '' }
    break
  }
  return { v: 1, count: history.length, qqSeed }
}
const isPlayHistorySummary = (value: unknown): value is PlayHistorySummary => {
  if (!value || typeof value !== 'object') return false
  const summary = value as Partial<PlayHistorySummary>
  return summary.v === 1 && Number.isSafeInteger(summary.count) && summary.count! >= 0 &&
    (summary.qqSeed === null || (summary.count! > 0 && typeof summary.qqSeed?.id === 'string' && !!summary.qqSeed.id && typeof summary.qqSeed.name === 'string'))
}
const migratePlayHistorySummary = () => {
  if (!playHistorySummaryNeedsMigration || playHistoryDirty || playHistorySummarySaving !== null || playHistorySummary === null) return
  const revision = playHistoryRevision
  const saving = saveData(playHistorySummaryKey, playHistorySummary).then(() => {
    if (revision === playHistoryRevision) playHistorySummaryNeedsMigration = false
  }).catch(error => {
    console.warn('[PlayHistory] summary migration failed:', error)
  }).finally(() => {
    if (playHistorySummarySaving === saving) playHistorySummarySaving = null
  })
  playHistorySummarySaving = saving
}
const finishPlayHistoryWrite = (revision: number, saved: boolean) => {
  if (revision !== playHistoryRevision) return
  if (saved) playHistoryDirty = false
  playHistorySaveFailed = !saved
}
const flushPlayHistoryWrites = async() => {
  if (playHistoryWriting) return
  playHistoryWriting = true
  try {
    while (playHistoryWriteDue) {
      playHistoryWriteDue = false
      if (!playHistoryCache || !playHistoryDirty || playHistorySaveFailed) continue
      const revision = playHistoryRevision
      const snapshot = [...playHistoryCache]
      try {
        // 正文和轻量索引共用一个原生事务；失败不能留下新 count 对着旧正文。
        await saveDataMultiple([[playHistoryKey, snapshot], [playHistorySummaryKey, summarizePlayHistory(snapshot)]])
        finishPlayHistoryWrite(revision, true)
      } catch (error) {
        finishPlayHistoryWrite(revision, false)
        console.warn('[PlayHistory] save failed:', error)
      }
    }
  } finally {
    playHistoryWriting = false
  }
}
const savePlayHistoryThrottled = throttle(() => {
  // 排队时只留一个信号；真正获得写入权时再快照最新记录。
  playHistoryWriteDue = true
  void flushPlayHistoryWrites()
}, 1000)
const retryPlayHistorySave = () => {
  if (!playHistorySaveFailed || !playHistoryCache) return
  playHistorySaveFailed = false
  savePlayHistoryThrottled()
}
const readPlayHistory = async(retain: boolean) => {
  retryPlayHistorySave()
  if (playHistoryCache) return playHistoryCache
  if (retain) retainLoadedPlayHistory = true
  if (playHistoryLoading) return playHistoryLoading
  const revision = playHistoryRevision
  const loading = getData<LX.Player.PlayHistoryItem[]>(playHistoryKey).then(history => {
    // 首页和历史页共用一次读盘；迟到的旧快照不能覆盖刚记录的新歌曲。
    if (revision === playHistoryRevision) {
      if (retainLoadedPlayHistory) playHistoryCache = history ?? []
      if (!playHistorySummary) {
        playHistorySummary = summarizePlayHistory(history ?? [])
        playHistorySummaryNeedsMigration = true
      }
    }
    return playHistoryCache ?? history ?? []
  }).finally(() => {
    if (playHistoryLoading === loading) {
      playHistoryLoading = null
      retainLoadedPlayHistory = false
    }
  })
  playHistoryLoading = loading
  return loading
}
export const getPlayHistory = async() => readPlayHistory(true)
const getPlayHistorySummary = async(): Promise<PlayHistorySummary> => {
  retryPlayHistorySave()
  if (playHistorySummary) {
    migratePlayHistorySummary()
    return playHistorySummary
  }
  if (playHistorySummaryLoading) return playHistorySummaryLoading
  const revision = playHistoryRevision
  const loading = getData<unknown>(playHistorySummaryKey).then(async(saved) => {
    if (revision !== playHistoryRevision && playHistorySummary) return playHistorySummary
    if (isPlayHistorySummary(saved)) {
      playHistorySummary = saved
      playHistorySummaryNeedsMigration = false
      return saved
    }
    const history = await readPlayHistory(false)
    if (!playHistorySummary) playHistorySummary = summarizePlayHistory(history)
    migratePlayHistorySummary()
    return playHistorySummary
  }).finally(() => {
    if (playHistorySummaryLoading === loading) playHistorySummaryLoading = null
  })
  playHistorySummaryLoading = loading
  return loading
}
export const getPlayHistoryCount = async() => (await getPlayHistorySummary()).count
export const getPlayHistoryQQSeed = async() => {
  const seed = (await getPlayHistorySummary()).qqSeed
  return seed ? { ...seed } : null
}
export const savePlayHistory = async(history: LX.Player.PlayHistoryItem[]) => {
  playHistoryRevision++
  playHistoryCache = history
  playHistorySummary = summarizePlayHistory(history)
  playHistorySummaryNeedsMigration = false
  playHistoryDirty = true
  playHistorySaveFailed = false
  savePlayHistoryThrottled()
}
export const getQQMusicCookie = async() => {
  const cookie = await getSecureItem(qqMusicCookieKey)
  if (cookie) return cookie
  const legacyCookie = await getData<string>(qqMusicCookieKey)
  if (!legacyCookie) return null
  await setSecureItem(qqMusicCookieKey, legacyCookie)
  await removeData(qqMusicCookieKey)
  return legacyCookie
}
export const saveQQMusicCookie = async(cookie: string) => {
  await setSecureItem(qqMusicCookieKey, cookie)
  await removeData(qqMusicCookieKey)
}
export const removeQQMusicCookie = async() => {
  await removeSecureItem(qqMusicCookieKey)
  await removeData(qqMusicCookieKey)
}
export const getQQMusicUser = async() => getData<LX.QQMusic.UserInfo>(qqMusicUserKey)
export const saveQQMusicUser = async(user: LX.QQMusic.UserInfo | null) => user ? saveData(qqMusicUserKey, user) : removeData(qqMusicUserKey)
export const getQQMusicDeviceId = async() => getData<string>(qqMusicDeviceIdKey)
export const saveQQMusicDeviceId = async(id: string) => saveDataDirect(qqMusicDeviceIdKey, id)

// 歌单与每日推荐都缓存到本地：进页面直接显示、点击即播，不产生网络请求，
// 只有用户手动刷新时才重新拉取。因此缓存里没有时间戳，也就没有过期逻辑。
export const getQQMusicPlaylistsCache = async() => await getData<LX.QQMusic.PlaylistInfo[]>(qqMusicPlaylistsKey) ?? []
export const saveQQMusicPlaylistsCache = async(list: LX.QQMusic.PlaylistInfo[]) => saveData(qqMusicPlaylistsKey, list)
export const removeQQMusicPlaylistsCache = async() => removeData(qqMusicPlaylistsKey)
export const getQQMusicDailyPosition = async() => await getData<{ songId: string, savedAt: number }>(qqMusicDailyPositionKey) ?? null
export const saveQQMusicDailyPosition = async(position: { songId: string, savedAt: number }) => saveData(qqMusicDailyPositionKey, position)
export const removeQQMusicDailyPosition = async() => removeData(qqMusicDailyPositionKey)
/** @deprecated 旧版单 key，仅用于迁移读取/删除 */
export const getQQMusicPlaylistSongsCache = async() => await getData<Record<string, { songs: LX.Music.MusicInfoOnline[], savedAt: number }>>(qqMusicPlaylistSongsKey) ?? {}
/** @deprecated 旧版单 key，仅用于迁移读取/删除 */
export const removeQQMusicPlaylistSongsCache = async() => removeData(qqMusicPlaylistSongsKey)

// 歌单歌曲缓存：轻量索引 + 每个歌单独立 key。索引很小，用原子直写
export type QQMusicPlaylistSongsIndex = Record<string, { savedAt: number, count: number }>
export interface QQMusicPlaylistSongsItem {
  savedAt: number
  songs: LX.Music.MusicInfoOnline[]
}

export const getQQMusicPlaylistSongsIndex = async() =>
  await getData<QQMusicPlaylistSongsIndex>(qqMusicPlaylistSongsIndexKey)
export const saveQQMusicPlaylistSongsIndex = async(index: QQMusicPlaylistSongsIndex) =>
  saveDataDirect(qqMusicPlaylistSongsIndexKey, index)
export const getQQMusicPlaylistSongsItemKey = (id: string) => qqMusicPlaylistSongsItemPrefix + id
export const getQQMusicPlaylistSongsItemPrefix = () => qqMusicPlaylistSongsItemPrefix
export const getQQMusicPlaylistSongsItem = async(id: string) =>
  await getData<QQMusicPlaylistSongsItem>(getQQMusicPlaylistSongsItemKey(id))
export const saveQQMusicPlaylistSongsItem = async(id: string, item: QQMusicPlaylistSongsItem) =>
  saveData(getQQMusicPlaylistSongsItemKey(id), item)
export const removeQQMusicPlaylistSongsItem = async(id: string) =>
  removeData(getQQMusicPlaylistSongsItemKey(id))
export const getQQMusicPlaylistSongsItemKeys = async() =>
  (await getAllKeys()).filter(key => key.startsWith(qqMusicPlaylistSongsItemPrefix))
/** 删除索引和旧 key；用于换号/清空，尽量放在一次 multiRemove 里 */
export const removeQQMusicPlaylistSongsIndexAndLegacy = async() =>
  removeDataMultiple([qqMusicPlaylistSongsIndexKey, qqMusicPlaylistSongsKey])
export const removeQQMusicPlaylistSongsItems = async(keys?: string[]) => {
  const target = keys ?? await getQQMusicPlaylistSongsItemKeys()
  if (target.length) await removeDataMultiple(target)
}
export const getQQMusicLikedSongsCache = async() => await getData<LX.Music.MusicInfoOnline[]>(qqMusicLikedSongsKey) ?? []
export const saveQQMusicLikedSongsCache = async(list: LX.Music.MusicInfoOnline[]) => saveData(qqMusicLikedSongsKey, list)
export const removeQQMusicLikedSongsCache = async() => removeData(qqMusicLikedSongsKey)
/** 「我喜欢」缓存被本地改过、还没跟服务端核对过。true 时下次打开那个歌单会先重拉 */
export const getQQMusicLikedSongsStale = async() => await getData<boolean>(qqMusicLikedSongsStaleKey) ?? false
export const saveQQMusicLikedSongsStale = async(stale: boolean) => saveData(qqMusicLikedSongsStaleKey, stale)
export const removeQQMusicLikedSongsStale = async() => removeData(qqMusicLikedSongsStaleKey)
export const getQQMusicDailyPlaylistCache = async() => await getData<LX.Music.MusicInfoOnline[]>(qqMusicDailyPlaylistKey) ?? []
export const saveQQMusicDailyPlaylistCache = async(list: LX.Music.MusicInfoOnline[]) => saveData(qqMusicDailyPlaylistKey, list)
export const removeQQMusicDailyPlaylistCache = async() => removeData(qqMusicDailyPlaylistKey)
export const getQQMusicDailyRecommendCache = async() => await getData<LX.Music.MusicInfoOnline[]>(qqMusicDailyRecommendKey) ?? []
export const saveQQMusicDailyRecommendCache = async(list: LX.Music.MusicInfoOnline[]) => saveData(qqMusicDailyRecommendKey, list)
export const removeQQMusicDailyRecommendCache = async() => removeData(qqMusicDailyRecommendKey)
export const getQQMusicHeartRadarCache = async() => await getData<LX.Music.MusicInfoOnline[]>(qqMusicHeartRadarKey) ?? []
export const saveQQMusicHeartRadarCache = async(list: LX.Music.MusicInfoOnline[]) => saveData(qqMusicHeartRadarKey, list)
export const removeQQMusicHeartRadarCache = async() => removeData(qqMusicHeartRadarKey)
export const getQQMusicHeartRadarPosition = async() => await getData<{ songId: string, savedAt: number }>(qqMusicHeartRadarPositionKey) ?? null
export const saveQQMusicHeartRadarPosition = async(position: { songId: string, savedAt: number }) => saveData(qqMusicHeartRadarPositionKey, position)
export const removeQQMusicHeartRadarPosition = async() => removeData(qqMusicHeartRadarPositionKey)

/** 每日推荐/猜你喜欢/红心雷达那几份缓存最后一次刷新是哪天（本地日期字符串）。没刷过就是 undefined */
export const getQQMusicRefreshDay = async(kind: QQMusicRefreshKind) =>
  (await getData<Record<string, string>>(qqMusicRefreshDayKey))?.[kind]
// 「哪天刷过」是一整条记录，两份缓存可能同时写入（比如下拉刷新和自动刷新撞上）。
// 串行化，避免读-改-写互相覆盖（同 core/player/playHistory 的 writeQueue）
let refreshDayQueue = Promise.resolve()
/** 记下「这份缓存是今天刷的」。内容拉成功之后调用 */
export const saveQQMusicRefreshDay = async(kind: QQMusicRefreshKind) => {
  refreshDayQueue = refreshDayQueue.catch(() => {}).then(async() => {
    const days = (await getData<Record<string, string>>(qqMusicRefreshDayKey)) ?? {}
    days[kind] = new Date().toDateString()
    await saveData(qqMusicRefreshDayKey, days)
  })
  await refreshDayQueue
}
export const removeQQMusicRefreshDay = async() => removeData(qqMusicRefreshDayKey)
export const getQQMusicRecommendPlaylistsCache = async() => await getData<LX.QQMusic.RecommendPlaylistCache>(qqMusicRecommendPlaylistsKey) ?? null
export const saveQQMusicRecommendPlaylistsCache = async(cache: LX.QQMusic.RecommendPlaylistCache) => saveData(qqMusicRecommendPlaylistsKey, cache)
export const removeQQMusicRecommendPlaylistsCache = async() => removeData(qqMusicRecommendPlaylistsKey)

// 每日推荐的播放存档：切走时存，再点「每日推荐」时续。跨天作废由
// core/qqMusicRecommendSession 判断，这里只负责读写。
export const getQQMusicRecommendSession = async() => await getData<LX.QQMusic.RecommendSession>(qqMusicRecommendSessionKey) ?? null
export const saveQQMusicRecommendSession = async(session: LX.QQMusic.RecommendSession) => saveData(qqMusicRecommendSessionKey, session)
export const removeQQMusicRecommendSession = async() => removeData(qqMusicRecommendSessionKey)

let userApis: LX.UserApi.UserApiInfo[] = []
export const getUserApiList = async(): Promise<LX.UserApi.UserApiInfo[]> => {
  userApis = await getData<LX.UserApi.UserApiInfo[]>(userApiPrefix) ?? []

  // 移除 1.7.1 及之前版本的脚本数据被意外存储到列表中的问题
  let updated = false
  for (const info of userApis) {
    if ((info as LX.UserApi.UserApiInfo & { script?: string }).script != null) {
      delete (info as LX.UserApi.UserApiInfo & { script?: string }).script
      updated = true
    }
  }
  if (updated) void saveData(userApiPrefix, userApis)

  return [...userApis]
}
export const getUserApiScript = async(id: string): Promise<string> => {
  const script = await getData<string>(`${userApiPrefix}${id}`) ?? ''
  return script
}

const INFO_NAMES = {
  name: 24,
  description: 36,
  author: 56,
  homepage: 1024,
  version: 36,
} as const
type INFO_NAMES_Type = typeof INFO_NAMES
const matchInfo = (scriptInfo: string) => {
  const infoArr = scriptInfo.split(/\r?\n/)
  const rxp = /^\s?\*\s?@(\w+)\s(.+)$/
  const infos: Partial<Record<keyof typeof INFO_NAMES, string>> = {}
  for (const info of infoArr) {
    const result = rxp.exec(info)
    if (!result) continue
    const key = result[1] as keyof typeof INFO_NAMES
    if (INFO_NAMES[key] == null) continue
    infos[key] = result[2].trim()
  }

  for (const [key, len] of Object.entries(INFO_NAMES) as Array<{ [K in keyof INFO_NAMES_Type]: [K, INFO_NAMES_Type[K]] }[keyof INFO_NAMES_Type]>) {
    infos[key] ||= ''
    if (infos[key] == null) infos[key] = ''
    else if (infos[key].length > len) infos[key] = infos[key].substring(0, len) + '...'
  }

  return infos as Record<keyof typeof INFO_NAMES, string>
}
export const addUserApi = async(script: string): Promise<LX.UserApi.UserApiInfo> => {
  const result = /^\/\*[\S|\s]+?\*\//.exec(script)
  if (!result) throw new Error(global.i18n.t('user_api_add_failed_tip'))

  let scriptInfo = matchInfo(result[0])

  scriptInfo.name ||= `user_api_${new Date().toLocaleString()}`
  const apiInfo: LX.UserApi.UserApiInfo = {
    id: `user_api_${Math.random().toString().substring(2, 5)}_${Date.now()}`,
    ...scriptInfo,
    allowShowUpdateAlert: true,
  }
  userApis.push(apiInfo)
  await saveDataMultiple([
    [userApiPrefix, userApis],
    [`${userApiPrefix}${apiInfo.id}`, script],
  ])
  return apiInfo
}
export const removeUserApi = async(ids: string[]) => {
  if (!userApis) return []
  const _ids: string[] = []
  for (let index = userApis.length - 1; index > -1; index--) {
    if (ids.includes(userApis[index].id)) {
      _ids.push(`${userApiPrefix}${userApis[index].id}`)
      userApis.splice(index, 1)
      ids.splice(index, 1)
    }
  }
  await saveData(userApiPrefix, userApis)
  if (_ids.length) await removeDataMultiple(_ids)
  return [...userApis]
}
export const setUserApiAllowShowUpdateAlert = async(id: string, enable: boolean) => {
  const targetApi = userApis?.find(api => api.id == id)
  if (!targetApi) return
  targetApi.allowShowUpdateAlert = enable
  await saveData(userApiPrefix, userApis)
}
