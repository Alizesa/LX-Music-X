import { useEffect, useRef, useState } from 'react'
import { ScrollView, View } from 'react-native'
import Loading from '@/components/common/Loading'
import MenuRow from '@/components/common/MenuRow'
import Text from '@/components/common/Text'
import { addTasks } from '@/core/download'
import { prepareDownloadMusicInfo } from '@/core/downloadCatalog'
import { DOWNLOAD_QUALITIES, getAvailableDownloadQualities } from '@/core/downloadQuality'
import { useI18n } from '@/lang'
import { useTheme } from '@/store/theme/hook'
import { createStyle, toast } from '@/utils/tools'

type Song = LX.Music.MusicInfoOnline
const labels = { flac24bit: 'FLAC 24-bit', flac: 'FLAC', '320k': '320 kbps', '128k': '128 kbps' }

/** 在原菜单里切换面板；数组表示多选操作，即使只勾选了一首也不探测。 */
export default ({ target, onConfirm }: { target: Song | Song[], onConfirm: () => void }) => {
  const t = useI18n()
  const theme = useTheme()
  const single = Array.isArray(target) ? null : target
  const probe = single?.source === 'tx' ? single : null
  const [catalog, setCatalog] = useState<{ input: Song, info: Song } | null>(null)
  const submitted = useRef(false)

  useEffect(() => {
    if (!probe) return
    const controller = new AbortController()
    void prepareDownloadMusicInfo(probe, controller.signal).catch(() => probe).then(info => {
      if (!controller.signal.aborted) setCatalog({ input: probe, info })
    })
    return () => { controller.abort() }
  }, [probe])

  const info = probe ? (catalog?.input === probe ? catalog.info : null) : single
  const songs = Array.isArray(target) ? target : info ? [info] : null
  if (!songs) return <View style={styles.loading}><Loading label={t('download_quality_loading')} /></View>

  const available = info ? getAvailableDownloadQualities(info) : []
  const options = available.length ? available : DOWNLOAD_QUALITIES
  const hint = Array.isArray(target) ? t('download_quality_batch', { num: target.length })
    : available.length ? target.name : t('download_quality_unknown')
  const select = (quality: LX.Quality) => {
    if (submitted.current) return
    submitted.current = true
    onConfirm()
    void addTasks(songs, quality).catch((error: unknown) => {
      toast(error instanceof Error ? error.message : String(error), 'long')
    })
  }

  return (
    <ScrollView style={styles.list} keyboardShouldPersistTaps="handled">
      <Text size={13} color={theme['c-font-label']} style={styles.hint}>{hint}</Text>
      {options.map(quality => <MenuRow key={quality} label={labels[quality]} onPress={() => { select(quality) }} />)}
    </ScrollView>
  )
}

const styles = createStyle({
  list: { flexShrink: 1 },
  hint: { paddingHorizontal: 16, paddingVertical: 8 },
  loading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', padding: 24 },
})
