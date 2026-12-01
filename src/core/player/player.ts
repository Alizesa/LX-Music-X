import { getQQMusicPlaybackRevision } from '@/utils/qqMusicMembership'
import { isInitialized, initial as playerInitial, isEmpty, setPause, setPlay, setResource, setStop, initTrackInfo } from '@/plugins/player'
import {
  setStatusText,
} from '@/core/player/playStatus'
import playerState from '@/store/player/state'
import settingState from '@/store/setting/state'
import {
  getList,
  setPlayMusicInfo,
  setMusicInfo,
  setPlayListId,
} from '@/core/player/playInfo'
import {
  clearPlayedList,
  addPlayedList,
  removePlayedList,
} from '@/core/player/playedList'
import {
  clearTempPlayeList,
  removeTempPlayList,
} from '@/core/player/tempPlayList'
import { getMusicUrl, getPicPath, getLyricInfo } from '@/core/music'
import { isRequestCancelled, requestMsg } from '@/utils/message'
import { getRandom } from '@/utils/common'
import { filterList } from './utils'
import BackgroundTimer from 'react-native-background-timer'
import { checkIgnoringBatteryOptimization, checkNotificationPermission, debounceBackgroundTimer, toast } from '@/utils/tools'
import { LIST_IDS } from '@/config/constant'
import { setQQMusicTrackLiked } from '@/core/qqMusicFavorite'
import { addDislikeInfo, hasDislike } from '@/core/dislikeList'
import { clearPlayQueue, completePlayQueue, getPlayQueue, getPlayQueueSessionId, getPlayQueueSignal, retainPlayQueueCompletion, insertPlayQueue, movePlayQueueItem, removePlayQueueItem, replacePlayQueue } from './playQueue'
import { parkRecommendQueue } from '@/core/qqMusicRecommendSession'
import { releaseLocalList, retainLocalList } from '@/core/localList'
import { cancelPreload, takePreloadedMusicUrl } from './preload'
import { markMusicUrlFailed } from '@/core/music/sourcePriority'
import { newPlaybackLogId, playbackLog, playbackLogId, registerPlaybackLogSnapshot } from '@/utils/playbackLog'

// import { checkMusicFileAvailable } from '@renderer/utils/music'

let playRequested = false
let selectionGeneration = 0
// 只由用户选择或控制动作推进，自动续播不产生新的用户意图。
let listSelectionGeneration = 0
let committedListSelection = 0
let listSelectionController: AbortController | null = null
const advanceListSelection = () => {
  listSelectionController?.abort()
  listSelectionController = null
  return ++listSelectionGeneration
}
export const isPlayRequested = () => playRequested
export { completePlayQueue, getPlayQueueSessionId, getPlayQueueSignal } from './playQueue'

/** 在异步读列表/存档之前登记点播；后来的选择、暂停或停止会使这次操作失效。 */
export const createPlaySelection = () => {
  const requestId = advanceListSelection()
  const controller = new AbortController()
  listSelectionController = controller
  const isLatest = () => requestId === listSelectionGeneration
  // 自动切歌可以改变播放实例；只有后来的用户操作或自身提交才能结束这次选择。
  const isCurrent = () => isLatest() && requestId !== committedListSelection
  // 提交后的列表补充和错误反馈仍属于这次用户操作。
  return Object.assign(isCurrent, { isLatest, signal: controller.signal })
}

const createDelayNextTimeout = (delay: number) => {
  let timeout: number | null
  const clearDelayNextTimeout = () => {
    // console.log(this.timeout)
    if (timeout) {
      BackgroundTimer.clearTimeout(timeout)
      timeout = null
    }
  }

  const addDelayNextTimeout = () => {
    clearDelayNextTimeout()
    const playback = playerState.playMusicInfo
    timeout = BackgroundTimer.setTimeout(() => {
      timeout = null
      if (global.lx.isPlayedStop || !playRequested || playback !== playerState.playMusicInfo) return
      console.log('delay next timeout timeout', delay)
      void playNext(true)
    }, delay)
  }

  return {
    clearDelayNextTimeout,
    addDelayNextTimeout,
  }
}
const delay = async(ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms) })
const { addDelayNextTimeout, clearDelayNextTimeout } = createDelayNextTimeout(5000)
const { addDelayNextTimeout: addLoadTimeout, clearDelayNextTimeout: clearLoadTimeout } = createDelayNextTimeout(100000)

const createGettingUrlId = (musicInfo: LX.Music.MusicInfo | LX.Download.ListItem) => {
  const tInfo = 'progress' in musicInfo ? musicInfo.metadata.musicInfo.meta.toggleMusicInfo : musicInfo.meta.toggleMusicInfo
  return `${musicInfo.id}_${tInfo?.id ?? ''}`
}
/**
 * 检查音乐信息是否已更改
 */
const diffCurrentMusicInfo = (curMusicInfo: LX.Music.MusicInfo | LX.Download.ListItem): boolean => {
  return createGettingUrlId(curMusicInfo) != global.lx.gettingUrlId || curMusicInfo !== playerState.playMusicInfo.musicInfo
}

