import { decode as decodeEntities } from 'he'
import { QQ_LYRIC_CACHE_VERSION } from '@/config/constant'
import { httpFetch } from '../../request'
import { requestMsg } from '../../message'
import { decodeQrc } from './qrcDecode'
import { throwIfAborted } from '@/utils/abort'
import { isReadableLyric, readQQLyricPayload } from '@/utils/qqLyricText'
import { formatLyricTime, lyricTimeExp, readLyricLine } from '@/utils/lyricTime'

const decodeLyricText = async(raw, signal) => {
  throwIfAborted(signal)
  if (typeof raw != 'string') return ''
  const trimmed = raw.trim()
  const { text, qrc } = readQQLyricPayload(trimmed)
  // 编码可以去掉外围空白，明文译文的首尾空行则可能是对齐占位。
  if (!qrc) return text && text === trimmed ? raw : text
  const decoded = await decodeQrc(qrc, signal)
  throwIfAborted(signal)
  return decoded && isReadableLyric(decoded) ? decoded : ''
}

export const decodeLyric = async(lrc, tlrc, rlrc, signal) => {
  const decoded = []
  for (const raw of [lrc, tlrc, rlrc]) decoded.push(await decodeLyricText(raw, signal))
  throwIfAborted(signal)
  const [lyric, tlyric, rlyric] = decoded
  return { lyric, tlyric, rlyric }
}

