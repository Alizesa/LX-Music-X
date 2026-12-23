import { useEffect, useState } from 'react'
import Lyric, { type Line as BaseLine, type Lines } from 'lrc-file-parser'
import { useScreenVisible } from '@/utils/hooks/useScreenVisible'
import { lyricTimeExp, normalizeLyricTimes, readLyricLine } from '@/utils/lyricTime'

export interface LyricWord {
  text: string
  start: number
  end: number
}

export type Line = BaseLine & { words?: LyricWord[] }
type PlayHook = (line: number, text: string) => void
type SetLyricHook = (lines: Line[]) => void

const EMPTY_LINES: Line[] = []
const EMPTY_LINE = { line: -1, text: '' }
const LYRIC_OFFSET = 100
const clockNow = typeof performance === 'object' && typeof performance.now === 'function' ? performance.now.bind(performance) : Date.now
const playHooks = new Set<PlayHook>()
const setLyricHooks = new Set<SetLyricHook>()
const clockHooks = new Set<() => void>()
let parser: Lyric | null = null
let currentLines: Line[] = EMPTY_LINES
let currentLine = EMPTY_LINE
let lyricText = ''
let translationText = ''
let romaText = ''
let wordLyricText = ''
let unsynced = false
let parsedWordMap: Map<number, LyricWord[]> | null = null
let showTranslation = false
let showRoma = false
let playing = false
let observing = false
let parsed = false
let staticMode = false
let revision = 0
let position = 0
let positionAt = 0
let rate = 1
let readPosition: (() => Promise<number>) | undefined

const parseWordLyrics = (text: string) => {
  const map = new Map<number, LyricWord[]>()
  if (!text) return map
  for (const rawLine of text.split(/\r\n|\r|\n/)) {
    const line = readLyricLine(rawLine)
    if (!line) continue
    const body = line.text
    const tags: Array<{ offset: number, duration: number, start: number, end: number }> = []
    const tagRxp = /<(-?\d+),(-?\d+)(?:,-?\d+)?>/g
    let match: RegExpExecArray | null
    while ((match = tagRxp.exec(body))) {
      tags.push({
        offset: Number(match[1]),
        duration: Number(match[2]),
        start: match.index,
        end: match.index + match[0].length,
      })
    }
    if (!tags.length) continue
    const prefix = body.slice(0, tags[0].start)
    for (const lineStart of line.times) {
      const words: LyricWord[] = []
      for (let index = 0; index < tags.length; index++) {
        const tag = tags[index]
        const nextStart = index + 1 < tags.length ? tags[index + 1].start : body.length
        let wordText = body.slice(tag.end, nextStart)
        if (index === 0) wordText = prefix + wordText
        if (!wordText) continue
        const start = Math.max(0, lineStart + tag.offset)
        const duration = Math.max(0, tag.duration)
        words.push({ text: wordText, start, end: start + duration })
      }
      if (words.length) map.set(lineStart, words)
    }
  }
  return map
}

const attachWords = (lines: Lines): Line[] => {
  const wordMap = parsedWordMap
  if (!wordMap?.size || !lines.length) return lines as Line[]
  return lines.map(line => {
    const words = wordMap.get(line.time)
    if (!words?.length) return line as Line
    if (words.map(word => word.text).join('').trim() !== line.text.trim()) return line as Line
    return { ...line, words }
  })
}

const splitPlainLines = (text: string, expectedCount?: number) => {
  const lines = text.split(/\r\n|\r|\n/).map(line => line.trim())
  return lines.length === expectedCount ? lines : lines.filter(Boolean)
}
const buildStaticLines = (): Line[] | null => {
  if (!lyricText || (!unsynced && lyricTimeExp.test(lyricText))) return null
  const texts = splitPlainLines(lyricText)
  if (!texts.length) return null
  const translations = showTranslation && translationText && !lyricTimeExp.test(translationText) ? splitPlainLines(translationText, texts.length) : []
  const roma = showRoma && romaText && !lyricTimeExp.test(romaText) ? splitPlainLines(romaText, texts.length) : []
  // 纯文本歌词没有时间轴：用负数时间标记为静态歌词，不参与逐句高亮和自动滚动。
  return texts.map((text, index) => ({
    time: -1,
    text,
    extendedLyrics: [
      translations.length === texts.length ? translations[index] : '',
      roma.length === texts.length ? roma[index] : '',
    ].filter(Boolean),
  }))
}