let cancelDelayRetry: (() => void) | null = null
const delayRetry = async(musicInfo: LX.Music.MusicInfo | LX.Download.ListItem, isRefresh = false): Promise<string | null> => {
  // if (cancelDelayRetry) cancelDelayRetry()
  return new Promise<string | null>((resolve, reject) => {
    const time = getRandom(2, 6)
    setStatusText(global.i18n.t('player__getting_url_delay_retry', { time }))
    const tiemout = setTimeout(() => {
      getMusicPlayUrl(musicInfo, isRefresh, true).then((result) => {
        cancelDelayRetry = null
        resolve(result)
      }).catch(async(err: any) => {
        cancelDelayRetry = null
        reject(err)
      })
    }, time * 1000)
    cancelDelayRetry = () => {
      clearTimeout(tiemout)
      cancelDelayRetry = null
      resolve(null)
    }
  })
}
let musicUrlGeneration = 0
let cancelMusicUrl: (() => void) | null = null
let metadataController: AbortController | null = null
const beginMetadataRequest = () => {
  metadataController?.abort()
  metadataController = new AbortController()
  return metadataController.signal
}
let lastMusicUrl: { musicId: string, url: string } | null = null
const failedPlaybackUrls = new Set<string>()
const sourceConfig = () => JSON.stringify([
  settingState.setting['common.apiSource'], settingState.setting['common.apiSourceOrder'],
  settingState.setting['player.playQuality'], settingState.setting['player.urlSource'], getQQMusicPlaybackRevision(),
])
interface PlaybackUrlRequest {
  playback: typeof playerState.playMusicInfo
  getting: boolean
  loading: boolean
  sourceConfig: string
  initialization: Promise<boolean>
}
let latestUrlRequest: PlaybackUrlRequest | null = null
registerPlaybackLogSnapshot('player', () => ({
  playId: playbackLogId(playerState.playMusicInfo, 'play'),
  musicId: playerState.playMusicInfo.musicInfo?.id,
  isPlay: playerState.isPlay,
  playRequested,
  initialized: global.lx.playerStatus?.isInitialized,
  listId: playerState.playInfo.playerListId,
  index: playerState.playInfo.playerPlayIndex,
  resolving: !!global.lx.gettingUrlId,
  loadingResource: latestUrlRequest?.loading ?? false,
  nativeMusicId: global.lx.playerTrackId?.split('__//')[0],
  selectionGeneration,
}))

const invalidateMusicUrl = (reason = 'playback_changed') => {
  if (latestUrlRequest) playbackLog('player.request_invalidated', () => ({ playId: playbackLogId(latestUrlRequest!.playback, 'play'), reason, getting: latestUrlRequest!.getting, loading: latestUrlRequest!.loading }))
  musicUrlGeneration++
  latestUrlRequest = null
  const cancel = cancelMusicUrl
  cancelMusicUrl = null
  try { cancel?.() } catch {}
  cancelDelayRetry?.()
  debouncePlay.cancel()
  global.lx.gettingUrlId = ''
  clearLoadTimeout()
  clearDelayNextTimeout()
}

const getMusicPlayUrl = async(musicInfo: LX.Music.MusicInfo | LX.Download.ListItem, isRefresh = false, isRetryed = false): Promise<string | null> => {
  const startedAt = Date.now()
  const trace = { playId: playbackLogId(playerState.playMusicInfo, 'play'), urlId: newPlaybackLogId('url') }
  playbackLog('player.url_start', () => ({ ...trace, musicId: musicInfo.id, isRefresh, isRetryed }))
  // this.musicInfo.url = await getMusicPlayUrl(targetSong, type)
  // 切歌/重试时取消上一次仍在途的取链；旧请求返回后仍由 diffCurrentMusicInfo 丢弃结果
  const generation = ++musicUrlGeneration
  cancelMusicUrl?.()
  cancelMusicUrl = null
  if (lastMusicUrl?.musicId != musicInfo.id || (!isRefresh && !isRetryed)) failedPlaybackUrls.clear()
  if (isRefresh) {
    cancelPreload()
    if (lastMusicUrl?.musicId == musicInfo.id) {
      failedPlaybackUrls.add(lastMusicUrl.url)
      markMusicUrlFailed(lastMusicUrl.url)
    }
  }
  setStatusText(global.i18n.t('player__getting_url'))
  if (playRequested) addLoadTimeout()

  // const type = getPlayType(settingState.setting['player.isPlayHighQuality'], musicInfo)
  // 本地条目本身就是权威来源：它是下载/导入时落地的那条记录，meta.toggleMusicInfo
  // 存的是它的在线来源。先试在线来源只会让 findLocalMusicInfo 又按这个字段反查回
  // 同一条本地记录，白跑一次全表查找，所以直接走本地路径。
  const isLocalSource = !('progress' in musicInfo) && musicInfo.source == 'local'
  const toggleMusicInfo = isLocalSource ? undefined : ('progress' in musicInfo ? musicInfo.metadata.musicInfo : musicInfo).meta.toggleMusicInfo

  const setCancel = (cancel: () => void) => {
    if (generation === musicUrlGeneration) cancelMusicUrl = cancel
    else cancel()
  }
  const preloaded = isRefresh ? null : takePreloadedMusicUrl(musicInfo, setCancel, trace.playId)
  return (preloaded ?? (toggleMusicInfo ? getMusicUrl({
    musicInfo: toggleMusicInfo,
    expectedMusicInfo: 'progress' in musicInfo ? musicInfo.metadata.musicInfo : musicInfo,
    isRefresh,
    allowToggleSource: false,
    onCancel: setCancel,
    rejectedUrls: failedPlaybackUrls,
    trace,
  }) : Promise.reject(new Error('not found')))).catch(async err => {
    // 取消（切歌/重试）不是「换源失败」：否则会为同一首旧歌再打一次
    // 无法取消的请求，结果随后也会被 diffCurrentMusicInfo 丢掉
    if (isRequestCancelled(err) || generation !== musicUrlGeneration) throw err
    return getMusicUrl({
      musicInfo,
      isRefresh,
      onToggleSource(mInfo) {
        if (diffCurrentMusicInfo(musicInfo)) return
        setStatusText(global.i18n.t('toggle_source_try'))
      },
      onCancel: setCancel,
      rejectedUrls: failedPlaybackUrls,
      trace,
    })
  }).then(url => {
    if (generation !== musicUrlGeneration || global.lx.isPlayedStop || diffCurrentMusicInfo(musicInfo)) {
      playbackLog('player.url_discarded', () => ({ ...trace, generation, currentGeneration: musicUrlGeneration }))
      return null
    }

    playbackLog('player.url_ready', () => ({ ...trace, url, elapsedMs: Date.now() - startedAt }))
    return url
  }).catch(async err => {
    playbackLog('player.url_error', () => ({ ...trace, error: err, elapsedMs: Date.now() - startedAt }))
    // console.log('err', err.message)
    if (generation !== musicUrlGeneration || !playRequested || global.lx.isPlayedStop ||
      diffCurrentMusicInfo(musicInfo) ||
      isRequestCancelled(err)) return null

    if (err.message == requestMsg.tooManyRequests) return delayRetry(musicInfo, isRefresh)

    if (!isRetryed) {
      // 失败后立刻原样重试，等于把同一个请求连发两次。隔一小段时间再试，既给
      // 瞬时故障留出恢复余地，也避免对音源形成突发请求。被限流的错误已在上面
      // 走 delayRetry（等待更久）。
      await delay(1000)
      if (generation !== musicUrlGeneration || !playRequested || global.lx.isPlayedStop || diffCurrentMusicInfo(musicInfo)) return null
      return getMusicPlayUrl(musicInfo, isRefresh, true)
    }

    throw err
  }).finally(() => {
    if (generation === musicUrlGeneration) cancelMusicUrl = null
  })
}

