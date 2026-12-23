// 只认行首连续的时间标签。兼容解析器支持的纯秒/时分秒，以及 QQ 的分:秒:小数写法。
const tag = /\[(?:(?:\d{1,3}:){0,2}\d{1,3}\.\d{1,3}|\d{1,3}:\d{2}(?::\d{1,3})?)\]/g
export const lyricTimeExp = new RegExp(`^[^\\S\\r\\n]*(?:${tag.source})+`, 'm')
const headers = new RegExp(lyricTimeExp.source, 'gm')

const toMs = (label: string) => {
  const value = label.slice(1, -1).replace(/^(\d+:\d+):(\d+)$/, '$1.$2')
  const [clock, fraction = ''] = value.split('.')
  let seconds = 0
  for (const part of clock.split(':')) seconds = seconds * 60 + Number(part)
  return seconds * 1000 + Number(fraction.padEnd(3, '0'))
}

export const formatLyricTime = (time: number) => {
  const minutes = Math.floor(time / 60000)
  const m = minutes > 999 ? `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}` : String(minutes).padStart(2, '0')
  const s = String(Math.floor(time / 1000) % 60).padStart(2, '0')
  return `[${m}:${s}.${String(time % 1000).padStart(3, '0')}]`
}

export const readLyricLine = (line: string) => {
  const prefix = lyricTimeExp.exec(line)?.[0]
  if (!prefix) return null
  return { times: prefix.match(tag)!.map(toMs), text: line.slice(prefix.length).trim() }
}

/** 统一为解析器能直接匹配的毫秒标签，避免短小数、纯秒和分秒写法混用时错位。 */
export const normalizeLyricTimes = (text: string) => {
  if (!/\[(?!\d{2,3}:\d{2}\.\d{3}\])[\d:.]+\]/.test(text)) return text
  return text.replace(headers, prefix => prefix.replace(tag, label => formatLyricTime(toMs(label))))
}
