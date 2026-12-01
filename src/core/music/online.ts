import {
  saveLyric,
  saveMusicUrl,
  getMusicUrl as getStoreMusicUrl,
} from '@/utils/data'
import { updateListMusics } from '@/core/list'
import settingState from '@/store/setting/state'
import { isMusicUrlFailed, prepareMusicUrl, type ValidateMusicUrl } from './sourcePriority'
import { isRequestCancelled, requestMsg } from '@/utils/message'
import { getQQMusicPlaybackMembership } from '@/core/qqMusic'
import { getMusicUrlCacheContext } from '@/utils/musicUrlCache'
import { playbackLog, type PlaybackLogContext } from '@/utils/playbackLog'
import { throwIfAborted } from '@/utils/abort'
import { waitForPromise } from '@/utils/abortable'

import {
  buildLyricInfo,
  getPlayQuality,
  handleGetOnlineLyricInfo,
  handleGetOnlineMusicUrl,
  handleGetOnlinePicUrl,
  getCachedLyricInfo,
  isLyricCacheStale,
} from './utils'


export const getMusicUrl = async({ musicInfo, quality, isRefresh, allowToggleSource = true, onToggleSource = () => {}, urlSourceOrder, onCancel, validateUrl, rejectedUrls, cacheContext, trace, expectedMusicInfo = musicInfo }: {
  musicInfo: LX.Music.MusicInfoOnline
  quality?: LX.Quality
  isRefresh: boolean
  allowToggleSource?: boolean
  onToggleSource?: (musicInfo?: LX.Music.MusicInfoOnline) => void
  /** 两条链的先后，见 core/music/utils.ts。不传按播放设置走 */
  urlSourceOrder?: LX.Music.UrlSourceOrder
  onCancel?: (cancel: () => void) => void
  validateUrl?: ValidateMusicUrl
  rejectedUrls?: ReadonlySet<string>
  cacheContext?: string
  trace?: PlaybackLogContext
  expectedMusicInfo?: LX.Music.MusicInfo
}): Promise<string> => {
  let cancelled = false
  let currentCancel: (() => void) | undefined
  onCancel?.(() => { cancelled = true; currentCancel?.() })
  const assertActive = () => { if (cancelled) throw new Error(requestMsg.cancelRequest) }
  const registerCancel = (cancel: () => void) => {
    currentCancel = cancel
    if (cancelled) cancel()
  }
  assertActive()
  // if (!musicInfo._types[type]) {
  //   // 兼容旧版酷我源搜索列表过滤128k音质的bug
  //   if (!(musicInfo.source == 'kw' && type == '128k')) throw new Error('该歌曲没有可播放的音频')

  //   // return Promise.reject(new Error('该歌曲没有可播放的音频'))
  // }
  const targetQuality = quality ?? getPlayQuality(settingState.setting['player.playQuality'], musicInfo)
  const accountFirst = urlSourceOrder ? urlSourceOrder === 'accountFirst' : settingState.setting['player.urlSource'] !== 'source'
  // 先刷新账号优先播放的上下文，否则续费后仍可能一直命中上次的 128k 映射。
  if (accountFirst && musicInfo.source === 'tx' && quality == null && targetQuality !== '128k') {
    const controller = new AbortController()
    registerCancel(() => { controller.abort() })
    await getQQMusicPlaybackMembership(controller.signal)
    assertActive()
  }
  cacheContext ??= getMusicUrlCacheContext(settingState.setting, urlSourceOrder)
  playbackLog('url.cache_lookup', () => ({ ...trace, musicId: musicInfo.id, quality: targetQuality }))
  const cachedUrl = await getStoreMusicUrl(musicInfo, targetQuality, cacheContext, quality == null)
  assertActive()
  if (cachedUrl && !isRefresh && !isMusicUrlFailed(cachedUrl) && !rejectedUrls?.has(cachedUrl)) {
    try {
      playbackLog('url.cache_validate', { ...trace, musicId: musicInfo.id })
      const url = await prepareMusicUrl(musicInfo, cachedUrl, assertActive, { preferCompleteCache: true, onCancel: registerCancel, trace, expectedMusicInfo, validateUrl, rejectedUrls })
      assertActive()
      playbackLog('url.cache_hit', () => ({ ...trace, musicId: musicInfo.id, url }))
      return url
    } catch (error) {
      playbackLog('url.cache_rejected', () => ({ ...trace, error }))
      assertActive()
      if (isRequestCancelled(error)) throw error
    }
  }

  playbackLog('url.cache_miss', () => ({ ...trace, musicId: musicInfo.id, isRefresh }))
  return handleGetOnlineMusicUrl({ musicInfo, quality, onToggleSource, isRefresh, allowToggleSource, urlSourceOrder, onCancel: registerCancel, validateUrl, rejectedUrls, cacheContext, trace, expectedMusicInfo }).then(({ url, sourceUrl = url, quality: actualQuality, musicInfo: targetMusicInfo, isFromCache }) => {
    assertActive()
    playbackLog('url.resolved', () => ({ ...trace, musicId: musicInfo.id, actualMusicId: targetMusicInfo.id, quality: actualQuality, url, isFromCache }))
    if (cacheContext !== getMusicUrlCacheContext(settingState.setting, urlSourceOrder)) return url
    if (targetMusicInfo.id != musicInfo.id && !isFromCache) void saveMusicUrl(targetMusicInfo, actualQuality, sourceUrl, cacheContext).catch(() => {})
    void saveMusicUrl(musicInfo, actualQuality, sourceUrl, cacheContext).catch(() => {})
    // 记住这一档播放请求实际选中的降档结果，复播不再重复账号取票/脚本请求。
    // 元数据保留实际音质，显式指定音质的下载仍须重新取到符合要求的链接。
    if (actualQuality !== targetQuality) void saveMusicUrl(musicInfo, targetQuality, sourceUrl, cacheContext, actualQuality).catch(() => {})
    return url
  })
}

