// QQ's catalog bounds requests independently of any individual script's capabilities.
export const DOWNLOAD_QUALITIES = ['flac24bit', 'flac', '320k', '128k'] as const

const isAvailable = (info?: { size: string | number | null }): boolean => {
  if (!info) return false
  // Account playlist metadata can confirm availability without a formatted size.
  if (info.size == null) return true
  if (typeof info.size === 'number') return Number.isFinite(info.size) && info.size > 0
  if (typeof info.size !== 'string') return false
  if (info.size.trim() === '') return true
  const size = Number.parseFloat(info.size)
  return Number.isFinite(size) && size > 0
}

const hasQuality = (musicInfo: LX.Music.MusicInfoOnline, quality: LX.Quality) =>
  isAvailable(musicInfo.meta._qualitys?.[quality] ?? musicInfo.meta.qualitys?.find(item => item.type === quality))

export const getAvailableDownloadQualities = (musicInfo: LX.Music.MusicInfoOnline) =>
  DOWNLOAD_QUALITIES.filter(quality => hasQuality(musicInfo, quality))

export const getHighestQQQuality = (musicInfo: LX.Music.MusicInfoOnline) =>
  DOWNLOAD_QUALITIES.find(quality => hasQuality(musicInfo, quality))

export const getDownloadQuality = (musicInfo: LX.Music.MusicInfoOnline, requested: LX.Quality): LX.Quality => {
  if (musicInfo.source !== 'tx') return requested
  const preferred = requested === '192k' ? '128k'
    : requested === 'ape' || requested === 'wav' ? 'flac' : requested
  const highest = getHighestQQQuality(musicInfo)
  // 只有超过 QQ 曲库最高音质时才降档；未知上限或取链失败都不能降低用户选择。
  const requestedIndex = DOWNLOAD_QUALITIES.indexOf(preferred)
  return highest && requestedIndex >= 0 && requestedIndex < DOWNLOAD_QUALITIES.indexOf(highest) ? highest : preferred
}