export const setMusicUrl = (musicInfo: LX.Music.MusicInfo | LX.Download.ListItem, isRefresh?: boolean) => {
  const playback = playerState.playMusicInfo
  if (musicInfo !== playback.musicInfo) return
  if (latestUrlRequest?.playback === playback && latestUrlRequest.getting && !isRefresh) return
  if (cancelDelayRetry) cancelDelayRetry()
  const generation = selectionGeneration
  const request: PlaybackUrlRequest = { playback, getting: true, loading: false, sourceConfig: sourceConfig(), initialization: global.lx.apiInitPromise[0] }
  latestUrlRequest = request
  const isCurrent = () => latestUrlRequest === request && playerState.playMusicInfo === playback && generation === selectionGeneration
  global.lx.gettingUrlId = createGettingUrlId(musicInfo)
  void getMusicPlayUrl(musicInfo, isRefresh).then((url) => {
    if (!url || !isCurrent()) return
    lastMusicUrl = { musicId: musicInfo.id, url }
    request.loading = true
    playbackLog('player.resource_start', () => ({ playId: playbackLogId(playback, 'play'), musicId: musicInfo.id, url, position: playerState.progress.nowPlayTime }))
    setResource(musicInfo, url, playerState.progress.nowPlayTime, {
      isCurrent,
      shouldPlay: () => playRequested && !global.lx.isPlayedStop,
      onReady() {
        request.loading = false
        playbackLog('player.resource_ready', () => ({ playId: playbackLogId(playback, 'play'), playRequested }))
      },
      onError(error) {
        request.loading = false
        if (!isCurrent()) return
        console.warn(error)
        playbackLog('player.resource_error', () => ({ playId: playbackLogId(playback, 'play'), error }))
        global.app_event.error()
        if (playRequested) global.app_event.playerError()
      },
    })
  }).catch((err: any) => {
    if (!isCurrent()) return
    console.log(err)
    setStatusText(err.message as string)
    global.app_event.error()
    if (playRequested) addDelayNextTimeout()
  }).finally(() => {
    request.getting = false
    if (isCurrent()) {
      global.lx.gettingUrlId = ''
      clearLoadTimeout()
    }
  })
}

/** 设置变化时接续正在取址/装载的当前歌曲；已起播的资源继续播放。 */
export const handleMusicSourceChange = () => {
  const request = latestUrlRequest
  if (!request || (!request.getting && !request.loading)) return
  if (request.sourceConfig === sourceConfig() && request.initialization === global.lx.apiInitPromise[0]) return
  const musicInfo = playerState.playMusicInfo.musicInfo
  if (!musicInfo) return
  invalidateMusicUrl('source_changed')
  setMusicUrl(musicInfo)
}

