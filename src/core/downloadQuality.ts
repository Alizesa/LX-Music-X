// QQ's catalog bounds requests independently of any individual script's capabilities.
export const DOWNLOAD_QUALITIES = ['flac24bit', 'flac', '320k', '128k'] as const

const hasPositiveSize = (size: string | number | null | undefined): boolean => {
  const value = typeof size === 'string' ? Number.parseFloat(size) : size
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

const isAvailable = (info?: { size: string | number | null }): boolean =>
  info != null && (info.size == null || (typeof info.size === 'string' && info.size.trim() === '') || hasPositiveSize(info.size))

const getQualityInfo = (musicInfo: LX.Music.MusicInfoOnline, quality: LX.Quality) =>
  musicInfo.meta._qualitys?.[quality] ?? musicInfo.meta.qualitys?.find(item => item.type === quality)

// 旧 QQ 歌单会在没有音质信息时填一个空大小的 128k，仅用于播放兜底。
const isQQStandardPlaceholder = (musicInfo: LX.Music.MusicInfoOnline, highest: LX.Quality | undefined) =>
  musicInfo.source === 'tx' && highest === '128k' && !hasPositiveSize(getQualityInfo(musicInfo, '128k')?.size)

export const getAvailableDownloadQualities = (musicInfo: LX.Music.MusicInfoOnline) => {
  const qualities = DOWNLOAD_QUALITIES.filter(quality => isAvailable(getQualityInfo(musicInfo, quality)))
  return isQQStandardPlaceholder(musicInfo, qualities[0]) ? [] : qualities
}

export const getHighestQQQuality = (musicInfo: LX.Music.MusicInfoOnline) => {
  const highest = DOWNLOAD_QUALITIES.find(quality => isAvailable(getQualityInfo(musicInfo, quality)))
  return isQQStandardPlaceholder(musicInfo, highest) ? undefined : highest
}

export const getDownloadQuality = (musicInfo: LX.Music.MusicInfoOnline, requested: LX.Quality): LX.Quality => {
  if (musicInfo.source !== 'tx') return requested
  const preferred = requested === '192k' ? '128k'
    : requested === 'ape' || requested === 'wav' ? 'flac' : requested
  const highest = getHighestQQQuality(musicInfo)
  // 只有超过 QQ 曲库最高音质时才降档；未知上限或取链失败都不能降低用户选择。
  const requestedIndex = DOWNLOAD_QUALITIES.indexOf(preferred)
  return highest && requestedIndex >= 0 && requestedIndex < DOWNLOAD_QUALITIES.indexOf(highest) ? highest : preferred
}
