
import { saveLyric, saveMusicUrl } from '@/utils/data'
import { updateListMusics } from '@/core/list'
import {
  buildLyricInfo,
  getCachedLyricInfo,
  getOnlineOtherSourceLyricByLocal,
  getOnlineOtherSourceLyricInfo,
  getOnlineOtherSourceMusicUrl,
  getOnlineOtherSourceMusicUrlByLocal,
  getOnlineOtherSourcePicByLocal,
  getOnlineOtherSourcePicUrl,
  getOtherSource,
} from './utils'
import { getLocalFilePath } from '@/utils/music'
import { readLyric, readPic } from '@/utils/localMediaMetadata'
import { lyricTimeExp, readLyricLine } from '@/utils/lyricTime'
import { stat } from '@/utils/fs'
import { ensureLocalMatchIndex, findLocalMatchRow, localIndexRowToMusicInfo } from '@/utils/localMatchIndex'
import { patchLocalMusicMeta } from '@/core/localList'
import { LIST_IDS } from '@/config/constant'
import { isRequestCancelled, requestMsg } from '@/utils/message'
import { type MusicUrlRequestOptions } from './sourcePriority'
import { getMusicUrlCacheContext } from '@/utils/musicUrlCache'
import settingState from '@/store/setting/state'
import { playbackLog } from '@/utils/playbackLog'
import { waitForPromise } from '@/utils/abortable'
import { throwIfAborted } from '@/utils/abort'

const getOtherSourceByLocal = async<T>(musicInfo: LX.Music.MusicInfoLocal, handler: (infos: LX.Music.MusicInfoOnline[]) => Promise<T>, assertActive: () => void = () => {}, signal?: AbortSignal) => {
  const search = async(info: LX.Music.MusicInfoLocal, isRefresh = false) => {
    assertActive()
    const infos = await getOtherSource(info, isRefresh, signal)
    assertActive()
    return infos
  }
  const handleFailure = (error: unknown) => {
    assertActive()
    if (isRequestCancelled(error)) throw error
  }
  let result: LX.Music.MusicInfoOnline[] = []
  result = await search(musicInfo)
  if (result.length) try { return await handler(result) } catch (error) { handleFailure(error) }
  if (musicInfo.name.includes('-')) {
    const [name, singer] = musicInfo.name.split('-').map(val => val.trim())
    result = await search({
      ...musicInfo,
      name,
      singer,
    }, true)
    if (result.length) try { return await handler(result) } catch (error) { handleFailure(error) }
    result = await search({
      ...musicInfo,
      name: singer,
      singer: name,
    }, true)
    if (result.length) try { return await handler(result) } catch (error) { handleFailure(error) }
  }
  assertActive()
  let fileName = (await waitForPromise(stat(musicInfo.meta.filePath).catch(() => ({ name: null })), signal)).name ?? musicInfo.meta.filePath.split(/\/|\\/).at(-1)
  assertActive()
  if (fileName) {
    fileName = fileName.substring(0, fileName.lastIndexOf('.'))
    if (fileName != musicInfo.name) {
      if (fileName.includes('-')) {
        const [name, singer] = fileName.split('-').map(val => val.trim())
        result = await search({
          ...musicInfo,
          name,
          singer,
        }, true)
        if (result.length) try { return await handler(result) } catch (error) { handleFailure(error) }
        result = await search({
          ...musicInfo,
          name: singer,
          singer: name,
        }, true)
      } else {
        result = await search({
          ...musicInfo,
          name: fileName,
          singer: '',
        }, true)
      }
      if (result.length) try { return await handler(result) } catch (error) { handleFailure(error) }
    }
  }

  throw new Error('source not found')
}

/**
 * 在线歌曲找本地副本。走持久化匹配索引，不再遍历整份 LOCAL 列表。
 *
 * 注意：返回值是从索引行重建的，没有 `meta.toggleMusicInfo`。
 * 它只能用于取地址/封面/歌词，不能传给 `updateListMusics` 这类整对象覆盖接口
 * （会给本地条目丢掉在线关联）。封面回写走 core/localList 的 patchLocalMusicMeta。
 */
export const findLocalMusicInfo = async(musicInfo: LX.Music.MusicInfoOnline): Promise<LX.Music.MusicInfoLocal | undefined> => {
  const index = await ensureLocalMatchIndex()
  if (!index) return undefined
  const row = findLocalMatchRow(index, musicInfo)
  return row ? localIndexRowToMusicInfo(row) : undefined
}