// 恢复上次播放的状态
const handleRestorePlay = async(restorePlayInfo: LX.Player.SavedPlayInfo) => {
  const playMusicInfo = playerState.playMusicInfo
  const musicInfo = playMusicInfo.musicInfo
  if (!musicInfo) return
  const isCurrent = () => playerState.playMusicInfo === playMusicInfo
  const signal = beginMetadataRequest()

  setTimeout(() => {
    if (!isCurrent()) return
    global.app_event.setProgress(settingState.setting['player.isSavePlayTime'] ? restorePlayInfo.time : 0, restorePlayInfo.maxTime)
  })

  void initTrackInfo(musicInfo, playerState.musicInfo, isCurrent).catch(console.warn)

  void getPicPath({ musicInfo, listId: playMusicInfo.listId, signal }).then((url: string) => {
    if (
      !isCurrent() ||
      playerState.musicInfo.pic == url ||
      playerState.loadErrorPicUrl == url
    ) return
    setMusicInfo({ pic: url })
    global.app_event.picUpdated()
  }).catch(console.warn)

  void getLyricInfo({ musicInfo, signal }).then((lyricInfo) => {
    if (!isCurrent()) return
    setMusicInfo({
      lrc: lyricInfo.lyric,
      tlrc: lyricInfo.tlyric,
      lxlrc: lyricInfo.lxlyric,
      rlrc: lyricInfo.rlyric,
      rawlrc: lyricInfo.rawlrcInfo.lyric,
    })
    global.app_event.lyricUpdated()
  }).catch((err) => {
    console.log(err)
    if (!isCurrent()) return
    setStatusText(global.i18n.t('lyric__load_error'))
  })

  if (settingState.setting['player.togglePlayMethod'] == 'random' && !playMusicInfo.isTempPlay) addPlayedList(playMusicInfo as LX.Player.PlayMusicInfo)
}


const debouncePlay = debounceBackgroundTimer((playback: typeof playerState.playMusicInfo) => {
  const musicInfo = playback.musicInfo
  const isCurrent = () => playback === playerState.playMusicInfo
  if (!musicInfo || !isCurrent()) return
  const signal = beginMetadataRequest()
  setMusicUrl(musicInfo)

  void getPicPath({ musicInfo, listId: playerState.playMusicInfo.listId, signal }).then((url: string) => {
    if (
      !isCurrent() ||
      playerState.musicInfo.pic == url ||
      playerState.loadErrorPicUrl == url) return
    setMusicInfo({ pic: url })
    global.app_event.picUpdated()
  }).catch(console.warn)

  void getLyricInfo({ musicInfo, signal }).then((lyricInfo) => {
    if (!isCurrent()) return
    setMusicInfo({
      lrc: lyricInfo.lyric,
      tlrc: lyricInfo.tlyric,
      lxlrc: lyricInfo.lxlyric,
      rlrc: lyricInfo.rlyric,
      rawlrc: lyricInfo.rawlrcInfo.lyric,
    })
    global.app_event.lyricUpdated()
  }).catch((err) => {
    console.log(err)
    if (!isCurrent()) return
    setStatusText(global.i18n.t('lyric__load_error'))
  })
}, 200)

// 处理音乐播放
const handlePlay = async() => {
  metadataController?.abort()
  metadataController = null
  const playMusicInfo = playerState.playMusicInfo
  const musicInfo = playMusicInfo.musicInfo
  if (!musicInfo) return
  playbackLog('player.selected', () => ({ playId: playbackLogId(playMusicInfo, 'play'), musicId: musicInfo.id, name: 'progress' in musicInfo ? musicInfo.metadata.musicInfo.name : musicInfo.name, restore: !!global.lx.restorePlayInfo }))
  const generation = selectionGeneration
  const isCurrent = () => playMusicInfo === playerState.playMusicInfo && generation === selectionGeneration
  invalidateMusicUrl()
  playRequested = !global.lx.restorePlayInfo
  if (!isInitialized()) {
    await checkNotificationPermission()
    if (!isCurrent()) return
    void checkIgnoringBatteryOptimization()
    await playerInitial({
      volume: settingState.setting['player.volume'],
      playRate: settingState.setting['player.playbackRate'],
      cacheSize: settingState.setting['player.cacheSize'] ? parseInt(settingState.setting['player.cacheSize']) : 0,
      isHandleAudioFocus: settingState.setting['player.isHandleAudioFocus'],
      isEnableAudioOffload: settingState.setting['player.isEnableAudioOffload'],
    })
  }
  if (!isCurrent()) return

  global.lx.isPlayedStop &&= false
  resetRandomNextMusicInfo()

  if (global.lx.restorePlayInfo) {
    void handleRestorePlay(global.lx.restorePlayInfo)
    global.lx.restorePlayInfo = null
    return
  }

  await setStop()
  if (!isCurrent()) return
  global.app_event.pause()

  clearDelayNextTimeout()
  clearLoadTimeout()


  if (settingState.setting['player.togglePlayMethod'] == 'random' && !playMusicInfo.isTempPlay) addPlayedList(playMusicInfo as LX.Player.PlayMusicInfo)

  debouncePlay(playMusicInfo)
}

/**
 * 播放列表内歌曲
 * @param listId 列表id
 * @param index 播放的歌曲位置
 */