const currentPosition = () => position + (playing ? Math.max(0, clockNow() - positionAt) * rate : 0)
const setPosition = (time: number) => {
  position = Math.max(0, time)
  positionAt = clockNow()
}
// lrc-file-parser 在乘倍速前给计时起点加偏移；只复用其解析出的 offset，不重复解析标签。
const getLrcPlaybackTime = () => currentPosition() + Math.trunc(LYRIC_OFFSET + (parser?.tags.offset ?? 0)) * rate
const notifyClock = () => {
  for (const hook of clockHooks) hook()
}
const getParser = () => {
  parser ??= new Lyric({
    offset: LYRIC_OFFSET,
    onPlay(line, text) {
      if (staticMode) return
      currentLine = { line, text }
      for (const hook of playHooks) hook(line, text)
    },
    onSetLyric(lines) {
      if (staticMode) return
      const nextLines = attachWords(lines)
      currentLines = nextLines.length ? nextLines : EMPTY_LINES
      currentLine = EMPTY_LINE
      for (const hook of playHooks) hook(-1, '')
      for (const hook of setLyricHooks) hook(currentLines)
    },
  })
  return parser
}
const ensureParsed = () => {
  if (parsed) return
  parsed = true
  const staticLines = buildStaticLines()
  if (staticLines) {
    staticMode = true
    parsedWordMap = null
    parser?.pause()
    parser?.setLyric('', [])
    currentLines = staticLines
    currentLine = EMPTY_LINE
    for (const hook of playHooks) hook(-1, '')
    for (const hook of setLyricHooks) hook(currentLines)
    return
  }
  staticMode = false
  parsedWordMap = parseWordLyrics(wordLyricText)
  const extended: string[] = []
  if (showTranslation && translationText) extended.push(normalizeLyricTimes(translationText))
  if (showRoma && romaText) extended.push(normalizeLyricTimes(romaText))
  getParser().setLyric(normalizeLyricTimes(lyricText), extended)
}
const clearParsed = () => {
  parser?.pause()
  staticMode = false
  parsedWordMap = null
  parser?.setLyric('', [])
  parsed = false
  currentLines = EMPTY_LINES
  currentLine = EMPTY_LINE
}
const applyPosition = (time: number) => {
  if (observing) ensureParsed()
  setPosition(time)
  if (!observing) return
  if (!staticMode) {
    getParser().play(position)
    if (!playing) getParser().pause()
  }
  notifyClock()
}
const syncPosition = async() => {
  if (!observing) return
  const generation = ++revision
  let time: number
  try { time = readPosition ? await readPosition() : currentPosition() } catch { time = currentPosition() }
  if (!observing || generation !== revision) return
  applyPosition(Number.isFinite(time) ? time : currentPosition())
}
const updateObservation = () => {
  const active = playHooks.size + setLyricHooks.size > 0
  if (active === observing) return
  observing = active
  revision++
  if (active) {
    ensureParsed()
    void syncPosition()
  } else {
    // 没有 UI 消费者时只留原文与播放时钟；桌面/蓝牙歌词由原生层独立处理。
    clearParsed()
  }
}
const rebuild = () => {
  const time = currentPosition()
  revision++
  parsed = false
  if (observing) applyPosition(time)
  else clearParsed()
}

/** readCurrentPosition 返回音频位置（毫秒），只在页面重新订阅时校准。 */
export const init = async(readCurrentPosition?: () => Promise<number>) => {
  readPosition = readCurrentPosition
  getParser().setPlaybackRate(rate)
}