const parseTools = {
  rxps: {
    lineTime: /^\[(\d+),\d+\]/,
    wordTime: /\(\d+,\d+\)/,
    wordTimeAll: /(\(\d+,\d+\))/g,
  },
  parseLrc(lrc) {
    const lines = []
    for (const line of lrc.split('\n')) {
      const parsed = readLyricLine(line)
      if (parsed) for (const time of parsed.times) lines.push({ time, text: parsed.text })
    }
    return lines.sort((a, b) => a.time - b.time)
  },
  parseLyric(lrc) {
    const lxlrcLines = []
    const lrcLines = []
    for (let line of lrc.split(/\r\n|\r|\n/)) {
      line = line.trim()
      const result = this.rxps.lineTime.exec(line)
      if (!result) {
        if (line.startsWith('[offset')) {
          lxlrcLines.push(line)
          lrcLines.push(line)
        }
        const parsed = readLyricLine(line)
        if (parsed?.text) for (const time of parsed.times) lrcLines.push(`${formatLyricTime(time)}${parsed.text}`)
        continue
      }

      const startMsTime = Number(result[1])
      if (!Number.isFinite(startMsTime)) continue
      const startTimeStr = formatLyricTime(startMsTime)
      const words = line.replace(this.rxps.lineTime, '')
      const text = words.replace(this.rxps.wordTimeAll, '').trim()
      if (!text) continue
      lrcLines.push(`${startTimeStr}${text}`)

      let times = words.match(this.rxps.wordTimeAll)
      if (!times) continue
      times = times.map(time => {
        const result = /\((\d+),(\d+)\)/.exec(time)
        return `<${Math.max(Number(result[1]) - startMsTime, 0)},${result[2]}>`
      })
      const wordArr = words.split(this.rxps.wordTime)
      const newWords = times.map((time, index) => `${time}${wordArr[index]}`).join('')
      // 最后一个标签后可能还有无单独时间的标点，不能丢掉它导致整句匹配失败。
      lxlrcLines.push(`${startTimeStr}${newWords}${wordArr[times.length] ?? ''}`)
    }
    return {
      lyric: lrcLines.join('\n'),
      lxlyric: lxlrcLines.join('\n'),
    }
  },
  removeTag(str) {
    return decodeEntities(str.replace(/^[\S\s]*?LyricContent="/, '').replace(/"\s*\/>[\S\s]*$/, ''))
  },
  /** 纯文本歌词（无时间轴）里去掉 LRC 头信息，只留下可显示的行。 */
  parsePlainLines(raw, keepEmpty = false) {
    const lines = []
    for (let line of raw.split(/\r\n|\r|\n/)) {
      line = line.trim()
      if (!keepEmpty && !line) continue
      if (lyricTimeExp.test(line) || this.rxps.lineTime.test(line)) continue
      if (/^\[\s*(?:ti|ar|al|by|offset|kana|length|re|ve|au|#\w+)\s*:[^\]]*\]\s*$/i.test(line)) continue
      if (line.startsWith('{') || line.startsWith('<')) continue
      lines.push(line)
    }
    return lines
  },
  parseExtended(raw, info) {
    if (!raw || !info.lyric) return ''
    const text = this.removeTag(raw)
    if (!info.isUnsynced) return this.fixExtendedLyricTimeTags(this.parseLyric(text).lyric, info.lyric)
    // 没有时间轴时只接受能逐行对应的纯文本。重复行和占位符留空，不能挤走后续译文。
    if (lyricTimeExp.test(text) || /^\s*\[\d+,\d+\]/m.test(text)) return ''
    const original = info.lyric.split('\n')
    let lines = this.parsePlainLines(text, true)
    if (lines.length !== original.length) lines = lines.filter(Boolean)
    if (lines.length !== original.length) return ''
    const aligned = lines.map((line, index) => line === original[index] || /^\/+$/u.test(line) ? '' : line)
    return aligned.some(Boolean) ? aligned.join('\n') : ''
  },
  fixExtendedLyricTimeTags(extended, original) {
    const translated = this.parseLrc(extended).filter(line => line.text && !/^\/+$/u.test(line.text))
    if (!translated.length) return ''
    const lines = []
    // 与 MusicOne 一样，逐行找 600ms 内最近的翻译。找不到就跳过该行，
    // 不能用 shift 耗尽整份原歌词，否则一个无对应行的前奏/署名就会吞掉后面的翻译。
    for (const line of this.parseLrc(original)) {
      if (!line.text) continue
      let nearest = null
      let distance = 601
      for (const candidate of translated) {
        const delta = Math.abs(candidate.time - line.time)
        if (delta < distance) {
          nearest = candidate
          distance = delta
        }
      }
      if (nearest && nearest.text !== line.text) lines.push(`${formatLyricTime(line.time)}${nearest.text}`)
    }
    return lines.join('\n')
  },
  parse(lrc, tlrc, rlrc) {
    const info = {
      lyric: '',
      tlyric: '',
      rlyric: '',
      lxlyric: '',
      qqLyricVersion: QQ_LYRIC_CACHE_VERSION,
    }
    if (lrc) {
      const rawLyric = this.removeTag(lrc)
      Object.assign(info, this.parseLyric(rawLyric))
      if (!lyricTimeExp.test(info.lyric)) {
        const plain = this.parsePlainLines(rawLyric).join('\n')
        if (plain) {
          info.lyric = plain
          info.lxlyric = ''
          info.isUnsynced = true
        }
      }
    }
    info.tlyric = this.parseExtended(tlrc, info)
    info.rlyric = this.parseExtended(rlrc, info)
    return info
  },
}

const LYRIC_URL = 'https://u.y.qq.com/cgi-bin/musicu.fcg'
const WEB_LYRIC_URL = 'https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg'
const LYRIC_HEADERS = {
  Referer: 'https://y.qq.com/portal/player.html',
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36',
}

export default {
  async parseLyric(lrc, tlrc, rlrc, signal = this.requestSignal, alternate) {
    const { lyric, tlyric, rlyric } = await decodeLyric(lrc, tlrc, rlrc, signal)
    throwIfAborted(signal)
    const info = parseTools.parse(lyric, tlyric, rlyric)
    if (typeof alternate != 'string' || !alternate || alternate === lrc || lyricTimeExp.test(info.lxlyric)) return info
    const other = await decodeLyricText(alternate, signal)
    throwIfAborted(signal)
    if (!other) return info
    if (!lyricTimeExp.test(info.lyric)) {
      const timed = parseTools.parse(other, tlyric, rlyric)
      if (lyricTimeExp.test(timed.lyric)) return timed
    } else {
      // 同一响应可能同时含 LRC 和 QRC。只补充时间和正文都匹配的逐字行，保留原偏移及译文。
      const { lxlyric } = parseTools.parseLyric(parseTools.removeTag(other))
      const lines = new Set(info.lyric.split('\n'))
      info.lxlyric = lxlyric.split('\n').filter(line => lyricTimeExp.test(line) && lines.has(line.replace(/<\d+,\d+>/g, ''))).join('\n')
    }
    return info
  },
  getLyric(mInfo) {
    let cancelled = false
    let pendingRequest = null
    const throwIfCancelled = () => {
      if (cancelled || this.requestSignal?.aborted) throw new Error(requestMsg.cancelRequest)
    }
    const request = async(url, options = {}) => {
      throwIfCancelled()
      pendingRequest = httpFetch(url, { ...options, headers: LYRIC_HEADERS }, this.requestSignal)
      const { body, statusCode } = await pendingRequest.promise
      throwIfCancelled()
      if (statusCode < 200 || statusCode >= 300) throw new Error(`QQ lyric HTTP ${statusCode}`)
      return body
    }

    return {
      cancelHttp() {
        cancelled = true
        pendingRequest?.cancelHttp()
      },
      promise: (async() => {
        const songmid = String(mInfo?.songmid ?? '')
        const id = Number(mInfo?.songId)
        const songId = Number.isSafeInteger(id) && id > 0 ? id : 0
        if (!songmid && !songId) throw new Error('Get lyric failed: missing song ID')
        try {
          // MusicOne 使用的新歌词参数；同时请求罗马音以保留本项目的显示选项。
          // songMID 可以独立定位歌曲，缺少数字 ID 时无需先请求歌曲详情。
          const body = await request(LYRIC_URL, {
            method: 'post',
            body: {
              comm: { ct: 19, cv: 0, tmeAppID: 'qqmusiclight' },
              req: {
                method: 'GetPlayLyricInfo',
                module: 'music.musichallSong.PlayLyricInfo',
                param: { songMID: songmid, songID: songId, platform: 0, needNew: 1, crypt: 0, qrc: 1, roma: 1, trans: 1 },
              },
            },
          })
          if (body?.code !== 0 || body.req?.code !== 0) throw new Error('Get lyric failed')
          const data = body.req.data
          const info = await this.parseLyric(data?.lyric || data?.qrc, data?.trans, data?.roma, this.requestSignal, data?.qrc)
          throwIfCancelled()
          if (info.isUnsynced || lyricTimeExp.test(info.lyric)) return info
        } catch (error) {
          throwIfCancelled()
          if (!songmid) throw error
        }

        // 主接口失败或没有歌词时再走网页接口；正常无翻译的歌曲无需多发一次请求。
        if (!songmid) throw new Error('Get lyric failed')
        const body = await request(`${WEB_LYRIC_URL}?songmid=${encodeURIComponent(songmid)}&format=json&nobase64=1`)
        if (body?.code !== 0) throw new Error('Get lyric failed')
        const info = await this.parseLyric(body.lyric, body.trans, body.roma)
        throwIfCancelled()
        if (!info.isUnsynced && !lyricTimeExp.test(info.lyric)) throw new Error('Get lyric failed')
        // 网页接口的内容可能缺翻译/逐字时间，只作临时缓存；下次加载仍可重试主接口。
        return { ...info, qqLyricVersion: 0 }
      })().catch(error => {
        throwIfCancelled()
        throw error
      }),
    }
  },
}