export const getMusicUrl = async({ musicInfo, isRefresh, allowToggleSource = true, onToggleSource = () => {}, onCancel, ...options }: {
  musicInfo: LX.Music.MusicInfoLocal
  isRefresh: boolean
  onToggleSource?: (musicInfo?: LX.Music.MusicInfoOnline) => void
  allowToggleSource?: boolean
} & MusicUrlRequestOptions): Promise<string> => {
  let cancelled = false
  let currentCancel: (() => void) | undefined
  let matching: AbortController | undefined
  onCancel?.(() => { cancelled = true; matching?.abort(); currentCancel?.() })
  const assertActive = () => { if (cancelled) throw new Error(requestMsg.cancelRequest) }
  const registerCancel = (cancel: () => void) => {
    currentCancel = cancel
    if (cancelled) cancel()
  }
  const cacheContext = options.cacheContext ?? getMusicUrlCacheContext(settingState.setting, options.urlSourceOrder)
  const requestOptions = { ...options, expectedMusicInfo: options.expectedMusicInfo ?? musicInfo, cacheContext, onCancel: registerCancel }
  assertActive()
  if (!isRefresh) {
    const path = await getLocalFilePath(musicInfo)
    assertActive()
    if (path) { playbackLog('url.local_hit', { ...options.trace, musicId: musicInfo.id }); return path }
  }
  playbackLog('url.local_missing', { ...options.trace, musicId: musicInfo.id, isRefresh })

  try {
    return await getOnlineOtherSourceMusicUrlByLocal(musicInfo, isRefresh, requestOptions).then(({ url, sourceUrl = url, quality, isFromCache }) => {
      assertActive()
      if (!isFromCache && cacheContext === getMusicUrlCacheContext(settingState.setting, options.urlSourceOrder)) void saveMusicUrl(musicInfo, quality, sourceUrl, cacheContext)
      return url
    })
  } catch (error) {
    assertActive()
    if (isRequestCancelled(error)) throw error
  }

  if (!allowToggleSource) throw new Error('failed')

  onToggleSource()
  matching = new AbortController()
  registerCancel(() => { matching?.abort() })
  return getOtherSourceByLocal(musicInfo, async(otherSource) => {
    assertActive()
    return getOnlineOtherSourceMusicUrl({ musicInfos: [...otherSource], onToggleSource, isRefresh, ...requestOptions }).then(({ url, sourceUrl = url, quality: targetQuality, musicInfo: targetMusicInfo, isFromCache }) => {
      assertActive()
      if (!isFromCache && cacheContext === getMusicUrlCacheContext(settingState.setting, options.urlSourceOrder)) void saveMusicUrl(targetMusicInfo, targetQuality, sourceUrl, cacheContext)

      // TODO: save url ?
      return url
    })
  }, assertActive, matching.signal)
}

export const getPicUrl = async({ musicInfo, listId, isRefresh, skipFilePic, onToggleSource = () => {}, signal }: {
  musicInfo: LX.Music.MusicInfoLocal
  listId?: string | null
  isRefresh: boolean
  skipFilePic?: boolean
  onToggleSource?: (musicInfo?: LX.Music.MusicInfoOnline) => void
  signal?: AbortSignal
}): Promise<string> => {
  if (!isRefresh && !skipFilePic) {
    let pic = await waitForPromise(readPic(musicInfo.meta.filePath).catch(() => null), signal)
    if (pic) {
      if (pic.startsWith('/')) pic = `file://${pic}`
      return pic
    }

    if (musicInfo.meta.picUrl) return musicInfo.meta.picUrl
  }

  try {
    return await getOnlineOtherSourcePicByLocal(musicInfo, signal).then(({ url }) => {
      return url
    })
  } catch (error) {
    if (isRequestCancelled(error) || signal?.aborted) throw error
  }

  onToggleSource()
  return getOtherSourceByLocal(musicInfo, async(otherSource) => {
    return getOnlineOtherSourcePicUrl({ musicInfos: [...otherSource], onToggleSource, isRefresh, signal }).then(({ url, musicInfo: targetMusicInfo, isFromCache }) => {
      if (listId) {
        musicInfo.meta.picUrl = url
        // 匹配结果是从索引重建的，不能整对象写回 LOCAL（会丢 toggleMusicInfo）；
        // 只按 id patch 封面。其他列表仍按原逻辑写回
        if (listId === LIST_IDS.LOCAL) void patchLocalMusicMeta(musicInfo.id, { picUrl: url })
        else void updateListMusics([{ id: listId, musicInfo }])
      }

      return url
    })
  }, () => { throwIfAborted(signal) }, signal)
}