export const playList = async(listId: string, index: number, isCurrentSelection: () => boolean = createPlaySelection(), onQueueCreated?: (id: string) => void) => {
  // LOCAL 是延迟加载的：从本地列表起播前必须先把整表读进来。
  // 队列持有自己的歌曲对象，完整 LOCAL 只需在建队列期间占用。
  const isLocal = listId === LIST_IDS.LOCAL
  if (isLocal) await retainLocalList('player:playList')
  try {
    if (!isCurrentSelection()) return
    const list = listId === LIST_IDS.PLAY_QUEUE ? getPlayQueue().map(item => item.musicInfo) : getList(listId)
    if (!list[index]) { playbackLog('player.selection_rejected', { listId, index, reason: 'invalid_index' }); return }
    const prevListId = playerState.playInfo.playerListId
    let saved: Promise<void> | undefined
    if (listId != LIST_IDS.PLAY_QUEUE) {
      // 队列只有一个槽位，replace 会把当前的「每日推荐」队列（含自动续上的批次）整个丢掉，
      // 所以换队列前先存档，回「每日推荐」时能接着播。判断只看队列自己的来源标记：
      // 调用方进来之前已经 setTempList 把临时列表标记改成新列表了。
      await parkRecommendQueue()
      if (!isCurrentSelection()) return
      saved = replacePlayQueue(listId, list)
      onQueueCreated?.(getPlayQueueSessionId())
    }
    if (!isCurrentSelection()) return
    const item = getPlayQueue()[index]
    if (!item) { await saved; return }
    // 选曲确认有效之后再作废旧播放，失效下标不能让当前取址结果无人接管。
    committedListSelection = listSelectionGeneration
    selectionGeneration++
    setPlayListId(LIST_IDS.PLAY_QUEUE)
    setPlayMusicInfo(LIST_IDS.PLAY_QUEUE, item.musicInfo)
    if (settingState.setting['player.isAutoCleanPlayedList'] || prevListId != LIST_IDS.PLAY_QUEUE) clearPlayedList()
    clearTempPlayeList()
    const queueSession = getPlayQueueSessionId()
    await Promise.all([saved, handlePlay()])
    return queueSession
  } finally {
    if (isLocal) releaseLocalList('player:playList')
  }
}

/** Own the tombstones from synchronous queue creation (before player/storage awaits) until the last page settles. */
export const playListWithCompletion = async(listId: string, index: number, selection: () => boolean,
  loadRest: (signal: AbortSignal) => Promise<LX.Player.PlayMusic[]>) => {
  let release: (() => void) | undefined
  try {
    const id = await playList(listId, index, selection, session => { release = retainPlayQueueCompletion(session) })
    if (!id || !release || id !== getPlayQueueSessionId()) return
    const full = await loadRest(getPlayQueueSignal())
    await completePlayQueue(id, full)
  } finally { release?.() }
}

export const removeQueueMusic = async(index: number) => {
  if (!getPlayQueue()[index]) return
  const currentIndex = playerState.playInfo.playerPlayIndex
  const isCurrent = index == currentIndex && !playerState.playMusicInfo.isTempPlay
  const saved = removePlayQueueItem(index)
  const queue = getPlayQueue()
  const changed = !queue.length
    ? handleToggleStop()
    : isCurrent ? playList(LIST_IDS.PLAY_QUEUE, Math.min(index, queue.length - 1)) : Promise.resolve()
  await Promise.all([saved, changed])
}

export const moveQueueMusic = async(from: number, to: number) => {
  await movePlayQueueItem(from, to)
}

/**
 * 把歌曲加到「当前播放列表」里正在播的那首之后，不动当前播放。
 * 播放位置没落在队列里（队列是刚恢复出来的、还没开播等）就插到队尾：
 * 队列首项带着这条队列的来源标记，被别的来源顶掉会让「每日推荐」认不出自己的队列。
 * 已经在队列里的歌跳过：取下一首是按 id 找当前歌曲的，队列里同一首歌有两份时
 * 「下一首」会跳回前一份，来回播同一首。
 * @param list 待加入的歌曲
 * @returns 实际加入的歌曲数（为 0 说明队列里都已经有了）
 */
export const addToPlayQueue = async(list: LX.Player.PlayMusic[]): Promise<number> => {
  const queue = getPlayQueue()
  const ids = new Set(queue.map(item => item.musicInfo.id))
  const musicList = list.filter(musicInfo => {
    if (ids.has(musicInfo.id)) return false
    ids.add(musicInfo.id)
    return true
  })
  if (!musicList.length) return 0
  const { playerListId, playerPlayIndex } = playerState.playInfo
  const index = playerListId == LIST_IDS.PLAY_QUEUE && playerPlayIndex >= 0 && playerPlayIndex < queue.length
    ? playerPlayIndex + 1
    : queue.length
  await insertPlayQueue(index, musicList)
  return musicList.length
}

export const clearQueue = async() => {
  const requestId = advanceListSelection()
  // 清空队列不算「不要这次推荐了」：存档留到跨天或手动点「刷新」为止
  await parkRecommendQueue()
  if (requestId !== listSelectionGeneration) return
  // 确认清空后再由 stopPlayback 作废当前取址/原生装载。
  // 等待存档时若被新的播放或暂停取消，当前请求仍须能够完成。
  clearTempPlayeList()
  clearPlayedList()
  const saved = clearPlayQueue()
  await Promise.all([saved, handleToggleStop(false)])
}

const handleToggleStop = async(registerSelection = true) => {
  setPlayMusicInfo(null, null)
  if (registerSelection) await stop()
  else await stopPlayback()
}


const randomNextMusicInfo = {
  info: null as LX.Player.PlayMusicInfo | null,
  // index: -1,
}
export const resetRandomNextMusicInfo = () => {
  if (randomNextMusicInfo.info) {
    randomNextMusicInfo.info = null
    // randomNextMusicInfo.index = -1
  }
}