export const getPicUrl = async({ musicInfo, listId, isRefresh, allowToggleSource = true, onToggleSource = () => {}, signal }: {
  musicInfo: LX.Music.MusicInfoOnline
  listId?: string | null
  isRefresh: boolean
  allowToggleSource?: boolean
  onToggleSource?: (musicInfo?: LX.Music.MusicInfoOnline) => void
  signal?: AbortSignal
}): Promise<string> => {
  throwIfAborted(signal)
  if (musicInfo.meta.picUrl && !isRefresh) return musicInfo.meta.picUrl
  return handleGetOnlinePicUrl({ musicInfo, onToggleSource, isRefresh, allowToggleSource, signal }).then(({ url, musicInfo: targetMusicInfo, isFromCache }) => {
    throwIfAborted(signal)
    // picRequest = null
    if (listId) {
      musicInfo.meta.picUrl = url
      void updateListMusics([{ id: listId, musicInfo }])
    }
    // savePic({ musicInfo, url, listId })
    return url
  })
}
export const getLyricInfo = async({ musicInfo, isRefresh, allowToggleSource = true, onToggleSource = () => {}, signal }: {
  musicInfo: LX.Music.MusicInfoOnline
  isRefresh: boolean
  allowToggleSource?: boolean
  onToggleSource?: (musicInfo?: LX.Music.MusicInfoOnline) => void
  signal?: AbortSignal
}): Promise<LX.Player.LyricInfo> => {
  throwIfAborted(signal)
  const cached = isRefresh ? null : await waitForPromise(getCachedLyricInfo(musicInfo, true, signal), signal)
  if (cached && !isLyricCacheStale(musicInfo, cached)) return waitForPromise(buildLyricInfo(cached, signal), signal)

  try {
    const { lyricInfo, musicInfo: targetMusicInfo, isFromCache } = await handleGetOnlineLyricInfo({
      musicInfo,
      onToggleSource,
      isRefresh,
      signal,
      // 旧缓存升级失败时继续显示已有歌词，避免断网时丢歌词或切到别的版本。
      allowToggleSource: cached ? false : allowToggleSource,
    })
    throwIfAborted(signal)
    // 主接口暂时失败时，网页备用结果不能覆盖已有的翻译和逐字时间。
    if (cached && isLyricCacheStale(targetMusicInfo, lyricInfo)) return waitForPromise(buildLyricInfo(cached, signal), signal)
    if (isFromCache) return waitForPromise(buildLyricInfo(lyricInfo, signal), signal)
    if (targetMusicInfo.id == musicInfo.id) void saveLyric(musicInfo, lyricInfo)
    else void saveLyric(targetMusicInfo, lyricInfo)

    return waitForPromise(buildLyricInfo(lyricInfo, signal), signal)
  } catch (error) {
    throwIfAborted(signal)
    if (cached) return waitForPromise(buildLyricInfo(cached, signal), signal)
    throw error
  }
}