export const parseLyric = (lrc: string): LX.Music.LyricInfo => {
  const tagRxp = /(?:^|\n\s*)\[awlrc:([^\]]+)]/i
  const tag = tagRxp.exec(lrc)
  if (!tag) return { lyric: lrc.trim() }
  const lyric = lrc.replace(tagRxp, '').trim()
  const fields = { lrc: 'lyric', tlrc: 'tlyric', rlrc: 'rlyric', awlrc: 'lxlyric' } as const
  const embedded: Partial<Record<typeof fields[keyof typeof fields], string>> = {}
  for (const entry of tag[1].split(',')) {
    const match = /^(lrc|awlrc|tlrc|rlrc):([^,]+)$/i.exec(entry.trim())
    if (!match) continue
    const field = fields[match[1].toLowerCase() as keyof typeof fields]
    const text = Buffer.from(match[2], 'base64').toString('utf-8')
    if (text.trim() && !text.includes('\ufffd')) embedded[field] = text
  }

  const info: LX.Music.LyricInfo = { lyric }
  // 只有内嵌原文和外部正文相同才按行恢复静态译文，避免把其他版本的译文错配到用户编辑的文本。
  if (lyric && !lyricTimeExp.test(lyric) && embedded.lyric?.trim().replace(/\r\n?/g, '\n') === lyric.replace(/\r\n?/g, '\n')) {
    info.isUnsynced = true
    const count = lyric.split(/\r\n|\r|\n/).length
    for (const key of ['tlyric', 'rlyric'] as const) {
      const text = embedded[key]
      if (text && !lyricTimeExp.test(text) && text.split(/\r\n|\r|\n/).length === count) info[key] = text
    }
    return info
  }

  for (const key of ['lyric', 'tlyric', 'rlyric', 'lxlyric'] as const) {
    const text = embedded[key]
    if (!text) continue
    const valid = text.split(/\r\n|\r|\n/).some(line => {
      const body = readLyricLine(line)?.text
      return body && (key !== 'lxlyric' || /^<\d+,\d+>.+/.test(body))
    })
    if (valid) info[key] = text.trim()
  }
  return info
}

const getMusicFileLyric = async(filePath: string) => {
  const lyric = await readLyric(filePath).catch(() => null)
  if (!lyric) return null
  return parseLyric(lyric)
}
export const getLyricInfo = async({ musicInfo, isRefresh, skipFileLyric, onToggleSource = () => {}, signal }: {
  musicInfo: LX.Music.MusicInfoLocal
  skipFileLyric?: boolean
  isRefresh: boolean
  onToggleSource?: (musicInfo?: LX.Music.MusicInfoOnline) => void
  signal?: AbortSignal
}): Promise<LX.Player.LyricInfo> => {
  if (!isRefresh && !skipFileLyric) {
    const rawlrcInfo = await waitForPromise(getMusicFileLyric(musicInfo.meta.filePath), signal)
    if (rawlrcInfo) return buildLyricInfo(rawlrcInfo, signal)

    const lyricInfo = await waitForPromise(getCachedLyricInfo(musicInfo, false, signal), signal)
    if (lyricInfo?.lyric) return buildLyricInfo(lyricInfo, signal)
  }

  try {
    // eslint-disable-next-line @typescript-eslint/promise-function-async
    return await getOnlineOtherSourceLyricByLocal(musicInfo, isRefresh, signal).then(({ lyricInfo, isFromCache }) => {
      if (!isFromCache) void saveLyric(musicInfo, lyricInfo)
      return buildLyricInfo(lyricInfo, signal)
    })
  } catch (error) {
    if (isRequestCancelled(error) || signal?.aborted) throw error
  }

  onToggleSource()
  return getOtherSourceByLocal(musicInfo, async(otherSource) => {
    return getOnlineOtherSourceLyricInfo({ musicInfos: [...otherSource], onToggleSource, isRefresh, signal }).then(async({ lyricInfo, musicInfo: targetMusicInfo, isFromCache }) => {
      void saveLyric(musicInfo, lyricInfo)

      if (isFromCache) return buildLyricInfo(lyricInfo, signal)
      void saveLyric(targetMusicInfo, lyricInfo)

      return buildLyricInfo(lyricInfo, signal)
    })
  }, () => { throwIfAborted(signal) }, signal)
}