export const getNextPlayMusicInfo = async(): Promise<LX.Player.PlayMusicInfo | null> => {
  if (playerState.tempPlayList.length) { // 如果稍后播放列表存在歌曲则直接播放改列表的歌曲
    const playMusicInfo = playerState.tempPlayList[0]
    return playMusicInfo
  }

  if (playerState.playMusicInfo.musicInfo == null) return null

  if (randomNextMusicInfo.info) return randomNextMusicInfo.info

  const playMusicInfo = playerState.playMusicInfo
  const playInfo = playerState.playInfo
  // console.log(playInfo.playerListId)
  const generation = selectionGeneration
  const currentListId = playInfo.playerListId
  if (!currentListId) return null
  const currentList = getList(currentListId)

  const playedList = playerState.playedList
  if (playedList.length) { // 移除已播放列表内不存在原列表的歌曲
    let currentId: string
    if (playMusicInfo.isTempPlay) {
      const musicInfo = currentList[playInfo.playerPlayIndex]
      if (musicInfo) currentId = musicInfo.id
    } else {
      currentId = playMusicInfo.musicInfo!.id
    }
    // 从已播放列表移除播放列表已删除的歌曲
    let index
    for (index = playedList.findIndex(m => m.musicInfo.id === currentId) + 1; index < playedList.length; index++) {
      const playMusicInfo = playedList[index]
      const currentId = playMusicInfo.musicInfo.id
      if (playMusicInfo.listId == currentListId && !currentList.some(m => m.id === currentId)) {
        removePlayedList(index)
        continue
      }
      break
    }

    if (index < playedList.length) return playedList[index]
  }
  // const isCheckFile = findNum > 2 // 针对下载列表，如果超过两次都碰到无效歌曲，则过滤整个列表内的无效歌曲
  let { filteredList, playerIndex } = await filterList({ // 过滤已播放歌曲
    listId: currentListId,
    list: currentList,
    playedList,
    playerMusicInfo: currentList[playInfo.playerPlayIndex],
    isNext: true,
  })

  if (generation !== selectionGeneration || playMusicInfo !== playerState.playMusicInfo) return null
  if (!filteredList.length) return null
  // let currentIndex: number = filteredList.indexOf(currentList[playInfo.playerPlayIndex])
  if (playerIndex == -1 && filteredList.length) playerIndex = 0
  let nextIndex = playerIndex

  let togglePlayMethod = settingState.setting['player.togglePlayMethod']
  switch (togglePlayMethod) {
    case 'listLoop':
      nextIndex = playerIndex === filteredList.length - 1 ? 0 : playerIndex + 1
      break
    case 'random':
      nextIndex = getRandom(0, filteredList.length)
      break
    case 'list':
      nextIndex = playerIndex === filteredList.length - 1 ? -1 : playerIndex + 1
      break
    case 'singleLoop':
      break
    default:
      return null
  }
  if (nextIndex < 0) return null

  const nextPlayMusicInfo = {
    musicInfo: filteredList[nextIndex],
    listId: currentListId,
    isTempPlay: false,
  }

  if (togglePlayMethod == 'random') {
    randomNextMusicInfo.info = nextPlayMusicInfo
    // randomNextMusicInfo.index = nextIndex
  }
  return nextPlayMusicInfo
}

const handlePlayNext = async(playMusicInfo: LX.Player.PlayMusicInfo) => {
  setPlayMusicInfo(playMusicInfo.listId, playMusicInfo.musicInfo, playMusicInfo.isTempPlay)
  await handlePlay()
}
/**
 * 播放“稍后播放”列表内指定歌曲。
 * 先更新当前歌曲，让预加载任务完成交接，再从列表移除。
 * 按 isTempPlay 播放，播完仍会回到原播放列表的位置继续。
 * @param index 歌曲在“稍后播放”列表中的位置
 */
const selectTempPlayMusic = async(index: number): Promise<void> => {
  const playMusicInfo = playerState.tempPlayList[index]
  if (!playMusicInfo) return
  setPlayMusicInfo(playMusicInfo.listId, playMusicInfo.musicInfo, playMusicInfo.isTempPlay)
  removeTempPlayList(index)
  await handlePlay()
}

export const playTempPlayMusic = async(index: number): Promise<void> => {
  if (!playerState.tempPlayList[index]) return
  advanceListSelection()
  await selectTempPlayMusic(index)
}
/**
 * 下一曲
 * @param isAutoToggle 是否自动切换
 * @param isCurrentSelection 已登记的用户操作；可沿用自动播放模式而不丢失用户选择保护
 * @returns
 */