export const setLyric = (lyric: string, translation = '', romalrc = '', wordLyric = '', isUnsynced = false) => {
  revision++
  playing = false
  setPosition(0)
  lyricText = lyric
  translationText = translation
  romaText = romalrc
  wordLyricText = wordLyric
  unsynced = isUnsynced
  parsedWordMap = null
  parsed = false
  if (observing) {
    ensureParsed()
    // 暂停后才收到歌词时不会再有 play 事件，也需要校准并显示当前句。
    if (currentLines.length) void syncPosition()
  } else clearParsed()
}
export const setPlaybackRate = (playbackRate: number) => {
  if (!Number.isFinite(playbackRate) || playbackRate <= 0 || playbackRate === rate) return
  const time = currentPosition()
  revision++
  // 先冻结旧速率的音频位置，避免解析器把已播时间再按新倍速计算一次。
  const lrc = getParser()
  lrc.pause()
  rate = playbackRate
  lrc.setPlaybackRate(rate)
  if (observing && !staticMode && currentLine.line < 0) {
    setPosition(time)
    void syncPosition()
  } else applyPosition(time)
}
export const toggleTranslation = (show: boolean) => {
  if (showTranslation === show) return
  showTranslation = show
  rebuild()
}
export const toggleRoma = (show: boolean) => {
  if (showRoma === show) return
  showRoma = show
  rebuild()
}
export const play = (time: number) => {
  revision++
  playing = true
  applyPosition(time)
}
export const pause = () => {
  setPosition(currentPosition())
  revision++
  playing = false
  parser?.pause()
  notifyClock()
  if (observing && currentLine.line < 0) void syncPosition()
}

export const useLrcPlay = (autoUpdate = true) => {
  const visible = useScreenVisible()
  const [info, setInfo] = useState(currentLine)
  useEffect(() => {
    if (!visible) setInfo(EMPTY_LINE)
    if (!autoUpdate || !visible) return
    const reset: SetLyricHook = () => { setInfo(EMPTY_LINE) }
    const update: PlayHook = (line, text) => { setInfo({ line, text }) }
    setLyricHooks.add(reset)
    playHooks.add(update)
    updateObservation()
    setInfo(currentLine)
    return () => {
      setLyricHooks.delete(reset)
      playHooks.delete(update)
      updateObservation()
    }
  }, [autoUpdate, visible])
  return info
}

export const useLrcWordClock = (enabled = true) => {
  const visible = useScreenVisible()
  const [time, setTime] = useState(() => getLrcPlaybackTime())
  useEffect(() => {
    if (!visible || !enabled) return
    let alive = true
    let frame: number | null = null
    let lastSample = 0
    const update = () => {
      if (!alive) return
      const next = getLrcPlaybackTime()
      setTime(prev => prev === next ? prev : next)
    }
    const loop = () => {
      frame = null
      if (!alive) return
      const now = clockNow()
      if (now - lastSample >= 16) {
        lastSample = now
        update()
      }
      if (playing) frame = requestAnimationFrame(loop)
    }
    const schedule = () => {
      if (!alive || frame != null || !playing) return
      frame = requestAnimationFrame(loop)
    }
    const onClock = () => {
      if (!playing && frame != null) {
        cancelAnimationFrame(frame)
        frame = null
      }
      update()
      schedule()
    }
    clockHooks.add(onClock)
    update()
    schedule()
    return () => {
      alive = false
      clockHooks.delete(onClock)
      if (frame != null) cancelAnimationFrame(frame)
    }
  }, [visible, enabled])
  return time
}

export const useLrcSet = () => {
  const visible = useScreenVisible()
  const [lines, setLines] = useState<Lines>(visible ? currentLines : EMPTY_LINES)
  useEffect(() => {
    if (!visible) { setLines(EMPTY_LINES); return }
    setLyricHooks.add(setLines)
    updateObservation()
    setLines(currentLines)
    return () => {
      setLyricHooks.delete(setLines)
      updateObservation()
    }
  }, [visible])
  return lines
}