export const playNext = async(isAutoToggle = false, isCurrentSelection?: () => boolean): Promise<void> => {
  if (!isCurrentSelection && !isAutoToggle) advanceListSelection()
  const requestId = listSelectionGeneration
  const isCurrent = isCurrentSelection ?? (() => isAutoToggle || requestId === listSelectionGeneration)
  if (!isCurrent()) return
  if (playerState.tempPlayList.length) { // 如果稍后播放列表存在歌曲则直接播放改列表的歌曲
    await selectTempPlayMusic(0)
    return
  }

  const playMusicInfo = playerState.playMusicInfo
  const playInfo = playerState.playInfo
  if (playMusicInfo.musicInfo == null) return handleToggleStop(false)
  const generation = selectionGeneration

  // console.log(playInfo.playerListId)
  const currentListId = playInfo.playerListId
  if (!currentListId) return handleToggleStop(false)
  const currentList = getList(currentListId)

  const playedList = playerState.playedList

  if (playedList.length) { // 移除已播放列表内不存在原列表的歌曲
    let currentId: string
    if (playMusicInfo.isTempPlay) {
      const musicInfo = currentList[playInfo.playerPlayIndex]
      if (musicInfo) currentId = musicInfo.id
    } else {
      currentId = playMusicInfo.musicInfo.id
    }
    // 从已播放列表移除播放列表已删除的歌曲
    let index
    for (index = playedList.findIndex(m => m.musicInfo.id === currentId) + 1; index < playedList.length; index++) {
      const playMusicInfo = playedList[index]
      const currentId = playMusicInfo.musicInfo.id
      if (playMusicInfo.listId == currentListId && !currentList.some(m => m.id === currentId)) {
        removePlayedList(index)
        continue
      }
      break
    }

    if (index < playedList.length) {
      await handlePlayNext(playedList[index])
      return
    }
  }
  if (randomNextMusicInfo.info) {
    await handlePlayNext(randomNextMusicInfo.info)
    return
  }
  // const isCheckFile = findNum > 2 // 针对下载列表，如果超过两次都碰到无效歌曲，则过滤整个列表内的无效歌曲
  let { filteredList, playerIndex } = await filterList({ // 过滤已播放歌曲
    listId: currentListId,
    list: currentList,
    playedList,
    playerMusicInfo: currentList[playInfo.playerPlayIndex],
    isNext: true,
  })

  if (generation !== selectionGeneration || playMusicInfo !== playerState.playMusicInfo || !isCurrent()) return
  if (!filteredList.length) return handleToggleStop(false)
  // let currentIndex: number = filteredList.indexOf(currentList[playInfo.playerPlayIndex])
  if (playerIndex == -1 && filteredList.length) playerIndex = 0
  let nextIndex = playerIndex

  let togglePlayMethod = settingState.setting['player.togglePlayMethod']
  if (!isAutoToggle) {
    switch (togglePlayMethod) {
      case 'list':
      case 'singleLoop':
      case 'none':
        togglePlayMethod = 'listLoop'
    }
  }
  switch (togglePlayMethod) {
    case 'listLoop':
      nextIndex = playerIndex === filteredList.length - 1 ? 0 : playerIndex + 1
      break
    case 'random':
      nextIndex = getRandom(0, filteredList.length)
      break
    case 'list':
      nextIndex = playerIndex === filteredList.length - 1 ? -1 : playerIndex + 1
      break
    case 'singleLoop':
      break
    default:
      nextIndex = -1
      return
  }
  if (nextIndex < 0) return

  await handlePlayNext({
    musicInfo: filteredList[nextIndex],
    listId: currentListId,
    isTempPlay: false,
  })
}

/**
 * 上一曲
 */
export const playPrev = async(isAutoToggle = false): Promise<void> => {
  if (!isAutoToggle) advanceListSelection()
  const requestId = listSelectionGeneration
  const playMusicInfo = playerState.playMusicInfo
  if (playMusicInfo.musicInfo == null) return handleToggleStop(false)
  const playInfo = playerState.playInfo
  const generation = selectionGeneration

  const currentListId = playInfo.playerListId
  if (!currentListId) return handleToggleStop(false)
  const currentList = getList(currentListId)

  const playedList = playerState.playedList
  if (playedList.length) {
    let currentId: string
    if (playMusicInfo.isTempPlay) {
      const musicInfo = currentList[playInfo.playerPlayIndex]
      if (musicInfo) currentId = musicInfo.id
    } else {
      currentId = playMusicInfo.musicInfo.id
    }
    // 从已播放列表移除播放列表已删除的歌曲
    let index
    for (index = playedList.findIndex(m => m.musicInfo.id === currentId) - 1; index > -1; index--) {
      const playMusicInfo = playedList[index]
      const currentId = playMusicInfo.musicInfo.id
      if (playMusicInfo.listId == currentListId && !currentList.some(m => m.id === currentId)) {
        removePlayedList(index)
        continue
      }
      break
    }

    if (index > -1) {
      await handlePlayNext(playedList[index])
      return
    }
  }

  // const isCheckFile = findNum > 2
  let { filteredList, playerIndex } = await filterList({ // 过滤已播放歌曲
    listId: currentListId,
    list: currentList,
    playedList,
    playerMusicInfo: currentList[playInfo.playerPlayIndex],
    isNext: false,
  })
  if (generation !== selectionGeneration || playMusicInfo !== playerState.playMusicInfo || (!isAutoToggle && requestId !== listSelectionGeneration)) return
  if (!filteredList.length) return handleToggleStop(false)

  // let currentIndex = filteredList.indexOf(currentList[playInfo.playerPlayIndex])
  if (playerIndex == -1 && filteredList.length) playerIndex = 0
  let nextIndex = playerIndex
  if (!playMusicInfo.isTempPlay) {
    let togglePlayMethod = settingState.setting['player.togglePlayMethod']
    if (!isAutoToggle) {
      switch (togglePlayMethod) {
        case 'list':
        case 'singleLoop':
        case 'none':
          togglePlayMethod = 'listLoop'
      }
    }
    switch (togglePlayMethod) {
      case 'random':
        nextIndex = getRandom(0, filteredList.length)
        break
      case 'listLoop':
      case 'list':
        nextIndex = playerIndex === 0 ? filteredList.length - 1 : playerIndex - 1
        break
      case 'singleLoop':
        break
      default:
        nextIndex = -1
        return
    }
    if (nextIndex < 0) return
  }


  await handlePlayNext({
    musicInfo: filteredList[nextIndex],
    listId: currentListId,
    isTempPlay: false,
  })
}

/**
 * 恢复播放
 */
export const play = () => {
  advanceListSelection()
  playbackLog('player.play_requested', () => ({ playId: playbackLogId(playerState.playMusicInfo, 'play'), musicId: playerState.playMusicInfo.musicInfo?.id }))
  if (playerState.playMusicInfo.musicInfo == null) return
  playRequested = true
  global.lx.isPlayedStop = false
  if (latestUrlRequest?.playback === playerState.playMusicInfo && (latestUrlRequest.getting || latestUrlRequest.loading)) {
    if (latestUrlRequest.getting) addLoadTimeout()
    return
  }
  if (isEmpty()) {
    if (createGettingUrlId(playerState.playMusicInfo.musicInfo) != global.lx.gettingUrlId) setMusicUrl(playerState.playMusicInfo.musicInfo)
    return
  }
  void setPlay()
}

/**
 * 暂停播放
 */
export const pause = async() => {
  advanceListSelection()
  playbackLog('player.pause_requested', () => ({ playId: playbackLogId(playerState.playMusicInfo, 'play'), isPlay: playerState.isPlay }))
  const notify = playRequested || playerState.isPlay
  playRequested = false
  clearLoadTimeout()
  clearDelayNextTimeout()
  cancelDelayRetry?.()
  if (notify) global.app_event.pause()
  await setPause()
}

const stopPlayback = async() => {
  metadataController?.abort()
  metadataController = null
  playbackLog('player.stop_requested', () => ({ playId: playbackLogId(playerState.playMusicInfo, 'play') }))
  const generation = ++selectionGeneration
  playRequested = false
  invalidateMusicUrl('stop')
  await setStop()
  setTimeout(() => {
    if (generation === selectionGeneration && !playRequested) global.app_event.stop()
  })
}

/** 用户停止播放，同时作废尚未提交的点播。内部自动停止不登记新的用户操作。 */
export const stop = async() => {
  advanceListSelection()
  await stopPlayback()
}

/**
 * 播放、暂停播放切换
 */
export const togglePlay = () => {
  global.lx.isPlayedStop &&= false
  if (playerState.isPlay) {
    void pause()
  } else {
    play()
  }
}

/**
 * 收藏/取消收藏一首歌。写的是账号里的「我喜欢」。
 *
 * 不再往本地「我的收藏」列表兜底：那个列表这个分支早就不维护了（没有界面能看到，
 * 列表一律来自 QQ 账号），写进去等于扔进黑洞。非 QQ 的歌、或没登录时明确提示。
 */
const toggleCollect = async(liked: boolean, target?: LX.Music.MusicInfo) => {
  // 不传就收拾当前正在播的那首（播放详情页的红心）；列表行菜单会传具体某一首
  const raw = target ?? playerState.playMusicInfo.musicInfo
  if (!raw) return
  const musicInfo = 'progress' in raw ? raw.metadata.musicInfo : raw
  try {
    const result = await setQQMusicTrackLiked(musicInfo, liked)
    if (result == 'ok') {
      toast(global.i18n.t(liked ? 'qq_like_added' : 'qq_like_removed'))
      return
    }
    // 失败是抛错出来的（带服务端返回码），走下面的 catch
  } catch (error: unknown) {
    toast(error instanceof Error ? error.message : global.i18n.t('qq_like_failed'), 'long')
    return
  }
  // 走到这儿是 'unsupported'，三种原因：不是 QQ 的歌 / 没登录 / 拿不到歌曲身份。
  // 头两种得分开提示 —— 对着 QQ 的歌说「只能收藏 QQ 音乐的歌」，用户根本不知道该去登录
  toast(global.i18n.t(musicInfo.source == 'tx' ? 'qq_not_logged_in' : 'qq_like_unsupported'), 'long')
}

/**
 * 收藏当前播放的歌曲
 */
export const collectMusic = () => { void toggleCollect(true) }

/**
 * 取消收藏当前播放的歌曲
 */
export const uncollectMusic = () => { void toggleCollect(false) }

/**
 * 收藏/取消收藏指定的某一首（列表行菜单用）。
 * 分流（QQ 写账号的「我喜欢」、其余退本地列表）和失败提示都在 toggleCollect 里，
 * 和播放详情页那颗红心走的是同一条路。
 */
export const setMusicCollected = async(musicInfo: LX.Music.MusicInfo, liked: boolean) => {
  await toggleCollect(liked, musicInfo)
}

/**
 * 不喜欢当前播放的歌曲
 */
export const dislikeMusic = async() => {
  if (!playerState.playMusicInfo.musicInfo) return
  const minfo = 'progress' in playerState.playMusicInfo.musicInfo ? playerState.playMusicInfo.musicInfo.metadata.musicInfo : playerState.playMusicInfo.musicInfo
  const selection = createPlaySelection()
  await addDislikeInfo([{ name: minfo.name, singer: minfo.singer }])
  if (selection() && hasDislike(playerState.playMusicInfo.musicInfo)) await playNext(true, selection)
}

